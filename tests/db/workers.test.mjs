import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { Writable } from 'node:stream';
import { adminAuth } from '../../apps/server/src/admin-auth.ts';
import { createApiKey } from '../../apps/server/src/api-keys.ts';
import { AttemptRejected, reportAttempt } from '../../apps/server/src/attempts.ts';
import { clientApi } from '../../apps/server/src/client-api.ts';
import { submitJob } from '../../apps/server/src/jobs.ts';
import { hashPassword } from '../../apps/server/src/password.ts';
import { claimJob } from '../../apps/server/src/queue.ts';
import { PRODUCT_VERSION } from '../../apps/server/src/version.ts';
import { workerApi, workerEnrollment } from '../../apps/server/src/worker-api.ts';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const Fastify = server('fastify');
const prisma = new PrismaClient();
const password = 'fictional passphrase for tests';
let logs = '';
let hits = 0;
let app;
let admin;

before(async () => {
  const data = { email: 'admin@example.invalid', passwordHash: await hashPassword(password) };
  await prisma.adminAccount.upsert({ where: { id: 1 }, create: data, update: data });
  const stream = new Writable({ write(chunk, _encoding, done) { logs += chunk; done(); } });
  app = Fastify({ logger: { level: 'trace', stream } });
  await app.register(adminAuth, {
    prefix: '/admin', prisma, secureCookie: true, throttle: { hit: async () => 1, reset: async () => {} },
  });
  await app.register(workerEnrollment, {
    prefix: '/worker', prisma, throttle: { hit: async () => hits += 1, reset: async () => {} },
  });
  // A stand-in for the worker routes of RH-18.
  await app.register(workerApi, {
    prefix: '/agent', prisma,
    routes: async (scope) => { scope.get('/me', async (request) => request.worker); },
  });
  await app.register(clientApi, {
    prefix: '/api', prisma, routes: async (scope) => { scope.get('/me', async () => ({})); },
  });
  const opened = await app.inject({ method: 'POST', url: '/admin/auth/login', payload: { email: data.email, password } });
  admin = { cookie: opened.headers['set-cookie'].split(';')[0], 'x-csrf-token': opened.json().csrfToken };
});
after(async () => {
  await app.close();
  await prisma.$disconnect();
});

const call = (method, url, payload, headers = admin) => app.inject({ method, url, headers, ...(payload && { payload }) });
const createWorker = async () => (await call('POST', '/admin/workers', { label: 'PC fictif' })).json();
const tokenFor = async (id, body) => (await call('POST', `/admin/workers/${id}/enrollment`, body)).json().token;
const enroll = (enrollmentToken, change = {}) => {
  hits = 0;
  return app.inject({
    method: 'POST', url: '/worker/enroll',
    payload: { enrollmentToken, version: PRODUCT_VERSION, installationId: 'install-1', os: 'Windows 11 x64', ...change },
  });
};
const me = (credential) => app.inject({ url: '/agent/me', headers: { authorization: `Bearer ${credential}` } });
const revoke = (id) => call('DELETE', `/admin/workers/${id}/credential`);

test('a token enrolls its worker once and gives an individual credential', async () => {
  const [first, second] = [await createWorker(), await createWorker()];
  const token = await tokenFor(first.id);
  assert.match(token, /^rhe_[\w-]{43}$/);
  const answer = await enroll(token);
  assert.equal(answer.statusCode, 201);
  const { workerId, credential } = answer.json();
  assert.equal(workerId, first.id);
  assert.match(credential, /^rhw_[a-f0-9]{16}_[\w-]{43}$/);
  assert.equal((await enroll(token)).statusCode, 401);
  assert.deepEqual((await me(credential)).json(), { workerId: first.id });

  const other = (await enroll(await tokenFor(second.id))).json();
  assert.notEqual(other.credential, credential);
  assert.deepEqual((await me(other.credential)).json(), { workerId: second.id });
  const listed = (await call('GET', '/admin/workers')).json().items.find((item) => item.id === first.id);
  assert.deepEqual([listed.version, listed.os, listed.ready], [PRODUCT_VERSION, 'Windows 11 x64', false]);
  assert.ok(listed.enrolledAt);

  const stored = JSON.stringify([
    await prisma.enrollmentToken.findMany(), await prisma.workerCredential.findMany(), await prisma.auditEvent.findMany(),
  ]);
  for (const written of [stored, logs, JSON.stringify(listed)]) {
    assert.ok(!written.includes(token.slice(4)) && !written.includes(credential.slice(-43)));
  }
});

