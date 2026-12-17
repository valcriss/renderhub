import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { adminAuth } from '../../apps/server/src/admin-auth.ts';
import { createApiKey } from '../../apps/server/src/api-keys.ts';
import { clientApi } from '../../apps/server/src/client-api.ts';
import { clientJobs } from '../../apps/server/src/client-jobs.ts';
import { submitJob } from '../../apps/server/src/jobs.ts';
import { hashPassword } from '../../apps/server/src/password.ts';
import { claimJob, queueState } from '../../apps/server/src/queue.ts';
import { PRODUCT_VERSION } from '../../apps/server/src/version.ts';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const Fastify = server('fastify');
const prisma = new PrismaClient();
const password = 'fictional passphrase for tests';
let app;
let admin;
let applicationId;
let client;
let operationId;

const definition = {
  parameterSchema: { type: 'object', additionalProperties: false, properties: {} },
  inputs: [{ name: 'source', mimeTypes: ['image/png'], required: false }],
};

async function createOperation() {
  const id = `mock.${randomUUID()}`;
  await prisma.operation.create({ data: { id, providerId: 'mock' } });
  await prisma.operationVersion.create({ data: { operationId: id, version: '1.0.0', definition, status: 'published' } });
  return id;
}
const createWorker = (change = {}) => prisma.worker.create({
  data: {
    label: 'fictional', version: PRODUCT_VERSION, ready: true, lastSeenAt: new Date(),
    readyOperations: [`${operationId}@1.0.0`], ...change,
  },
});
const submit = (change = {}) => submitJob(prisma, applicationId, { operationId, version: '1.0.0', parameters: {}, ...change });
const get = async (url) => (await app.inject({ url: `/api${url}`, headers: client })).json();
const reasonOf = async (job) => (await get(`/jobs/${job.id}`)).blockedReason;
const endAttempts = () => prisma.attempt.updateMany({ where: { status: 'active' }, data: { status: 'cancelled', endedAt: new Date() } });

before(async () => {
  const data = { email: 'admin@example.invalid', passwordHash: await hashPassword(password) };
  await prisma.adminAccount.upsert({ where: { id: 1 }, create: data, update: data });
  app = Fastify();
  await app.register(adminAuth, {
    prefix: '/admin', prisma, secureCookie: true, throttle: { hit: async () => 1, reset: async () => {} },
  });
  await app.register(clientApi, {
    prefix: '/api', prisma,
    routes: async (scope) => { await scope.register(clientJobs, { prisma }); },
  });
  const opened = await app.inject({ method: 'POST', url: '/admin/auth/login', payload: { email: data.email, password } });
  admin = { cookie: opened.headers['set-cookie'].split(';')[0], 'x-csrf-token': opened.json().csrfToken };
  applicationId = (await prisma.application.create({ data: { name: randomUUID() } })).id;
  const { key, prefix, secretHash } = createApiKey();
  await prisma.apiKey.create({ data: { applicationId, prefix, secretHash } });
  client = { authorization: `Bearer ${key}` };
  operationId = await createOperation();
});
// The queue is global: each test starts from an empty one, with no worker online.
beforeEach(async () => {
  await endAttempts();
  await prisma.job.updateMany({ where: { state: { in: ['queued', 'assigned'] } }, data: { state: 'cancelled' } });
  await prisma.worker.updateMany({ data: { lastSeenAt: null } });
});
after(async () => {
  await app.close();
  await prisma.$disconnect();
});

test('jobs are reserved in arrival order with a lease that is stored hashed', async () => {
  const worker = await createWorker();
  const asset = await prisma.asset.create({
    data: {
      applicationId, objectKey: randomUUID(), name: 'a.png', contentType: 'image/png',
      sizeBytes: 1n, sha256: 'a'.repeat(64), state: 'ready',
    },
  });
  const [first, second] = [await submit({ inputs: { source: asset.id } }), await submit()];
  const claim = await claimJob(prisma, worker.id);
  assert.equal(claim.jobId, first.id);
  assert.deepEqual(claim.job, { operationId, version: '1.0.0', parameters: {}, inputs: { source: asset.id } });
  const attempt = await prisma.attempt.findUniqueOrThrow({ where: { id: claim.attemptId } });
  assert.equal(attempt.leaseHash, createHash('sha256').update(claim.leaseToken).digest('hex'));
  assert.equal(attempt.ordinal, 1);
  assert.ok(attempt.leaseUntil > new Date());
  const view = await get(`/jobs/${first.id}`);
  assert.deepEqual([view.status, view.attempt, view.queuePosition, view.blockedReason], ['assigned', 1, null, null]);
  assert.equal(await prisma.outboxEvent.count({ where: { jobId: first.id, type: 'job.status_changed' } }), 1);

  assert.equal(await claimJob(prisma, worker.id), null);
  await endAttempts();
  assert.equal((await claimJob(prisma, worker.id)).jobId, second.id);
});

