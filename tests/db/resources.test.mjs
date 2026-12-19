import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { adminAuth } from '../../apps/server/src/admin-auth.ts';
import { hashPassword } from '../../apps/server/src/password.ts';
import { submitJob } from '../../apps/server/src/jobs.ts';
import { queueState } from '../../apps/server/src/queue.ts';
import { PRODUCT_VERSION } from '../../apps/server/src/version.ts';
import { workerApi, workerEnrollment } from '../../apps/server/src/worker-api.ts';
import { createWorkerHub, workerSocket } from '../../apps/server/src/worker-link.ts';
import { workerRoutes } from '../../apps/server/src/worker-routes.ts';

const { WebSocket } = globalThis;
const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const Fastify = server('fastify');
const websocket = server('@fastify/websocket');
const prisma = new PrismaClient();
const password = 'fictional passphrase for tests';
let app;
let admin;
let address;
let operation;

before(async () => {
  const data = { email: 'admin@example.invalid', passwordHash: await hashPassword(password) };
  await prisma.adminAccount.upsert({ where: { id: 1 }, create: data, update: data });
  app = Fastify();
  const throttle = { hit: async () => 1, reset: async () => {} };
  await app.register(websocket);
  await app.register(adminAuth, { prefix: '/admin', prisma, secureCookie: true, throttle });
  await app.register(workerEnrollment, { prefix: '/worker', prisma, throttle });
  await app.register(workerApi, {
    prefix: '/worker', prisma,
    routes: async (scope) => { await scope.register(workerRoutes, { prisma, storage: {} }); },
  });
  await app.register(workerApi, {
    prefix: '/ws', prisma,
    routes: async (scope) => { await scope.register(workerSocket, { prisma, hub: createWorkerHub(prisma), checkEveryMs: 50, silentAfterMs: 5000 }); },
  });
  address = (await app.listen({ port: 0, host: '127.0.0.1' })).replace('http', 'ws');
  const opened = await app.inject({ method: 'POST', url: '/admin/auth/login', payload: { email: data.email, password } });
  admin = { cookie: opened.headers['set-cookie'].split(';')[0], 'x-csrf-token': opened.json().csrfToken };
  const operationId = `mock.${randomUUID()}`;
  await prisma.operation.create({ data: { id: operationId, providerId: 'mock' } });
  const definition = {
    parameterSchema: { type: 'object', additionalProperties: false, properties: {} }, inputs: [],
    outputs: [{ name: 'image', mimeTypes: ['image/png'], required: true }], timeoutSeconds: 60,
  };
  await prisma.operationVersion.create({ data: { operationId, version: '1.0.0', definition, status: 'published' } });
  operation = { operationId, version: '1.0.0' };
});
after(async () => {
  await app.close();
  await prisma.$disconnect();
});

const call = (method, url, payload, headers = admin) => app.inject({ method, url, headers, ...(payload && { payload }) });

async function createAgent() {
  const worker = (await call('POST', '/admin/workers', { label: 'PC fictif' })).json();
  const { token } = (await call('POST', `/admin/workers/${worker.id}/enrollment`)).json();
  const { credential } = (await call('POST', '/worker/enroll', {
    enrollmentToken: token, version: PRODUCT_VERSION, installationId: 'install-1', os: 'Windows 11 x64',
  }, {})).json();
  return { id: worker.id, headers: { authorization: `Bearer ${credential}` } };
}
const sync = (agent, inventory = {}) =>
  call('POST', '/worker/sync', { version: PRODUCT_VERSION, appliedRevision: 0, inventory }, agent.headers);
const ready = (availability) => ({ ready: true, operations: [`${operation.operationId}@1.0.0`], ...(availability && { availability }) });
const policy = (agent, body) => call('PUT', `/admin/workers/${agent.id}/resources`, body);
const listed = async (agent) => (await call('GET', '/admin/workers')).json().items.find((item) => item.id === agent.id);
const reason = async () => (await queueState(prisma)).reason;

