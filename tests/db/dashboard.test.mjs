import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { adminAuth } from '../../apps/server/src/admin-auth.ts';
import { workerStatus } from '../../apps/server/src/admin-dashboard.ts';
import { submitJob } from '../../apps/server/src/jobs.ts';
import { hashPassword } from '../../apps/server/src/password.ts';
import { PRODUCT_VERSION } from '../../apps/server/src/version.ts';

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

const read = async () => (await app.inject({ method: 'GET', url: '/admin/dashboard', headers: admin })).json();

test('the dashboard needs a session', async () => {
  assert.equal((await app.inject('/admin/dashboard')).statusCode, 401);
});

test('it shows workers, jobs and storage, without prompts or secrets', async () => {
  const before_ = await read();
  const application = await prisma.application.create({ data: { name: randomUUID() } });
  const operationId = `mock.${randomUUID()}`;
  await prisma.operation.create({ data: { id: operationId, providerId: 'mock' } });
  const definition = {
    parameterSchema: { type: 'object', additionalProperties: false, properties: { prompt: { type: 'string' } } },
    inputs: [], outputs: [],
  };
  await prisma.operationVersion.create({ data: { operationId, version: '1.0.0', definition, status: 'published' } });
  const job = await submitJob(prisma, application.id, {
    operationId, version: '1.0.0', parameters: { prompt: 'a fictional private prompt' },
  });
  await prisma.asset.create({
    data: {
      applicationId: application.id, objectKey: randomUUID(), name: 'fictional.png', contentType: 'image/png',
      sizeBytes: 2048n, sha256: '0'.repeat(64), state: 'ready',
    },
  });
  const worker = await prisma.worker.create({
    data: { label: `dashboard ${randomUUID()}`, version: PRODUCT_VERSION, ready: true, lastSeenAt: new Date() },
  });

  const shown = await read();
  assert.equal(shown.jobs.queued, (before_.jobs.queued ?? 0) + 1);
  assert.equal(shown.storage.assets, before_.storage.assets + 1);
  assert.equal(shown.storage.bytes, before_.storage.bytes + 2048);
  assert.equal(shown.workers.find((item) => item.id === worker.id).status, 'ready');
  const listed = (await app.inject({ method: 'GET', url: '/admin/workers', headers: admin })).json().items.find((item) => item.id === worker.id);
  assert.deepEqual([listed.status, listed.config, listed.resources], ['ready', { providers: [], models: [] }, null]);
  assert.ok(!('attempts' in listed) && !('credentials' in listed));
  assert.deepEqual([shown.recent[0].id, shown.recent[0].application, shown.recent[0].state], [job.id, application.name, 'queued']);
  assert.equal(typeof shown.queue.paused, 'boolean');
  assert.doesNotMatch(JSON.stringify(shown), /fictional private prompt|passwordHash|tokenHash|desiredConfig|inventory/);
  await prisma.job.update({ where: { id: job.id }, data: { state: 'cancelled' } });
  await prisma.worker.update({ where: { id: worker.id }, data: { lastSeenAt: null, ready: false } });
});

test('the status of a worker tells online from ready', () => {
  const now = Date.now();
  const worker = (change) => ({
    version: PRODUCT_VERSION, ready: true, lastSeenAt: new Date(now), desiredConfig: {}, inventory: null, attempts: [], ...change,
  });
  const status = (change) => workerStatus(worker(change), now);
  assert.equal(status({}), 'ready');
  assert.equal(status({ lastSeenAt: null }), 'offline');
  assert.equal(status({ lastSeenAt: new Date(now - 60_000) }), 'offline');
  assert.equal(status({ version: '0.0.1' }), 'mismatch');
  assert.equal(status({ attempts: [{}], ready: false }), 'busy');
  assert.equal(status({ desiredConfig: { resources: { paused: true } } }), 'paused');
  assert.equal(status({ inventory: { availability: { available: false, reason: 'outside_window' } } }), 'unavailable');
  assert.equal(status({ ready: false }), 'not_ready');
});
