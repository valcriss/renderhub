import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { adminAuth } from '../../apps/server/src/admin-auth.ts';
import { cancelJob, submitJob } from '../../apps/server/src/jobs.ts';
import { hashPassword } from '../../apps/server/src/password.ts';
import { deliverWebhooks, deliveryDelayMs, enqueueWebhook } from '../../apps/server/src/webhooks.ts';
import { verifyWebhook } from '../../examples/verify-webhook.mjs';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const Fastify = server('fastify');
const Ajv = server('ajv/dist/2020.js');
const addFormats = createRequire(import.meta.url)('ajv-formats');
const prisma = new PrismaClient();
const ajv = new Ajv({ strict: false });
addFormats(ajv);
const matchesContract = ajv.compile(JSON.parse(readFileSync(new URL('../../contracts/webhook-event.schema.json', import.meta.url))));
const password = 'fictional passphrase for tests';
const key = randomBytes(32);
const named = new Set(['127.0.0.1']);
const received = [];
const answers = [];
let receiver;
let target;
let app;
let closed;
let admin;
let operation;

before(async () => {
  receiver = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      received.push({ url: request.url, headers: request.headers, body });
      const answer = answers.shift() ?? 204;
      if (answer === 'silent') return;
      response.writeHead(answer, answer === 302 ? { location: `${target}/elsewhere` } : {});
      response.end();
    });
  });
  await new Promise((done) => receiver.listen(0, '127.0.0.1', done));
  target = `http://127.0.0.1:${receiver.address().port}`;

  const data = { email: 'admin@example.invalid', passwordHash: await hashPassword(password) };
  await prisma.adminAccount.upsert({ where: { id: 1 }, create: data, update: data });
  const build = async (webhooks) => {
    const built = Fastify();
    const throttle = { hit: async () => 1, reset: async () => {} };
    await built.register(adminAuth, { prefix: '/admin', prisma, secureCookie: true, throttle, webhooks });
    return built;
  };
  app = await build({ key, named });
  closed = await build({ key: null, named });
  const opened = await app.inject({ method: 'POST', url: '/admin/auth/login', payload: { email: data.email, password } });
  admin = { cookie: opened.headers['set-cookie'].split(';')[0], 'x-csrf-token': opened.json().csrfToken };
  const operationId = `mock.${randomUUID()}`;
  await prisma.operation.create({ data: { id: operationId, providerId: 'mock' } });
  const definition = { parameterSchema: { type: 'object', additionalProperties: false, properties: {} }, inputs: [], outputs: [] };
  await prisma.operationVersion.create({ data: { operationId, version: '1.0.0', definition, status: 'published' } });
  operation = { operationId, version: '1.0.0' };
});
beforeEach(async () => {
  received.length = 0;
  answers.length = 0;
  await prisma.webhookDelivery.updateMany({ where: { status: 'pending' }, data: { status: 'dead' } });
});
after(async () => {
  await Promise.all([app.close(), closed.close()]);
  receiver.closeAllConnections();
  receiver.close();
  await prisma.$disconnect();
});

const call = (method, url, payload, on = app) => on.inject({ method, url: `/admin${url}`, headers: admin, ...(payload && { payload }) });
const hook = (application, path = '') => `/applications/${application.id}/webhook${path}`;
const application = () => prisma.application.create({ data: { name: randomUUID() } });
async function configured(change = {}) {
  const app_ = await application();
  const answer = await call('PUT', hook(app_), { url: `${target}/hooks`, ...change });
  assert.equal(answer.statusCode, 201, answer.body);
  return { ...app_, secret: answer.json().secret };
}
/** A cancelled job of the application, its events handed to the webhooks as the server does. */
async function cancelled(owner) {
  const job = await submitJob(prisma, owner.id, { ...operation, parameters: {} });
  await cancelJob(prisma, owner.id, job.id);
  const events = await prisma.outboxEvent.findMany({ where: { jobId: job.id }, orderBy: { occurredAt: 'asc' } });
  for (const event of events) await enqueueWebhook(prisma, event);
  return { job, events };
}
const deliveries = async (owner) => (await call('GET', hook(owner, '/deliveries'))).json().items;
const deliver = (options = {}) => deliverWebhooks({ prisma, key, named, ...options });
const due = (owner) => prisma.webhookDelivery.updateMany({ where: { applicationId: owner.id }, data: { nextAttemptAt: new Date() } });

