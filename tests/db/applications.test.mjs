import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { Writable } from 'node:stream';
import { adminAuth } from '../../apps/server/src/admin-auth.ts';
import { clientApi } from '../../apps/server/src/client-api.ts';
import { findOwnedAsset, findOwnedJob } from '../../apps/server/src/ownership.ts';
import { hashPassword } from '../../apps/server/src/password.ts';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const Fastify = server('fastify');
const prisma = new PrismaClient();
const password = 'fictional passphrase for tests';
let logs = '';
let app;
let admin;

before(async () => {
  // The auth tests may already have created the single account.
  const data = { email: 'admin@example.invalid', passwordHash: await hashPassword(password) };
  await prisma.adminAccount.upsert({ where: { id: 1 }, create: data, update: data });
  const stream = new Writable({ write(chunk, _encoding, done) { logs += chunk; done(); } });
  app = Fastify({ logger: { level: 'trace', stream } });
  await app.register(adminAuth, {
    prefix: '/admin', prisma, secureCookie: true, throttle: { hit: async () => 1, reset: async () => {} },
  });
  // Stand-ins for the job and asset routes of later tickets.
  await app.register(clientApi, {
    prefix: '/client', prisma,
    routes: async (scope) => {
      for (const [path, find] of [['jobs', findOwnedJob], ['assets', findOwnedAsset]]) {
        scope.get(`/${path}/:id`, async (request, reply) => {
          const found = await find(prisma, request.client.applicationId, request.params.id);
          return found ? { id: found.id } : reply.code(404).send({ code: 'not_found' });
        });
      }
    },
  });
  const opened = await app.inject({ method: 'POST', url: '/admin/auth/login', payload: { email: data.email, password } });
  admin = { cookie: opened.headers['set-cookie'].split(';')[0], 'x-csrf-token': opened.json().csrfToken };
});
after(async () => {
  await app.close();
  await prisma.$disconnect();
});

const call = (method, url, payload, headers = admin) => app.inject({ method, url, headers, ...(payload && { payload }) });
const createApplication = async () => (await call('POST', '/admin/applications', { name: randomUUID() })).json();
const createKey = async (applicationId) => (await call('POST', `/admin/applications/${applicationId}/keys`)).json();
const get = (url, key) => app.inject({ url, headers: key ? { authorization: `Bearer ${key}` } : {} });

async function createResources(applicationId) {
  const operationId = `mock.${randomUUID()}`;
  await prisma.operation.create({ data: { id: operationId, providerId: 'mock' } });
  await prisma.operationVersion.create({ data: { operationId, version: '1.0.0', definition: {}, status: 'published' } });
  const job = await prisma.job.create({ data: { applicationId, operationId, operationVersion: '1.0.0', parameters: {} } });
  const asset = await prisma.asset.create({
    data: { applicationId, objectKey: randomUUID(), name: 'a.png', contentType: 'image/png', sizeBytes: 1n, sha256: 'a'.repeat(64) },
  });
  return [`/client/jobs/${job.id}`, `/client/assets/${asset.id}`];
}

test('a key is shown once and only its hash is stored', async () => {
  const application = await createApplication();
  const created = await createKey(application.id);
  assert.match(created.key, /^rhk_[a-f0-9]{16}_[\w-]{43}$/);
  const listed = (await call('GET', `/admin/applications/${application.id}/keys`)).json();
  assert.deepEqual(Object.keys(listed.items[0]).sort(), ['createdAt', 'id', 'lastUsedAt', 'prefix', 'revokedAt']);
  const stored = JSON.stringify(await prisma.apiKey.findMany());
  const audited = JSON.stringify(await prisma.auditEvent.findMany());
  const secret = created.key.slice(-43);
  for (const written of [stored, audited, logs, JSON.stringify(listed)]) assert.ok(!written.includes(secret));
});