const night = { timezone: 'Europe/Paris', windows: [{ days: [1, 2, 3, 4, 5], start: '22:00', end: '06:00' }], endPolicy: 'cancel', limits: { minFreeDiskBytes: 50 * 1024 ** 3, maxRamPercent: 80, maxGpuTemperatureC: 85 } };

test('a policy is checked, versioned, and given to the worker with its configuration', async () => {
  const agent = await createAgent();
  assert.equal((await policy(agent, night)).statusCode, 200);
  assert.deepEqual((await policy(agent, night)).json(), { desiredRevision: 2 });
  const answer = (await sync(agent, ready())).json();
  assert.deepEqual(answer.desiredConfig.resources, night);
  assert.equal(answer.desiredRevision, 2);
  assert.deepEqual((await listed(agent)).resources, night);

  const refused = [
    { timezone: 'Mars/Olympus' },
    { windows: night.windows },
    { timezone: 'UTC', windows: [{ days: [1], start: '08:00', end: '08:00' }] },
    { timezone: 'UTC', windows: [{ days: [0], start: '08:00', end: '18:00' }] },
    { timezone: 'UTC', windows: [{ days: [1, 1], start: '08:00', end: '18:00' }] },
    { timezone: 'UTC', windows: [{ days: [1], start: '8:00', end: '18:00' }] },
    { limits: { maxGpuTemperatureC: 200 } },
    { limits: { maxRamPercent: 0 } },
    { endPolicy: 'sometimes' },
  ];
  for (const body of refused) assert.ok([400, 422].includes((await policy(agent, body)).statusCode), JSON.stringify(body));
  assert.deepEqual((await listed(agent)).resources, night, 'a refused policy changes nothing');
  await policy(agent, night);
  assert.equal((await call('PUT', `/admin/workers/${randomUUID()}/resources`, {})).statusCode, 404);
  assert.equal((await call('PUT', `/admin/workers/${agent.id}/resources`, {}, {})).statusCode, 401);

  // A change of catalogue keeps the policy.
  assert.equal((await call('PUT', `/admin/workers/${agent.id}/config`, { providers: [], models: [] })).statusCode, 200);
  assert.deepEqual((await sync(agent, ready())).json().desiredConfig.resources, night);
  // What the contract does not know is dropped, never stored.
  assert.equal((await policy(agent, { paused: false, shell: 'calc' })).statusCode, 200);
  assert.deepEqual((await listed(agent)).resources, { paused: false });
  assert.equal((await policy(agent, {})).statusCode, 200);
  assert.deepEqual((await listed(agent)).resources, {});

});

test('a paused or unavailable worker gets no job and the queue says why', async () => {
  const agent = await createAgent();
  // The other workers of this database would take the job: they are made silent.
  await prisma.worker.updateMany({ where: { id: { not: agent.id } }, data: { lastSeenAt: null } });
  await prisma.job.updateMany({ where: { state: { notIn: ['completed', 'failed', 'cancelled'] } }, data: { state: 'cancelled' } });
  const application = await prisma.application.create({ data: { name: randomUUID() } });
  await sync(agent, ready({ available: true, reason: null }));
  const job = await submitJob(prisma, application.id, { ...operation, parameters: {} });
  const claim = () => call('POST', '/worker/claim', undefined, agent.headers);
  assert.equal(await reason(), null);

  await policy(agent, { paused: true });
  assert.equal(await reason(), 'worker_paused');
  assert.equal((await claim()).statusCode, 204, 'the server refuses even a worker that ignores its pause');
  await policy(agent, {});

  await sync(agent, ready({ available: false, reason: 'out_of_schedule' }));
  assert.equal(await reason(), 'worker_unavailable');
  assert.equal((await claim()).statusCode, 204);
  assert.deepEqual((await listed(agent)).availability, { available: false, reason: 'out_of_schedule' });

  await sync(agent, ready({ available: true, reason: null }));
  assert.equal(await reason(), null);
  assert.equal((await claim()).json().jobId, job.id);

  for (const availability of [{ available: 'no' }, { available: true, reason: 'Out Of Schedule' }, { reason: 'x' }]) {
    assert.equal((await sync(agent, ready(availability))).statusCode, 422, JSON.stringify(availability));
  }
});