test('the secret is given once, stored encrypted, and can be rotated', async () => {
  const owner = await application();
  assert.equal((await call('GET', hook(owner))).statusCode, 404);
  const created = await call('PUT', hook(owner), { url: 'https://hooks.example/renderhub' });
  assert.equal(created.statusCode, 201);
  const { secret } = created.json();
  assert.match(secret, /^whsec_[A-Za-z0-9_-]{43}$/);
  const stored = await prisma.webhookConfig.findUniqueOrThrow({ where: { applicationId: owner.id } });
  assert.ok(!stored.encryptedSecret.includes(secret));

  const shown = (await call('GET', hook(owner))).json();
  assert.deepEqual([shown.url, shown.enabled, shown.statusChanges, shown.secret], ['https://hooks.example/renderhub', true, false, undefined]);
  const updated = await call('PUT', hook(owner), { url: 'https://hooks.example/other', statusChanges: true });
  assert.deepEqual([updated.statusCode, updated.json().secret, updated.json().statusChanges], [200, undefined, true]);
  const rotated = (await call('POST', hook(owner, '/secret'))).json().secret;
  assert.notEqual(rotated, secret);
  const audit = await prisma.auditEvent.findMany({ where: { targetId: owner.id, type: { startsWith: 'webhook.' } } });
  assert.deepEqual(audit.map((event) => event.type).sort(), ['webhook.created', 'webhook.secret_rotated', 'webhook.updated']);
  assert.ok(!JSON.stringify(audit).includes(secret));
});

test('unsafe addresses, unknown applications and a server without key are refused', async () => {
  const owner = await application();
  for (const url of ['http://hooks.example', 'https://10.0.0.1/x', 'https://169.254.169.254/x', 'https://user:pass@hooks.example', 'x']) {
    assert.equal((await call('PUT', hook(owner), { url })).statusCode, 422, url);
  }
  assert.equal((await call('PUT', hook({ id: randomUUID() }), { url: `${target}/x` })).statusCode, 404);
  assert.equal((await call('POST', hook(owner, '/secret'))).statusCode, 404);
  assert.equal((await call('DELETE', hook(owner))).statusCode, 404);
  assert.equal((await call('PUT', hook(owner), { url: `${target}/x` }, closed)).statusCode, 503);
  assert.equal((await app.inject({ method: 'GET', url: `/admin${hook(owner)}` })).statusCode, 401);
});

test('a final event is signed, matches the contract and is sent once', async () => {
  const owner = await configured();
  const { job, events } = await cancelled(owner);
  for (const event of events) await enqueueWebhook(prisma, event);
  assert.deepEqual((await deliveries(owner)).map((item) => item.type), ['job.cancelled'], 'queued is not an event of webhooks');

  await Promise.all([deliver(), deliver()]);
  assert.equal(received.length, 1);
  const [request] = received;
  assert.equal(request.url, '/hooks');
  assert.equal(request.headers['content-type'], 'application/json');
  const event = verifyWebhook(owner.secret, request.headers, request.body, new Set());
  assert.deepEqual([event.jobId, event.applicationId, event.status, event.type], [job.id, owner.id, 'cancelled', 'job.cancelled']);
  assert.ok(matchesContract(JSON.parse(request.body)), ajv.errorsText(matchesContract.errors));
  const [item] = await deliveries(owner);
  assert.deepEqual([item.status, item.attempts, item.lastStatusCode, item.lastError], ['delivered', 1, 204, null]);
  assert.equal(await deliver(), 0);
});

test('status changes are sent only when asked, and an application without webhook gets nothing', async () => {
  const [quiet, chatty, none] = [await configured(), await configured({ statusChanges: true }), await application()];
  for (const owner of [quiet, chatty, none]) {
    const job = await submitJob(prisma, owner.id, { ...operation, parameters: {} });
    const event = await prisma.outboxEvent.create({
      data: { type: 'job.status_changed', jobId: job.id, applicationId: owner.id, payload: { status: 'running' } },
    });
    await enqueueWebhook(prisma, event);
  }
  assert.equal((await deliveries(quiet)).length, 0);
  assert.equal((await deliveries(none)).length, 0);
  await deliver();
  assert.equal(received.length, 1);
  assert.equal(JSON.parse(received[0].body).status, 'running');
  assert.ok(matchesContract(JSON.parse(received[0].body)));
  assert.equal(chatty.id, JSON.parse(received[0].body).applicationId);
});