test('expired, replaced, forged and simultaneous tokens', async () => {
  const worker = await createWorker();
  const expired = await tokenFor(worker.id);
  await prisma.enrollmentToken.updateMany({ where: { workerId: worker.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await enroll(expired)).statusCode, 401);
  const replaced = await tokenFor(worker.id);
  const current = await tokenFor(worker.id);
  assert.equal((await enroll(replaced)).statusCode, 401);
  assert.equal((await enroll('rhe_unknown')).statusCode, 401);
  const answers = await Promise.all(Array.from({ length: 6 }, () => enroll(current)));
  assert.deepEqual(answers.map((answer) => answer.statusCode).sort(), [201, 401, 401, 401, 401, 401]);
  assert.equal(await prisma.workerCredential.count({ where: { workerId: worker.id, revokedAt: null } }), 1);
});

test('revocation closes the access, the pending token and the running attempt', async () => {
  const worker = await createWorker();
  const { credential } = (await enroll(await tokenFor(worker.id))).json();
  const applicationId = (await prisma.application.create({ data: { name: randomUUID() } })).id;
  const operationId = `mock.${randomUUID()}`;
  await prisma.operation.create({ data: { id: operationId, providerId: 'mock' } });
  const definition = { parameterSchema: { type: 'object', additionalProperties: false, properties: {} }, inputs: [], outputs: [] };
  await prisma.operationVersion.create({ data: { operationId, version: '1.0.0', definition, status: 'published' } });
  await prisma.job.updateMany({ where: { state: 'queued' }, data: { state: 'cancelled' } });
  const job = await submitJob(prisma, applicationId, { operationId, version: '1.0.0', parameters: {} });
  await prisma.worker.update({
    where: { id: worker.id }, data: { ready: true, lastSeenAt: new Date(), readyOperations: [`${operationId}@1.0.0`] },
  });
  const held = await claimJob(prisma, worker.id);
  assert.equal(held.jobId, job.id);
  const pending = await tokenFor(worker.id);

  assert.equal((await revoke(worker.id)).statusCode, 204);
  assert.equal((await revoke(worker.id)).statusCode, 204);
  assert.equal((await me(credential)).statusCode, 401);
  assert.equal((await enroll(pending)).statusCode, 401);
  await assert.rejects(reportAttempt(prisma, worker.id, held.attemptId, held.leaseToken, { phase: 'running' }), AttemptRejected);
  const lost = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
  assert.deepEqual([lost.state, lost.errorCode], ['retrying', 'LEASE_EXPIRED']);
  assert.equal(await claimJob(prisma, worker.id), null);
  assert.equal(await prisma.auditEvent.count({ where: { type: 'worker.revoked', targetId: worker.id } }), 1);
  await prisma.job.update({ where: { id: job.id }, data: { state: 'cancelled' } });

  // A new token restores the worker with another credential.
  const again = (await enroll(await tokenFor(worker.id))).json();
  assert.equal((await me(credential)).statusCode, 401);
  assert.equal((await me(again.credential)).statusCode, 200);
});

test('credentials of one audience are refused by the others', async () => {
  const worker = await createWorker();
  const { credential } = (await enroll(await tokenFor(worker.id))).json();
  const applicationId = (await prisma.application.create({ data: { name: randomUUID() } })).id;
  const { key, prefix, secretHash } = createApiKey();
  await prisma.apiKey.create({ data: { applicationId, prefix, secretHash } });
  assert.equal((await me(key)).statusCode, 401);
  assert.equal((await app.inject({ url: '/agent/me', headers: admin })).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/me', headers: { authorization: `Bearer ${credential}` } })).statusCode, 401);
  assert.equal((await call('GET', '/admin/workers', undefined, { authorization: `Bearer ${credential}` })).statusCode, 401);
});

test('requests are strict, limited and protected', async () => {
  const worker = await createWorker();
  const token = await tokenFor(worker.id, { ttlSeconds: 60 });
  for (const change of [{ extra: 1 }, { version: 'latest' }, { installationId: 'a b' }, { os: '' }]) {
    assert.equal((await enroll(token, change)).statusCode, 422, JSON.stringify(change));
  }
  hits = 10;
  const limited = await app.inject({ method: 'POST', url: '/worker/enroll', payload: {} });
  assert.equal(limited.statusCode, 429);
  assert.equal((await enroll(token)).statusCode, 201);
  const status = async (...args) => (await call(...args)).statusCode;
  assert.equal(await status('POST', `/admin/workers/${worker.id}/enrollment`, { ttlSeconds: 59 }), 422);
  assert.equal(await status('POST', `/admin/workers/${randomUUID()}/enrollment`), 404);
  assert.equal(await status('DELETE', `/admin/workers/${randomUUID()}/credential`), 404);
  assert.equal(await status('POST', '/admin/workers', { label: ' ' }), 400);
  assert.equal(await status('POST', '/admin/workers', { label: 'x' }, { cookie: admin.cookie }), 403);
});
