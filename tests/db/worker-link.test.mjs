import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { createWorkerCredential } from '../../apps/server/src/api-keys.ts';
import { cancelJob, submitJob } from '../../apps/server/src/jobs.ts';
import { PRODUCT_VERSION } from '../../apps/server/src/version.ts';
import { workerApi } from '../../apps/server/src/worker-api.ts';
import { createWorkerHub, workerSocket } from '../../apps/server/src/worker-link.ts';
import { workerRoutes } from '../../apps/server/src/worker-routes.ts';

const { WebSocket } = globalThis;
const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const Fastify = server('fastify');
const websocket = server('@fastify/websocket');
const prisma = new PrismaClient();
let app;
let hub;
let address;
let applicationId;
let operation;

before(async () => {
  app = Fastify();
  hub = createWorkerHub(prisma);
  await app.register(websocket);
  await app.register(workerApi, {
    prefix: '/worker', prisma,
    routes: async (scope) => { await scope.register(workerRoutes, { prisma, storage: { s3: null, signer: null, bucket: 'unused' } }); },
  });
  await app.register(workerApi, {
    prefix: '/ws', prisma,
    routes: async (scope) => { await scope.register(workerSocket, { prisma, hub, checkEveryMs: 50, silentAfterMs: 400 }); },
  });
  address = (await app.listen({ port: 0, host: '127.0.0.1' })).replace('http', 'ws');
  applicationId = (await prisma.application.create({ data: { name: randomUUID() } })).id;
  const operationId = `mock.${randomUUID()}`;
  await prisma.operation.create({ data: { id: operationId, providerId: 'mock' } });
  const definition = {
    parameterSchema: { type: 'object', additionalProperties: false, properties: {} }, inputs: [],
    outputs: [{ name: 'image', mimeTypes: ['image/png'], required: true }], timeoutSeconds: 60,
  };
  await prisma.operationVersion.create({ data: { operationId, version: '1.0.0', definition, status: 'published' } });
  operation = { operationId, version: '1.0.0' };
});
beforeEach(async () => {
  await prisma.attempt.updateMany({ where: { status: 'active' }, data: { status: 'cancelled', endedAt: new Date() } });
  await prisma.job.updateMany({ where: { state: { notIn: ['completed', 'failed', 'cancelled'] } }, data: { state: 'cancelled' } });
});
after(async () => {
  await app.close();
  await prisma.$disconnect();
});

async function createAgent() {
  const worker = await prisma.worker.create({ data: { label: 'fictional' } });
  const { credential, prefix, secretHash } = createWorkerCredential();
  await prisma.workerCredential.create({ data: { workerId: worker.id, prefix, secretHash } });
  const headers = { authorization: `Bearer ${credential}` };
  const post = (url, payload) => app.inject({ method: 'POST', url: `/worker${url}`, headers, ...(payload && { payload }) });
  return { id: worker.id, headers, post };
}
const sync = (agent, inventory = {}, change = {}) =>
  agent.post('/sync', { version: PRODUCT_VERSION, appliedRevision: 0, inventory, localAttempt: null, ...change });
const ready = () => ({ ready: true, operations: [`${operation.operationId}@1.0.0`] });
const stored = (id) => prisma.worker.findUniqueOrThrow({ where: { id } });

async function connect(agent) {
  const socket = new WebSocket(`${address}/ws/workers`, { headers: agent.headers });
  const received = [];
  socket.addEventListener('message', (event) => received.push(JSON.parse(event.data)));
  const closed = new Promise((resolve) => socket.addEventListener('close', (event) => resolve(event.code)));
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', () => reject(new Error('refused')));
  });
  const heartbeat = () => socket.send(JSON.stringify({ type: 'worker.heartbeat', eventId: randomUUID(), timestamp: new Date().toISOString(), payload: {} }));
  return { socket, received, closed, heartbeat };
}
async function until(check) {
  for (let tries = 0; tries < 200; tries += 1) {
    if (await check()) return;
    await sleep(20);
  }
  assert.fail('condition never met');
}

test('synchronisation records what the agent is and returns what is wanted', async () => {
  const agent = await createAgent();
  const answer = await sync(agent, { ready: false, operations: [], memoryBytes: 1000 });
  assert.equal(answer.statusCode, 200);
  assert.deepEqual(answer.json(), { desiredRevision: 0, desiredConfig: {}, activeAttempt: null, requiredVersion: PRODUCT_VERSION });
  const worker = await stored(agent.id);
  assert.deepEqual([worker.ready, worker.inventory.memoryBytes, worker.version], [false, 1000, PRODUCT_VERSION]);
  assert.ok(worker.lastSeenAt);
  assert.equal((await sync(agent, {}, { extra: 1 })).statusCode, 422);
  assert.equal((await sync(agent, { ready: 'yes' })).statusCode, 422);
  assert.equal((await app.inject({ method: 'POST', url: '/worker/sync', payload: {} })).statusCode, 401);
});

