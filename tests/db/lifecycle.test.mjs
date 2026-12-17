import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createApiKey } from '../../apps/server/src/api-keys.ts';
import { AttemptRejected, failAttempt, reportAttempt } from '../../apps/server/src/attempts.ts';
import { clientApi } from '../../apps/server/src/client-api.ts';
import { clientJobs } from '../../apps/server/src/client-jobs.ts';
import { retryDelayMs } from '../../apps/server/src/job-errors.ts';
import { claimJob } from '../../apps/server/src/queue.ts';
import { PRODUCT_VERSION } from '../../apps/server/src/version.ts';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const Fastify = server('fastify');
const Ajv = server('ajv/dist/2020.js');
const addFormats = createRequire(import.meta.url)('ajv-formats');
const prisma = new PrismaClient();
const ajv = new Ajv({ strict: false });
addFormats(ajv);
const matchesContract = ajv.compile(JSON.parse(readFileSync(new URL('../../contracts/job-status.schema.json', import.meta.url))));
let app;
let headers;
let operationId;
let workerId;

before(async () => {
  app = Fastify();
  await app.register(clientApi, {
    prefix: '/api', prisma,
    routes: async (scope) => { await scope.register(clientJobs, { prisma }); },
  });
  const application = await prisma.application.create({ data: { name: randomUUID() } });
  const { key, prefix, secretHash } = createApiKey();
  await prisma.apiKey.create({ data: { applicationId: application.id, prefix, secretHash } });
  headers = { authorization: `Bearer ${key}` };
  operationId = `mock.${randomUUID()}`;
  await prisma.operation.create({ data: { id: operationId, providerId: 'mock' } });
  const definition = { parameterSchema: { type: 'object', additionalProperties: false, properties: {} }, inputs: [] };
  await prisma.operationVersion.create({ data: { operationId, version: '1.0.0', definition, status: 'published' } });
  workerId = (await prisma.worker.create({
    data: { label: 'fictional', version: PRODUCT_VERSION, ready: true, readyOperations: [`${operationId}@1.0.0`] },
  })).id;
});
// The queue is global: each test starts from an empty one and a free worker.
beforeEach(async () => {
  await prisma.attempt.updateMany({ where: { status: 'active' }, data: { status: 'cancelled', endedAt: new Date() } });
  await prisma.job.updateMany({ where: { state: { notIn: ['completed', 'failed', 'cancelled'] } }, data: { state: 'cancelled' } });
  await prisma.worker.update({ where: { id: workerId }, data: { lastSeenAt: new Date() } });
});
after(async () => {
  await app.close();
  await prisma.$disconnect();
});

const post = (url, extra = {}, payload) => app.inject({ method: 'POST', url: `/api${url}`, headers: { ...headers, ...extra }, ...(payload && { payload }) });
const submit = async () => (await post('/jobs', {}, { operationId, version: '1.0.0', parameters: {} })).json();
const read = async (id) => {
  const job = (await app.inject({ url: `/api/jobs/${id}`, headers })).json();
  assert.ok(matchesContract(job), ajv.errorsText(matchesContract.errors));
  return job;
};
const claim = () => claimJob(prisma, workerId);
const report = (held, phase, progress) => reportAttempt(prisma, workerId, held.attemptId, held.leaseToken, { phase, progress });
const fail = (held, code, retryable = true) => failAttempt(prisma, workerId, held.attemptId, held.leaseToken, { code, retryable });
const makeDue = (id) => prisma.job.update({ where: { id }, data: { retryAt: new Date(0) } });

test('the database refuses transitions that the state diagram does not have', async () => {
  const { id } = await submit();
  const move = (state) => prisma.job.update({ where: { id }, data: { state } });
  for (const state of ['running', 'uploading', 'completed', 'failed', 'retrying', 'recovering']) {
    await assert.rejects(move(state), /job_transition/, state);
  }
  await move('assigned');
  await assert.rejects(move('uploading'), /job_transition/);
  await assert.rejects(move('queued'), /job_transition/);
});

test('progress follows the phases and never goes back', async () => {
  const { id } = await submit();
  const held = await claim();
  assert.deepEqual(await report(held, 'running', 40), { cancelRequested: false });
  await report(held, 'running', 10);
  assert.equal((await read(id)).progress, 40);
  await report(held, 'uploading', 100);
  const job = await read(id);
  assert.deepEqual([job.status, job.progress], ['uploading', 99]);
  await assert.rejects(report(held, 'running'), AttemptRejected);
  await assert.rejects(reportAttempt(prisma, workerId, held.attemptId, 'forged', { phase: 'uploading' }), AttemptRejected);
  await assert.rejects(reportAttempt(prisma, randomUUID(), held.attemptId, held.leaseToken, { phase: 'uploading' }), AttemptRejected);
});

