import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { addOutboxEvent, dispatchOutbox } from '../../apps/server/src/outbox.ts';

const { PrismaClient } = createRequire(new URL('../../apps/server/package.json', import.meta.url))('@prisma/client');
const prisma = new PrismaClient();
after(() => prisma.$disconnect());

const hash = 'a'.repeat(64);
const violates = (promise, pattern) => assert.rejects(promise, (error) => {
  assert.match(`${error.message} ${JSON.stringify(error.meta ?? {})}`, pattern);
  return true;
});

const createApplication = () => prisma.application.create({ data: { name: randomUUID() } });
const createWorker = () => prisma.worker.create({ data: { label: 'test' } });

async function createOperation() {
  const id = `mock.${randomUUID()}`;
  await prisma.operation.create({ data: { id, providerId: 'mock' } });
  await prisma.operationVersion.create({ data: { operationId: id, version: '1.0.0', definition: {}, status: 'published' } });
  return id;
}

async function createJob(applicationId, extra = {}, client = prisma) {
  const operationId = extra.operationId ?? await createOperation();
  return client.job.create({ data: { applicationId, operationId, operationVersion: '1.0.0', parameters: {}, ...extra } });
}

const createAsset = (applicationId, state = 'ready') => prisma.asset.create({
  data: { applicationId, objectKey: randomUUID(), name: 'a.png', contentType: 'image/png', sizeBytes: 1n, sha256: hash, state },
});

const attemptData = (jobId, workerId, extra = {}) =>
  ({ jobId, workerId, ordinal: 1, leaseHash: hash, leaseUntil: new Date(Date.now() + 60_000), ...extra });
const createAttempt = (...args) => prisma.attempt.create({ data: attemptData(...args) });
const end = (id, status) => prisma.attempt.update({ where: { id }, data: { status, endedAt: new Date() } });

test('the database assigns FIFO numbers, renewed only when a job is queued again', async () => {
  const app = await createApplication();
  const first = await createJob(app.id, { sequence: 9_000_000n });
  const second = await createJob(app.id);
  assert.ok(first.sequence < 9_000_000n);
  assert.ok(second.sequence > first.sequence);
  const move = (state, extra = {}) => prisma.job.update({ where: { id: first.id }, data: { state, ...extra } });
  await move('assigned');
  assert.equal((await move('retrying', { sequence: 1n })).sequence, first.sequence);
  assert.ok((await move('queued')).sequence > second.sequence);
});

test('a later FIFO number cannot be committed before an earlier one', async () => {
  const app = await createApplication();
  const [operationA, operationB] = [await createOperation(), await createOperation()];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let inserted;
  const firstInserted = new Promise((resolve) => { inserted = resolve; });
  const order = [];
  const first = prisma.$transaction(async (tx) => {
    const job = await createJob(app.id, { operationId: operationA }, tx);
    inserted();
    await held;
    return job;
  }, { timeout: 20_000 }).then((job) => { order.push('first'); return job; });
  await firstInserted;
  const second = createJob(app.id, { operationId: operationB }).then((job) => { order.push('second'); return job; });
  await sleep(500);
  assert.deepEqual(order, []);
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.ok(a.sequence < b.sequence);
});

test('an idempotency key is unique per application', async () => {
  const [app, other] = [await createApplication(), await createApplication()];
  const key = { idempotencyKey: 'k', payloadHash: hash };
  await createJob(app.id, key);
  await createJob(other.id, key);
  await violates(createJob(app.id, key), /idempotency_key/);
  await violates(createJob(app.id, { idempotencyKey: 'alone' }), /jobs_idempotency_pair/);
});

test('terminal jobs stay terminal and requests are immutable', async () => {
  const app = await createApplication();
  const job = await createJob(app.id);
  await violates(prisma.job.update({ where: { id: job.id }, data: { parameters: { changed: true } } }), /job_request_immutable/);
  await prisma.job.update({ where: { id: job.id }, data: { state: 'cancelled' } });
  await violates(prisma.job.update({ where: { id: job.id }, data: { state: 'queued' } }), /job_terminal_state/);
});

test('one active attempt per job and per worker, even under concurrent claims', async () => {
  const app = await createApplication();
  const [jobA, jobB] = [await createJob(app.id), await createJob(app.id)];
  const [worker, otherWorker] = [await createWorker(), await createWorker()];
  const claims = await Promise.allSettled([createAttempt(jobA.id, worker.id), createAttempt(jobB.id, worker.id)]);
  assert.equal(claims.filter((claim) => claim.status === 'fulfilled').length, 1);
  const winner = claims.find((claim) => claim.status === 'fulfilled').value;
  await violates(createAttempt(winner.jobId, otherWorker.id, { ordinal: 2 }), /job_id/);
  await end(winner.id, 'expired');
  await violates(end(winner.id, 'succeeded'), /attempt_already_ended/);
  await createAttempt(winner.jobId, otherWorker.id, { ordinal: 2 });
});