test('a worker that stops a job for its resources has it tried again, with a classified error', async () => {
  const agent = await createAgent();
  await prisma.job.updateMany({ where: { state: { notIn: ['completed', 'failed', 'cancelled'] } }, data: { state: 'cancelled' } });
  const application = await prisma.application.create({ data: { name: randomUUID() } });
  await sync(agent, ready());
  const job = await submitJob(prisma, application.id, { ...operation, parameters: {} });
  const claimed = (await call('POST', '/worker/claim', undefined, agent.headers)).json();
  const failure = { leaseToken: claimed.leaseToken, code: 'WORKER_UNAVAILABLE', message: 'x', retryable: true };
  assert.equal((await call('POST', `/worker/attempts/${claimed.attemptId}/fail`, failure, agent.headers)).statusCode, 204);
  const stored = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
  assert.deepEqual([stored.state, stored.errorCode], ['retrying', 'WORKER_UNAVAILABLE']);
});

async function connect(agent) {
  const socket = new WebSocket(`${address}/ws/workers`, { headers: agent.headers });
  const closed = new Promise((resolve) => socket.addEventListener('close', (event) => resolve(event.code)));
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', () => reject(new Error('refused')));
  });
  const send = (type, payload) => socket.send(JSON.stringify({ type, eventId: randomUUID(), timestamp: new Date().toISOString(), payload }));
  return { socket, closed, send };
}
async function until(check) {
  for (let tries = 0; tries < 200; tries += 1) {
    if (await check()) return;
    await sleep(20);
  }
  assert.fail('condition never met');
}

test('measures sent over the connection are kept with their date, and a bad sample is dropped', async () => {
  const agent = await createAgent();
  await sync(agent, ready());
  const link = await connect(agent);
  assert.equal((await listed(agent)).metrics, null);
  const sample = {
    sampledAt: '2026-12-19T07:00:00Z', cpuPercent: 12.5, gpuPercent: 0, ramUsedBytes: 17 * 1024 ** 3, ramTotalBytes: 32 * 1024 ** 3,
    vramUsedBytes: 240 * 1024 ** 2, vramTotalBytes: 8 * 1024 ** 3, diskFreeBytes: 500 * 1024 ** 3, gpuTemperatureC: 51,
  };
  link.send('worker.metrics', sample);
  await until(async () => (await listed(agent)).metrics);
  const shown = await listed(agent);
  assert.deepEqual(shown.metrics, sample);
  assert.ok(Date.now() - Date.parse(shown.metricsAt) < 10_000);

  // A worker without a GPU reports nulls; a malformed or foreign sample changes nothing.
  link.send('worker.metrics', { sampledAt: '2026-12-19T07:00:05Z', gpuTemperatureC: null, vramTotalBytes: null });
  await until(async () => (await listed(agent)).metrics.sampledAt === '2026-12-19T07:00:05Z');
  for (const bad of [{ sampledAt: 'yesterday' }, { sampledAt: '2026-12-19T07:00:09Z', cpuPercent: 'high' }, { sampledAt: '2026-12-19T07:00:09Z', extra: 1 }, {}]) {
    link.send('worker.metrics', bad);
  }
  await sleep(300);
  assert.equal((await listed(agent)).metrics.sampledAt, '2026-12-19T07:00:05Z');
  link.send('worker.heartbeat', {});
  await sleep(100);
  assert.equal(link.socket.readyState, WebSocket.OPEN, 'the connection stays open');
  link.socket.close();
  await link.closed;
});
