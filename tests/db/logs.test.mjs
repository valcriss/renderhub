import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { adminAuth } from '../../apps/server/src/admin-auth.ts';
import { purgeLogs, recordFailure } from '../../apps/server/src/logging.ts';
import { hashPassword } from '../../apps/server/src/password.ts';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const Fastify = server('fastify');
const prisma = new PrismaClient();
const password = 'fictional passphrase for tests';
let app;
let admin;

before(async () => {
  const data = { email: 'admin@example.invalid', passwordHash: await hashPassword(password) };
  await prisma.adminAccount.upsert({ where: { id: 1 }, create: data, update: data });
  app = Fastify();
  const throttle = { hit: async () => 1, reset: async () => {} };
  await app.register(adminAuth, { prefix: '/admin', prisma, secureCookie: true, throttle });
  const opened = await app.inject({ method: 'POST', url: '/admin/auth/login', payload: { email: data.email, password } });
  admin = { cookie: opened.headers['set-cookie'].split(';')[0] };
});
after(async () => {
  await app.close();
  await prisma.$disconnect();
});

const get = (url) => app.inject({ url: `/admin${url}`, headers: admin });

test('every change of a job and of its attempts leaves an entry, with codes only', async () => {
  const application = await prisma.application.create({ data: { name: randomUUID() } });
  const operationId = `mock.${randomUUID()}`;
  await prisma.operation.create({ data: { id: operationId, providerId: 'mock' } });
  await prisma.operationVersion.create({ data: { operationId, version: '1.0.0', definition: {}, status: 'published' } });
  const worker = await prisma.worker.create({ data: { label: 'fictional' } });
  const job = await prisma.job.create({
    data: { applicationId: application.id, operationId, operationVersion: '1.0.0', parameters: { prompt: 'private prompt' } },
  });
  await prisma.job.update({ where: { id: job.id }, data: { state: 'assigned' } });
  const attempt = await prisma.attempt.create({
    data: { jobId: job.id, workerId: worker.id, ordinal: 1, leaseHash: 'a'.repeat(64), leaseUntil: new Date(Date.now() + 60_000) },
  });
  await prisma.attempt.update({ where: { id: attempt.id }, data: { status: 'failed', endedAt: new Date(), errorCode: 'PROVIDER_CRASH' } });
  await prisma.job.update({ where: { id: job.id }, data: { state: 'failed', errorCode: 'PROVIDER_CRASH', errorMessage: 'C:\\private\\path' } });
  // Not a change of state: no entry.
  await prisma.job.update({ where: { id: job.id }, data: { progress: 10 } });

  const answer = await get(`/logs?jobId=${job.id}`);
  assert.deepEqual(answer.json().items.map((entry) => [entry.source, entry.level, entry.code, entry.message]).reverse(), [
    ['job', 'info', 'job.queued', null],
    ['job', 'info', 'job.assigned', null],
    ['attempt', 'info', 'attempt.started', null],
    ['attempt', 'error', 'attempt.failed', 'PROVIDER_CRASH'],
    ['job', 'error', 'job.failed', 'PROVIDER_CRASH'],
  ]);
  assert.doesNotMatch(answer.body, /private/);
  assert.equal((await get(`/logs?workerId=${worker.id}&level=error`)).json().items.length, 1);
  assert.equal((await get(`/logs?attemptId=${attempt.id}`)).json().items.length, 2);
  const first = (await get(`/logs?jobId=${job.id}&limit=2`)).json();
  const next = (await get(`/logs?jobId=${job.id}&limit=2&cursor=${first.nextCursor}`)).json();
  assert.equal(next.items.length, 2);
  assert.notEqual(next.items[0].id, first.items[1].id);

  const exported = await get(`/logs/export?jobId=${job.id}`);
  assert.match(exported.headers['content-disposition'], /attachment/);
  assert.deepEqual(exported.body.trim().split('\n').map((line) => JSON.parse(line).code).at(0), 'job.queued');
  const audit = (await get('/audit?limit=1')).json();
  assert.deepEqual([audit.items[0].type, audit.items[0].admin], ['logs.exported', 'admin@example.invalid']);
  assert.ok(audit.nextCursor);
  for (const url of ['/logs', '/logs/export', '/audit']) assert.equal((await app.inject(`/admin${url}`)).statusCode, 401);
});

test('a failure of the server is kept without its cause; old entries are purged', async () => {
  const lines = [];
  await recordFailure(prisma, { error: (value) => lines.push(value) }, 'sweep.failed', new Error('fictional'));
  assert.equal(lines.length, 1);
  const [entry] = (await get('/logs?source=server')).json().items;
  assert.deepEqual([entry.code, entry.message], ['sweep.failed', null]);
  await prisma.logEntry.update({ where: { id: BigInt(entry.id) }, data: { at: new Date(Date.now() - 40 * 24 * 3600_000) } });
  assert.equal((await purgeLogs(prisma, 30)).count, 1);
});