test('concurrent claims never give a job twice nor two jobs to a worker', async () => {
  const workers = [await createWorker(), await createWorker(), await createWorker()];
  const jobs = [await submit(), await submit()];
  const claims = (await Promise.all(
    Array.from({ length: 12 }, (_, index) => claimJob(prisma, workers[index % 3].id)),
  )).filter(Boolean);
  assert.deepEqual(claims.map((claim) => claim.jobId).sort(), jobs.map((job) => job.id).sort());
  const attempts = await prisma.attempt.findMany({ where: { status: 'active' } });
  assert.equal(new Set(attempts.map((attempt) => attempt.workerId)).size, 2);
});

test('nothing overtakes a head that no worker can run, and the reason is shown', async () => {
  const other = await createOperation();
  const head = await submit({ operationId: other });
  const next = await submit();
  const state = async () => {
    const { reason, blocked } = await queueState(prisma);
    return [reason, blocked];
  };
  assert.deepEqual(await state(), ['no_worker_online', true]);
  const worker = await createWorker({ version: '0.0.9', ready: false });
  const update = (data) => prisma.worker.update({ where: { id: worker.id }, data });
  assert.deepEqual(await state(), ['version_mismatch', true]);
  await update({ version: PRODUCT_VERSION });
  assert.deepEqual(await state(), ['worker_not_ready', true]);
  await update({ ready: true });
  assert.deepEqual(await state(), ['operation_not_supported', true]);
  // The worker could run the second job, but the first one is in front.
  assert.equal(await claimJob(prisma, worker.id), null);
  assert.equal(await reasonOf(head), 'operation_not_supported');
  assert.equal(await reasonOf(next), 'queue_head_blocked');
  assert.deepEqual(await get('/queue'), { paused: false, ownQueued: 2, blocked: true });

  await update({ readyOperations: [`${other}@1.0.0`, `${operationId}@1.0.0`] });
  assert.equal((await claimJob(prisma, worker.id)).jobId, head.id);
  assert.deepEqual(await state(), ['workers_busy', false]);
  assert.equal(await reasonOf(next), 'workers_busy');
});

test('a silent or unknown worker gets nothing', async () => {
  const worker = await createWorker({ lastSeenAt: new Date(Date.now() - 61_000) });
  await submit();
  assert.equal(await claimJob(prisma, worker.id), null);
  assert.equal(await claimJob(prisma, randomUUID()), null);
});

test('a paused queue accepts jobs and reserves none until it is resumed', async () => {
  const worker = await createWorker();
  const call = (action, headers = admin) => app.inject({ method: 'POST', url: `/admin/queue/${action}`, headers });
  assert.equal((await call('pause', { cookie: admin.cookie })).statusCode, 403);
  assert.equal((await call('pause', client)).statusCode, 401);
  const audited = () => prisma.auditEvent.count({ where: { type: 'queue.paused' } });
  const earlier = await audited();
  assert.equal((await call('pause')).statusCode, 204);
  assert.equal((await call('pause')).statusCode, 204);
  assert.equal(await audited(), earlier + 1);
  try {
    const job = await submit();
    assert.equal(await claimJob(prisma, worker.id), null);
    assert.equal(await reasonOf(job), 'queue_paused');
    assert.deepEqual(await get('/queue'), { paused: true, ownQueued: 1, blocked: true });
  } finally {
    assert.equal((await call('resume')).statusCode, 204);
  }
  assert.ok(await claimJob(prisma, worker.id));
});