test('a failure is retried with the same message, then dead, then replayed by hand', async () => {
  const owner = await configured();
  const { job } = await cancelled(owner);
  answers.push(500, 302, 'silent');
  const options = { maxAttempts: 3, timeoutMs: 300 };
  const seen = [];
  for (const [code, error] of [[500, 'http_error'], [302, 'redirect'], [null, 'timeout']]) {
    await deliver(options);
    const [item] = await deliveries(owner);
    seen.push([item.lastStatusCode, item.lastError]);
    assert.deepEqual([item.lastStatusCode, item.lastError], [code, error]);
    if (item.status === 'pending') {
      assert.ok(Date.parse(item.nextAttemptAt) > Date.now() + 20_000, 'the next try waits');
      assert.equal(await deliver(options), 0, 'nothing is due yet');
      await due(owner);
    }
  }
  const [dead] = await deliveries(owner);
  assert.deepEqual([dead.status, dead.attempts], ['dead', 3]);
  assert.equal((await call('GET', hook(owner, '/deliveries?status=dead'))).json().items.length, 1);
  assert.equal(received.length, 3);
  assert.ok(received.every((request) => request.url === '/hooks'), 'a redirect is not followed');
  assert.equal(new Set(received.map((request) => request.body)).size, 1);
  assert.equal(new Set(received.map((request) => request.headers['rh-event-id'])).size, 1);
  // Polling is the fallback: the job is readable whatever the webhook did.
  assert.equal((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).state, 'cancelled');

  assert.equal((await call('POST', hook(owner, `/deliveries/${randomUUID()}/replay`))).statusCode, 404);
  assert.equal((await call('POST', hook(await configured(), `/deliveries/${dead.id}/replay`))).statusCode, 404, 'another application');
  assert.equal((await call('POST', hook(owner, `/deliveries/${dead.id}/replay`))).statusCode, 202);
  await deliver(options);
  assert.equal((await deliveries(owner))[0].status, 'delivered');
  assert.equal(received.at(-1).body, received[0].body);
  const known = new Set();
  assert.equal(verifyWebhook(owner.secret, received[0].headers, received[0].body, known).jobId, job.id);
  assert.equal(verifyWebhook(owner.secret, received.at(-1).headers, received.at(-1).body, known), 'duplicate');
});

test('the address is checked again at delivery, and a disabled webhook receives nothing', async () => {
  const owner = await configured();
  await cancelled(owner);
  await deliver({ named: new Set() });
  assert.equal((await deliveries(owner))[0].lastError, 'blocked_address');
  assert.equal(received.length, 0);

  await due(owner);
  await call('PUT', hook(owner), { url: `${target}/hooks`, enabled: false });
  await deliver();
  assert.deepEqual([(await deliveries(owner))[0].status, (await deliveries(owner))[0].lastError], ['dead', 'disabled']);
  assert.equal(received.length, 0);

  const removed = await configured();
  await cancelled(removed);
  assert.equal((await call('DELETE', hook(removed))).statusCode, 204);
  assert.equal((await deliveries(removed))[0].status, 'dead');
  assert.equal(await deliver(), 0);

  const disabled = await configured();
  await cancelled(disabled);
  await prisma.application.update({ where: { id: disabled.id }, data: { enabled: false } });
  await deliver();
  assert.equal(received.length, 0);
});

test('a secret that cannot be read sends nothing', async () => {
  const owner = await configured();
  await cancelled(owner);
  await deliver({ key: randomBytes(32) });
  assert.equal((await deliveries(owner))[0].lastError, 'secret_unreadable');
  assert.equal(received.length, 0);
});

test('the delay between tries grows and stays bounded', () => {
  assert.equal(deliveryDelayMs(1, 0.5), 30_000);
  assert.equal(deliveryDelayMs(3, 0.5), 120_000);
  assert.equal(deliveryDelayMs(30, 0.5), 6 * 3600_000);
  assert.ok(deliveryDelayMs(1, 0) >= 24_000 && deliveryDelayMs(1, 0.999) <= 36_000);
});