test('a key reaches its own resources and nothing of another application', async () => {
  const [first, second] = [await createApplication(), await createApplication()];
  const [keyA, keyB] = [(await createKey(first.id)).key, (await createKey(second.id)).key];
  const [ownA, ownB] = [await createResources(first.id), await createResources(second.id)];
  for (const url of ownA) assert.equal((await get(url, keyA)).statusCode, 200);
  assert.ok((await prisma.apiKey.findFirstOrThrow({ where: { applicationId: first.id } })).lastUsedAt);
  for (const [index, url] of ownB.entries()) {
    const foreign = await get(url, keyA);
    const missing = await get(url.replace(/[^/]+$/, randomUUID()), keyA);
    const malformed = await get(url.replace(/[^/]+$/, 'not-an-id'), keyA);
    assert.deepEqual([foreign.statusCode, missing.statusCode, malformed.statusCode], [404, 404, 404]);
    assert.equal(foreign.body, missing.body);
    assert.equal((await get(ownA[index], keyB)).statusCode, 404);
    assert.equal((await get(url, keyB)).statusCode, 200);
  }
});

test('missing, forged, revoked and disabled credentials are refused alike', async () => {
  const application = await createApplication();
  const [first, second] = [await createKey(application.id), await createKey(application.id)];
  const [url] = await createResources(application.id);
  const refused = async (key) => {
    const answer = await get(url, key);
    assert.equal(answer.statusCode, 401);
    assert.equal(answer.headers['www-authenticate'], 'Bearer');
  };
  await refused(undefined);
  await refused('not-a-key');
  await refused(`${first.key.slice(0, -43)}${second.key.slice(-43)}`);
  assert.equal((await get(url, first.key)).statusCode, 200);
  const revoke = () => call('DELETE', `/admin/applications/${application.id}/keys/${first.id}`);
  assert.deepEqual([(await revoke()).statusCode, (await revoke()).statusCode], [204, 204]);
  await refused(first.key);
  assert.equal((await get(url, second.key)).statusCode, 200);
  await call('PATCH', `/admin/applications/${application.id}`, { enabled: false });
  await refused(second.key);
  await call('PATCH', `/admin/applications/${application.id}`, { enabled: true });
  assert.equal((await get(url, second.key)).statusCode, 200);
  assert.equal(await prisma.auditEvent.count({ where: { type: 'api_key.revoked', targetId: first.id } }), 1);
});

test('administration and client credentials are not interchangeable', async () => {
  const application = await createApplication();
  const { key } = await createKey(application.id);
  const [url] = await createResources(application.id);
  assert.equal((await app.inject({ url, headers: admin })).statusCode, 401);
  assert.equal((await get('/admin/applications', key)).statusCode, 401);
});

test('administration requires CSRF, validates input and does not cross applications', async () => {
  const application = await createApplication();
  const other = await createApplication();
  const { id: keyId } = await createKey(other.id);
  const noCsrf = await call('POST', '/admin/applications', { name: 'x' }, { cookie: admin.cookie });
  assert.equal(noCsrf.statusCode, 403);
  const status = async (...args) => (await call(...args)).statusCode;
  assert.equal(await status('POST', '/admin/applications', { name: application.name }), 409);
  assert.equal(await status('POST', '/admin/applications', { name: '  ' }), 400);
  assert.equal(await status('PATCH', `/admin/applications/${other.id}`, { name: application.name }), 409);
  assert.equal(await status('PATCH', `/admin/applications/${application.id}`, {}), 400);
  assert.equal(await status('PATCH', `/admin/applications/${randomUUID()}`, { enabled: false }), 404);
  assert.equal(await status('POST', `/admin/applications/${randomUUID()}/keys`), 404);
  assert.equal(await status('GET', `/admin/applications/not-an-id/keys`), 400);
  assert.equal(await status('DELETE', `/admin/applications/${application.id}/keys/${keyId}`), 404);
  assert.equal((await prisma.apiKey.findUniqueOrThrow({ where: { id: keyId } })).revokedAt, null);
});