test('claim, renew and fail go through the routes of the agent', async () => {
  const agent = await createAgent();
  await sync(agent, ready());
  assert.equal((await agent.post('/claim')).statusCode, 204);
  const job = await submitJob(prisma, applicationId, { ...operation, parameters: {} });
  const claimed = (await agent.post('/claim')).json();
  assert.equal(claimed.jobId, job.id);
  assert.equal(claimed.timeoutSeconds, 60);
  assert.equal((await sync(agent, ready())).json().activeAttempt.attemptId, claimed.attemptId);
  assert.deepEqual((await agent.post(`/attempts/${claimed.attemptId}/inputs`, { leaseToken: claimed.leaseToken })).json(), { items: [] });
  assert.equal((await agent.post(`/attempts/${claimed.attemptId}/inputs`, { leaseToken: 'forged' })).statusCode, 409);

  const attempt = `/attempts/${claimed.attemptId}`;
  const proof = { leaseToken: claimed.leaseToken };
  assert.equal((await agent.post(`${attempt}/renew`, { ...proof, phase: 'running', progress: 10 })).statusCode, 200);
  assert.equal((await agent.post(`${attempt}/renew`, { leaseToken: 'forged', phase: 'running' })).statusCode, 409);
  assert.equal((await (await createAgent()).post(`${attempt}/renew`, { ...proof, phase: 'running' })).statusCode, 409);
  assert.equal((await agent.post(`${attempt}/complete`, proof)).statusCode, 409);
  const file = { ...proof, outputName: 'image', name: 'a.png', contentType: 'image/png', sizeBytes: 1, sha256: 'a'.repeat(64) };
  assert.equal((await agent.post(`${attempt}/uploads`, file)).statusCode, 503);
  assert.equal((await agent.post(`${attempt}/uploads/unknown/complete`, proof)).statusCode, 422);
  const failure = { ...proof, code: 'PROVIDER_CRASH', message: 'C:\\fictional\\path', retryable: true };
  assert.equal((await agent.post(`${attempt}/fail`, failure)).statusCode, 204);
  assert.equal((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).state, 'retrying');
});

test('an attempt the agent never received is dropped once its lease lapses', async () => {
  const agent = await createAgent();
  await sync(agent, ready());
  const job = await submitJob(prisma, applicationId, { ...operation, parameters: {} });
  const { attemptId } = (await agent.post('/claim')).json();
  // Still leased: the answer of the claim may be on its way.
  assert.equal((await sync(agent, ready())).json().activeAttempt.attemptId, attemptId);
  await prisma.attempt.update({ where: { id: attemptId }, data: { leaseUntil: new Date(Date.now() - 1000) } });
  assert.equal((await sync(agent, ready(), { localAttempt: { attemptId } })).json().activeAttempt.attemptId, attemptId);
  assert.equal((await sync(agent, ready())).json().activeAttempt, null);
  assert.equal((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).state, 'retrying');
});

test('the connection carries heartbeats and hints', async () => {
  const [agent, other] = [await createAgent(), await createAgent()];
  await sync(agent, ready());
  const link = await connect(agent);
  const bystander = await connect(other);
  await prisma.worker.update({ where: { id: agent.id }, data: { lastSeenAt: new Date(0) } });
  link.heartbeat();
  await until(async () => (await stored(agent.id)).lastSeenAt.getTime() > 0);

  const job = await submitJob(prisma, applicationId, { ...operation, parameters: {} });
  const event = () => prisma.outboxEvent.findFirstOrThrow({ where: { jobId: job.id }, orderBy: { occurredAt: 'desc' } });
  await hub.notify(await event());
  await until(() => link.received.some((message) => message.type === 'job.available') && bystander.received.length === 1);

  const claimed = (await agent.post('/claim')).json();
  await cancelJob(prisma, applicationId, job.id);
  await hub.notify(await event());
  await until(() => link.received.some((message) => message.type === 'job.cancel'));
  assert.equal(link.received.at(-1).payload.attemptId, claimed.attemptId);
  assert.ok(!bystander.received.some((message) => message.type === 'job.cancel'));

  await prisma.worker.update({ where: { id: agent.id }, data: { desiredRevision: 1 } });
  link.heartbeat();
  await until(() => link.received.some((message) => message.type === 'config.changed'));
  for (const message of link.received) assert.deepEqual(Object.keys(message), ['type', 'eventId', 'timestamp', 'payload']);
  link.socket.close();
  bystander.socket.close();
});

test('revocation, silence, replacement and abuse close the connection', async () => {
  const agent = await createAgent();
  const first = await connect(agent);
  const second = await connect(agent);
  assert.equal(await first.closed, 4000);
  await prisma.workerCredential.updateMany({ where: { workerId: agent.id }, data: { revokedAt: new Date() } });
  assert.equal(await second.closed, 4401);
  await until(() => !hub.connected.has(agent.id));
  await assert.rejects(connect(agent));

  const silent = await connect(await createAgent());
  assert.equal(await silent.closed, 1006);
  const noisy = await connect(await createAgent());
  noisy.socket.send('not json');
  assert.equal(await noisy.closed, 4400);
});