test('automatic retries are delayed, queued again at the tail and bounded', async () => {
  const { id } = await submit();
  let held = await claim();
  await fail(held, 'PROVIDER_CRASH');
  let job = await read(id);
  assert.deepEqual([job.status, job.attempt, job.error.code, job.error.retryable], ['retrying', 1, 'PROVIDER_CRASH', true]);
  assert.ok(new Date(job.retryAt) > new Date());
  await assert.rejects(fail(held, 'PROVIDER_CRASH'), AttemptRejected);
  assert.equal(await claim(), null);

  const later = await submit();
  await makeDue(id);
  held = await claim();
  // The retried job went behind the one that arrived meanwhile.
  assert.equal(held.jobId, later.id);
  await fail(held, 'VALIDATION_ERROR');
  assert.equal((await read(later.id)).status, 'failed');

  for (const expected of ['retrying', 'failed']) {
    held = await claim();
    assert.equal(held.jobId, id);
    await fail(held, 'RESOURCE_EXHAUSTED');
    job = await read(id);
    assert.equal(job.status, expected);
    if (expected === 'retrying') await makeDue(id);
  }
  assert.deepEqual([job.attempt, job.retryAt], [3, null]);
  const attempts = await prisma.attempt.findMany({ where: { jobId: id }, orderBy: { ordinal: 'asc' } });
  assert.deepEqual(attempts.map((attempt) => [attempt.ordinal, attempt.status, attempt.errorCode]),
    [[1, 'failed', 'PROVIDER_CRASH'], [2, 'failed', 'RESOURCE_EXHAUSTED'], [3, 'failed', 'RESOURCE_EXHAUSTED']]);
});

test('what a worker says is classified and never shown', async () => {
  const { id } = await submit();
  await fail(await claim(), 'C:\\Users\\fictional\\model.bin', false);
  const job = await read(id);
  assert.deepEqual([job.status, job.error], ['failed', { code: 'INTERNAL_ERROR', message: 'The execution failed', retryable: true }]);
  assert.ok(retryDelayMs(1, 0) === 24_000 && retryDelayMs(2, 0.5) === 60_000 && retryDelayMs(30, 1) === 720_000);
});

test('a waiting job is cancelled at once and unblocks the queue', async () => {
  const [head, next] = [await submit(), await submit()];
  const cancelled = await post(`/jobs/${head.id}/cancel`);
  assert.deepEqual([cancelled.statusCode, cancelled.json().status], [202, 'cancelled']);
  assert.equal((await post(`/jobs/${head.id}/cancel`)).statusCode, 202);
  assert.equal(await prisma.outboxEvent.count({ where: { jobId: head.id, type: 'job.cancelled' } }), 1);
  assert.equal((await claim()).jobId, next.id);
});

test('a running job is cancelled when its worker confirms, even if it then fails', async () => {
  const { id } = await submit();
  const held = await claim();
  await report(held, 'running', 50);
  const asked = (await post(`/jobs/${id}/cancel`)).json();
  assert.deepEqual([asked.status, asked.cancelRequested], ['running', true]);
  assert.deepEqual(await report(held, 'uploading', 90), { cancelRequested: true });
  assert.equal((await read(id)).status, 'running');
  await fail(held, 'PROVIDER_CRASH');
  const job = await read(id);
  assert.deepEqual([job.status, job.error, job.attempt], ['cancelled', null, 1]);
});

test('a manual retry is a new job, only from a finished one', async () => {
  const source = await submit();
  assert.equal((await post(`/jobs/${source.id}/retry`)).statusCode, 409);
  await fail(await claim(), 'MODEL_MISSING');
  assert.equal((await post(`/jobs/${source.id}/cancel`)).statusCode, 409);

  const first = await post(`/jobs/${source.id}/retry`, { 'idempotency-key': 'again' });
  const replay = await post(`/jobs/${source.id}/retry`, { 'idempotency-key': 'again' });
  assert.equal(first.statusCode, 202);
  const job = first.json();
  assert.notEqual(job.id, source.id);
  assert.equal(replay.json().id, job.id);
  assert.deepEqual([job.status, job.retryOf, job.attempt, job.error], ['queued', source.id, 0, null]);
  assert.equal((await read(source.id)).status, 'failed');
  assert.equal((await post(`/jobs/${randomUUID()}/retry`)).statusCode, 404);
  assert.equal((await post(`/jobs/${randomUUID()}/cancel`)).statusCode, 404);

  await prisma.operation.update({ where: { id: operationId }, data: { enabled: false } });
  assert.equal((await post(`/jobs/${source.id}/retry`)).statusCode, 422);
  await prisma.operation.update({ where: { id: operationId }, data: { enabled: true } });
});