test('jobs and assets never cross applications', async () => {
  const [app, other] = [await createApplication(), await createApplication()];
  const job = await createJob(app.id);
  const foreign = await createAsset(other.id);
  const link = (applicationId) => prisma.jobInput.create({ data: { jobId: job.id, applicationId, name: 'image', assetId: foreign.id } });
  await violates(link(app.id), /Foreign key/i);
  await violates(link(other.id), /Foreign key/i);
});

test('inputs must be ready and are protected while their job is open', async () => {
  const app = await createApplication();
  const job = await createJob(app.id);
  const link = (assetId) => prisma.jobInput.create({ data: { jobId: job.id, applicationId: app.id, name: 'image', assetId } });
  await violates(link((await createAsset(app.id, 'staging')).id), /asset_not_ready/);
  const asset = await createAsset(app.id);
  await link(asset.id);
  const change = (data) => prisma.asset.update({ where: { id: asset.id }, data });
  await violates(change({ sha256: 'b'.repeat(64) }), /asset_content_immutable/);
  await violates(change({ state: 'deleting' }), /asset_in_use/);
  await prisma.job.update({ where: { id: job.id }, data: { state: 'cancelled' } });
  await change({ state: 'deleting' });
  await change({ state: 'deleted' });
  await violates(change({ state: 'ready' }), /asset_state_transition/);
});

test('outputs commit only for the successful attempt of a completed job', async () => {
  const app = await createApplication();
  const job = await createJob(app.id);
  for (const state of ['assigned', 'running', 'uploading']) await prisma.job.update({ where: { id: job.id }, data: { state } });
  const worker = await createWorker();
  const stale = await createAttempt(job.id, worker.id);
  await end(stale.id, 'expired');
  const attempt = await createAttempt(job.id, worker.id, { ordinal: 2 });
  const asset = await createAsset(app.id);
  const commit = (attemptId) => prisma.$transaction([
    prisma.jobOutput.create({ data: { jobId: job.id, applicationId: app.id, attemptId, name: 'video', assetId: asset.id } }),
    prisma.job.update({ where: { id: job.id }, data: { state: 'completed', completedAt: new Date() } }),
  ]);
  await violates(commit(stale.id), /output_not_canonical/);
  await violates(commit(attempt.id), /output_not_canonical/);
  assert.equal((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).state, 'uploading');
  await end(attempt.id, 'succeeded');
  await commit(attempt.id);
});

test('a published operation version is immutable and cannot be removed while pinned', async () => {
  const app = await createApplication();
  const job = await createJob(app.id);
  const where = { operationId_version: { operationId: job.operationId, version: '1.0.0' } };
  await violates(prisma.operationVersion.update({ where, data: { definition: { x: 1 } } }), /operation_version_immutable/);
  await violates(prisma.operationVersion.update({ where, data: { status: 'draft' } }), /operation_version_immutable/);
  await prisma.operationVersion.update({ where, data: { status: 'disabled' } });
  await violates(prisma.operationVersion.delete({ where }), /Foreign key/i);
  await violates(prisma.operation.update({ where: { id: job.operationId }, data: { defaultVersion: '9.9.9' } }), /Foreign key/i);
});

test('the outbox commits with its job, retries failures and never double-claims', async () => {
  await prisma.outboxEvent.deleteMany();
  const app = await createApplication();
  const event = (job) => ({ type: 'job.queued', jobId: job.id, applicationId: app.id, payload: {} });
  const operationId = await createOperation();
  await assert.rejects(prisma.$transaction(async (tx) => {
    const job = await createJob(app.id, { operationId }, tx);
    await addOutboxEvent(tx, event(job));
    throw new Error('rollback');
  }), /rollback/);
  assert.equal(await prisma.outboxEvent.count(), 0);
  assert.equal(await prisma.job.count({ where: { operationId } }), 0);

  const job = await createJob(app.id, { operationId });
  const { id } = await prisma.$transaction((tx) => addOutboxEvent(tx, event(job)));
  assert.equal(await dispatchOutbox(prisma, async () => { throw new TypeError('redis://secret'); }), 0);
  const failed = await prisma.outboxEvent.findUniqueOrThrow({ where: { id } });
  assert.deepEqual([failed.publishAttempts, failed.lastError, failed.publishedAt], [1, 'TypeError', null]);
  assert.equal(await dispatchOutbox(prisma, async () => {}), 0, 'backoff must delay the retry');

  await prisma.outboxEvent.update({ where: { id }, data: { availableAt: new Date(0) } });
  const sent = [];
  const slow = async (row) => { await sleep(300); sent.push(row.id); };
  const results = await Promise.all([dispatchOutbox(prisma, slow), dispatchOutbox(prisma, slow)]);
  assert.deepEqual([results[0] + results[1], sent], [1, [id]]);
});
