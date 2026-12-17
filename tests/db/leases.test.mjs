import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { AttemptRejected, expireLeases, failAttempt, reportAttempt } from '../../apps/server/src/attempts.ts';
import { cancelJob, submitJob } from '../../apps/server/src/jobs.ts';
import { claimJob, GRACE_MS, LEASE_MS } from '../../apps/server/src/queue.ts';
import { startSweeper } from '../../apps/server/src/sweeper.ts';
import { PRODUCT_VERSION } from '../../apps/server/src/version.ts';

const { PrismaClient } = createRequire(new URL('../../apps/server/package.json', import.meta.url))('@prisma/client');
const prisma = new PrismaClient();
let applicationId;
let operationId;
let workerA;
let workerB;

before(async () => {
  applicationId = (await prisma.application.create({ data: { name: randomUUID() } })).id;
  operationId = `mock.${randomUUID()}`;
  await prisma.operation.create({ data: { id: operationId, providerId: 'mock' } });
  const definition = { parameterSchema: { type: 'object', additionalProperties: false, properties: {} }, inputs: [] };
  await prisma.operationVersion.create({ data: { operationId, version: '1.0.0', definition, status: 'published' } });
  const worker = () => prisma.worker.create({
    data: { label: 'fictional', version: PRODUCT_VERSION, ready: true, readyOperations: [`${operationId}@1.0.0`] },
  });
  [workerA, workerB] = [(await worker()).id, (await worker()).id];
});
beforeEach(async () => {
  await prisma.attempt.updateMany({ where: { status: 'active' }, data: { status: 'cancelled', endedAt: new Date() } });
  await prisma.job.updateMany({ where: { state: { notIn: ['completed', 'failed', 'cancelled'] } }, data: { state: 'cancelled' } });
  await prisma.worker.updateMany({ where: { id: { in: [workerA, workerB] } }, data: { lastSeenAt: new Date() } });
});
after(() => prisma.$disconnect());

const submit = () => submitJob(prisma, applicationId, { operationId, version: '1.0.0', parameters: {} });
const job = (id) => prisma.job.findUniqueOrThrow({ where: { id } });
const report = (held, phase, progress, workerId = workerA) =>
  reportAttempt(prisma, workerId, held.attemptId, held.leaseToken, { phase, progress });
const fail = (held, code = 'PROVIDER_CRASH') => failAttempt(prisma, workerA, held.attemptId, held.leaseToken, { code, retryable: true });
// Moves the lease into the past, as if the worker had been silent that long.
const silentFor = (held, ms) =>
  prisma.attempt.update({ where: { id: held.attemptId }, data: { leaseUntil: new Date(Date.now() - ms) } });
const attempt = (held) => prisma.attempt.findUniqueOrThrow({ where: { id: held.attemptId } });

test('a renewal extends the lease and the sweep leaves it alone', async () => {
  const { id } = await submit();
  const held = await claimJob(prisma, workerA);
  await silentFor(held, 1000);
  const answer = await report(held, 'assigned');
  assert.ok(new Date(answer.leaseUntil) > new Date(Date.now() + LEASE_MS - 5000));
  await expireLeases(prisma);
  assert.equal((await job(id)).state, 'assigned');
});

test('a silent worker keeps its job during the grace and resumes it', async () => {
  for (const phase of ['assigned', 'running', 'uploading']) {
    const { id } = await submit();
    const held = await claimJob(prisma, workerA);
    if (phase !== 'assigned') await report(held, phase, 30);
    await silentFor(held, 1000);
    await expireLeases(prisma);
    await expireLeases(prisma);
    assert.equal((await job(id)).state, 'recovering');
    assert.equal((await attempt(held)).status, 'active');
    // Still busy: it gets nothing else, and nobody else gets its job.
    const next = await submit();
    assert.equal(await claimJob(prisma, workerA), null);
    assert.equal(await prisma.outboxEvent.count({ where: { jobId: id, payload: { path: ['status'], equals: 'recovering' } } }), 1);

    await report(held, phase);
    assert.equal((await job(id)).state, phase);
    await fail(held, 'MODEL_MISSING');
    await cancelJob(prisma, applicationId, next.id);
  }
});

test('after the grace the job goes to another worker and the late one is refused', async () => {
  const { id } = await submit();
  const lost = await claimJob(prisma, workerA);
  await report(lost, 'running', 60);
  await silentFor(lost, GRACE_MS + 1000);
  // Fenced before any sweep.
  await assert.rejects(report(lost, 'uploading'), AttemptRejected);
  await expireLeases(prisma);
  const retried = await job(id);
  assert.deepEqual([retried.state, retried.errorCode, retried.progress], ['retrying', 'LEASE_EXPIRED', null]);
  assert.equal((await attempt(lost)).status, 'expired');

  await prisma.job.update({ where: { id }, data: { retryAt: new Date(0) } });
  const taken = await claimJob(prisma, workerB);
  assert.equal(taken.jobId, id);
  assert.notEqual(taken.attemptId, lost.attemptId);
  await assert.rejects(report(lost, 'uploading'), AttemptRejected);
  await assert.rejects(fail(lost), AttemptRejected);
  await report(taken, 'running', 10, workerB);
  assert.equal((await job(id)).state, 'running');
});

test('lost attempts are bounded and a requested cancellation ends as cancelled', async () => {
  const { id } = await submit();
  for (const expected of ['retrying', 'retrying', 'failed']) {
    await prisma.job.updateMany({ where: { id, state: 'retrying' }, data: { retryAt: new Date(0) } });
    const held = await claimJob(prisma, workerA);
    // Through recovering, then past the grace.
    await silentFor(held, 1000);
    await expireLeases(prisma);
    await silentFor(held, GRACE_MS + 1000);
    await expireLeases(prisma);
    assert.equal((await job(id)).state, expected);
  }

  const other = await submit();
  const held = await claimJob(prisma, workerA);
  await cancelJob(prisma, applicationId, other.id);
  await silentFor(held, GRACE_MS + 1000);
  await expireLeases(prisma);
  assert.equal((await job(other.id)).state, 'cancelled');
  assert.equal((await attempt(held)).status, 'cancelled');
});

test('the sweeper acts without any request and stops', async () => {
  const { id } = await submit();
  const held = await claimJob(prisma, workerA);
  await silentFor(held, GRACE_MS + 1000);
  const errors = [];
  const stop = startSweeper(prisma, (error) => errors.push(error), 50);
  try {
    for (let tries = 0; (await job(id)).state !== 'retrying' && tries < 100; tries += 1) await sleep(50);
    await prisma.job.update({ where: { id }, data: { retryAt: new Date(0) } });
    for (let tries = 0; (await job(id)).state !== 'queued' && tries < 100; tries += 1) await sleep(50);
  } finally {
    await stop();
  }
  assert.equal((await job(id)).state, 'queued');
  assert.deepEqual(errors, []);
});
