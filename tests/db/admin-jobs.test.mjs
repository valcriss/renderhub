import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { adminAuth } from '../../apps/server/src/admin-auth.ts';
import { submitJob } from '../../apps/server/src/jobs.ts';
import { hashPassword } from '../../apps/server/src/password.ts';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const Fastify = server('fastify');
const prisma = new PrismaClient();
const password = 'fictional passphrase for tests';
let app;
let admin;
let owner;
let operation;

before(async () => {
  const data = { email: 'admin@example.invalid', passwordHash: await hashPassword(password) };
  await prisma.adminAccount.upsert({ where: { id: 1 }, create: data, update: data });
  app = Fastify();
  const throttle = { hit: async () => 1, reset: async () => {} };
  const signerless = { storage: { s3: {}, signer: null, bucket: 'fictional' } };
  await app.register(adminAuth, { prefix: '/admin', prisma, secureCookie: true, throttle, files: signerless });
  const opened = await app.inject({ method: 'POST', url: '/admin/auth/login', payload: { email: data.email, password } });
  admin = { cookie: opened.headers['set-cookie'].split(';')[0], 'x-csrf-token': opened.json().csrfToken };
  owner = await prisma.application.create({ data: { name: randomUUID() } });
  const operationId = `mock.${randomUUID()}`;
  await prisma.operation.create({ data: { id: operationId, providerId: 'mock' } });
  const definition = {
    parameterSchema: { type: 'object', additionalProperties: false, properties: { prompt: { type: 'string' } } },
    inputs: [], outputs: [],
  };
  await prisma.operationVersion.create({ data: { operationId, version: '1.0.0', definition, status: 'published' } });
  operation = { operationId, version: '1.0.0' };
});
after(async () => {
  await prisma.job.updateMany({ where: { applicationId: owner.id, state: 'queued' }, data: { state: 'cancelled' } });
  await app.close();
  await prisma.$disconnect();
});

const call = (method, url, headers = {}) => app.inject({ method, url: `/admin${url}`, headers: { ...admin, ...headers } });
const submit = () => submitJob(prisma, owner.id, { ...operation, parameters: { prompt: 'a fictional prompt' } });

test('every route needs a session, and every action its CSRF token', async () => {
  const job = await submit();
  for (const url of ['/queue', '/jobs', `/jobs/${job.id}`]) {
    assert.equal((await app.inject(`/admin${url}`)).statusCode, 401, url);
  }
  for (const action of ['cancel', 'retry']) {
    const answer = await app.inject({ method: 'POST', url: `/admin/jobs/${job.id}/${action}`, headers: { cookie: admin.cookie } });
    assert.equal(answer.statusCode, 403, action);
  }
});

test('the queue is listed in order, without parameters', async () => {
  const [first, second] = [await submit(), await submit()];
  const queue = (await call('GET', '/queue')).json();
  const positions = queue.queued.map((job) => job.queuePosition);
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
  const listed = queue.queued.filter((job) => [first.id, second.id].includes(job.id));
  assert.deepEqual(listed.map((job) => job.id), [first.id, second.id]);
  assert.deepEqual([listed[0].application, listed[0].applicationId], [owner.name, owner.id]);
  assert.ok(queue.total >= 2);
  assert.doesNotMatch(JSON.stringify(queue), /fictional prompt/);
});

test('the history pages and filters', async () => {
  const jobs = [await submit(), await submit()];
  const filter = `applicationId=${owner.id}&operationId=${operation.operationId}&limit=1`;
  const page = (await call('GET', `/jobs?${filter}`)).json();
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].id, jobs[1].id);
  const next = (await call('GET', `/jobs?${filter}&cursor=${page.nextCursor}`)).json();
  assert.equal(next.items[0].id, jobs[0].id);
  assert.equal((await call('GET', `/jobs?applicationId=${randomUUID()}`)).json().items.length, 0);
  assert.ok((await call('GET', '/jobs?status=queued')).json().items.every((job) => job.status === 'queued'));
  assert.equal((await call('GET', `/jobs?cursor=${randomUUID()}`)).statusCode, 400);
  assert.equal((await call('GET', '/jobs?status=nonsense')).statusCode, 400);
});

test('a job shows its request and attempts, never a lease', async () => {
  const job = await submit();
  const worker = await prisma.worker.create({ data: { label: 'fictional worker' } });
  await prisma.attempt.create({
    data: { jobId: job.id, workerId: worker.id, ordinal: 1, status: 'failed', errorCode: 'PROVIDER_ERROR', leaseHash: 'a'.repeat(64), leaseUntil: new Date(), endedAt: new Date() },
  });
  const shown = (await call('GET', `/jobs/${job.id}`)).json();
  assert.deepEqual(shown.parameters, { prompt: 'a fictional prompt' });
  assert.deepEqual(shown.attempts.map((item) => [item.ordinal, item.worker, item.status, item.errorCode]), [[1, 'fictional worker', 'failed', 'PROVIDER_ERROR']]);
  assert.doesNotMatch(JSON.stringify(shown), /lease|a{64}/i);
  assert.equal((await call('GET', `/jobs/${randomUUID()}`)).statusCode, 404);
  assert.equal((await call('GET', '/jobs/not-an-id')).statusCode, 400);
});

test('cancel and retry act once and are audited', async () => {
  const job = await submit();
  assert.equal((await call('POST', `/jobs/${job.id}/retry`)).statusCode, 409, 'not finished');
  const cancelled = await call('POST', `/jobs/${job.id}/cancel`);
  assert.deepEqual([cancelled.statusCode, cancelled.json().status], [202, 'cancelled']);
  const key = { 'idempotency-key': randomUUID() };
  const first = await call('POST', `/jobs/${job.id}/retry`, key);
  assert.equal(first.statusCode, 202, first.body);
  assert.deepEqual([first.json().status, first.json().retryOf], ['queued', job.id]);
  assert.equal((await call('POST', `/jobs/${job.id}/retry`, key)).json().id, first.json().id);
  assert.deepEqual((await call('GET', `/jobs/${job.id}`)).json().retries, [first.json().id]);
  const audit = await prisma.auditEvent.findMany({ where: { targetId: job.id } });
  assert.ok(audit.some((event) => event.type === 'job.cancel_requested'));
  assert.ok(audit.some((event) => event.type === 'job.retried'));

  await prisma.application.update({ where: { id: owner.id }, data: { enabled: false } });
  assert.equal((await call('POST', `/jobs/${job.id}/retry`)).json().code, 'application_disabled');
  await prisma.application.update({ where: { id: owner.id }, data: { enabled: true } });
});

test('a link is given only for a ready file of this job', async () => {
  const job = await submit();
  const asset = await prisma.asset.create({
    data: {
      applicationId: owner.id, objectKey: randomUUID(), name: 'fictional.txt', contentType: 'text/plain',
      sizeBytes: 1n, sha256: '0'.repeat(64), state: 'ready',
    },
  });
  const url = `/jobs/${job.id}/assets/${asset.id}/download`;
  assert.equal((await call('GET', url)).statusCode, 404, 'not a file of this job');
  await prisma.jobInput.create({ data: { jobId: job.id, applicationId: owner.id, name: 'source', assetId: asset.id } });
  assert.equal((await call('GET', `${url}?disposition=inline`)).statusCode, 422);
  assert.equal((await call('GET', url)).json().code, 'storage_not_public');
  assert.equal((await app.inject(`/admin${url}`)).statusCode, 401);
});
