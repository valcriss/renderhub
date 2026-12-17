import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { adminAuth } from '../../apps/server/src/admin-auth.ts';
import { clientApi } from '../../apps/server/src/client-api.ts';
import { clientOperations } from '../../apps/server/src/client-operations.ts';
import { resolveJobRequest } from '../../apps/server/src/operations.ts';
import { hashPassword } from '../../apps/server/src/password.ts';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const Fastify = server('fastify');
const prisma = new PrismaClient();
const password = 'fictional passphrase for tests';
let app;
let admin;
let applicationId;
let client;

before(async () => {
  const data = { email: 'admin@example.invalid', passwordHash: await hashPassword(password) };
  await prisma.adminAccount.upsert({ where: { id: 1 }, create: data, update: data });
  app = Fastify();
  await app.register(adminAuth, {
    prefix: '/admin', prisma, secureCookie: true, throttle: { hit: async () => 1, reset: async () => {} },
  });
  await app.register(clientApi, {
    prefix: '/api', prisma,
    routes: async (scope) => { await scope.register(clientOperations, { prisma }); },
  });
  const opened = await app.inject({ method: 'POST', url: '/admin/auth/login', payload: { email: data.email, password } });
  admin = { cookie: opened.headers['set-cookie'].split(';')[0], 'x-csrf-token': opened.json().csrfToken };
  applicationId = (await call('POST', '/admin/applications', { name: randomUUID() })).json().id;
  client = { authorization: `Bearer ${(await call('POST', `/admin/applications/${applicationId}/keys`)).json().key}` };
});
after(async () => {
  await app.close();
  await prisma.$disconnect();
});

const call = (method, url, payload, headers = admin) => app.inject({ method, url, headers, ...(payload && { payload }) });
const status = async (...args) => (await call(...args)).statusCode;
const read = (url) => call('GET', `/api${url}`, undefined, client);

const manifest = (id, version = '1.0.0') => ({
  id, providerId: 'mock', version, displayName: 'Fictional operation', status: 'draft',
  parameterSchema: {
    type: 'object', additionalProperties: false,
    properties: { steps: { type: 'integer', minimum: 1, maximum: 50, default: 20 } },
  },
  inputs: [{ name: 'source', mimeTypes: ['image/png'], required: true }],
  outputs: [{ name: 'image', mimeTypes: ['image/png'], required: true }],
  dependencies: [{ modelId: 'mock-model', version: '1.0.0' }],
  requirements: { gpuRequired: false },
  timeoutSeconds: 60,
  workflowAssetId: 'workflow-mock',
});
const url = (id, version = '1.0.0') => `/admin/operations/${id}/versions/${version}`;
const createPublished = async (id, version) => {
  assert.equal(await status('POST', '/admin/operations', manifest(id, version)), 201);
  assert.equal(await status('POST', `${url(id, version)}/publish`), 204);
};
const newId = () => `mock.${randomUUID()}`;
const createAsset = (owner, contentType = 'image/png', state = 'ready') => prisma.asset.create({
  data: { applicationId: owner, objectKey: randomUUID(), name: 'a', contentType, sizeBytes: 1n, sha256: 'a'.repeat(64), state },
});
const resolve = (body) => prisma.$transaction((tx) => resolveJobRequest(tx, applicationId, body));
const rejected = (body, code, path) => assert.rejects(resolve(body), (error) => {
  assert.equal(error.code, code);
  if (path) assert.deepEqual(error.fieldErrors.map((entry) => entry.path), [path]);
  return true;
});

test('a published version is immutable and only published versions are discovered', async () => {
  const id = newId();
  assert.equal(await status('POST', '/admin/operations', manifest(id)), 201);
  assert.equal((await read(`/operations/${id}`)).statusCode, 404);
  assert.equal(await status('PATCH', `/admin/operations/${id}`, { defaultVersion: '1.0.0' }), 409);
  assert.equal(await status('PUT', url(id), { ...manifest(id), timeoutSeconds: 90 }), 200);
  assert.equal(await status('PUT', url(id), manifest(newId())), 409);
  assert.equal(await status('POST', `${url(id)}/publish`), 204);
  assert.equal(await status('PUT', url(id), manifest(id)), 409);
  assert.equal(await status('POST', '/admin/operations', manifest(id)), 409);
  assert.equal(await status('POST', '/admin/operations', { ...manifest(newId()), status: 'published' }), 422);

  const seen = (await read(`/operations/${id}`)).json();
  assert.equal(seen.defaultVersion, null);
  assert.equal(seen.timeoutSeconds, 90);
  assert.deepEqual(seen.versions, ['1.0.0']);
  for (const hidden of ['workflowAssetId', 'dependencies', 'mapping']) assert.ok(!(hidden in seen), hidden);
  assert.equal(await prisma.auditEvent.count({ where: { targetId: `${id}@1.0.0` } }), 3);
});

test('the default is explicit, published and cleared when it is disabled', async () => {
  const id = newId();
  const source = (await createAsset(applicationId)).id;
  const body = { operationId: id, parameters: {}, inputs: { source } };
  await createPublished(id, '1.0.0');
  await createPublished(id, '2.0.0');
  await rejected(body, 'no_default_version');
  assert.equal(await status('PATCH', `/admin/operations/${id}`, { defaultVersion: '1.0.0' }), 200);
  assert.deepEqual(await resolve(body), {
    operationId: id, version: '1.0.0', parameters: { steps: 20 }, inputs: [{ name: 'source', position: 0, assetId: source }],
  });
  assert.equal((await resolve({ ...body, version: '2.0.0' })).version, '2.0.0');
  assert.equal((await read(`/operations/${id}`)).json().version, '1.0.0');

  assert.equal(await status('POST', `${url(id)}/disable`), 204);
  assert.equal((await prisma.operation.findUniqueOrThrow({ where: { id } })).defaultVersion, null);
  await rejected({ ...body, version: '1.0.0' }, 'operation_unavailable');
  assert.equal((await read(`/operations/${id}?version=1.0.0`)).statusCode, 404);

  assert.equal(await status('PATCH', `/admin/operations/${id}`, { enabled: false }), 200);
  await rejected({ ...body, version: '2.0.0' }, 'operation_unavailable');
  assert.equal((await read(`/operations/${id}`)).statusCode, 404);
});

test('inputs must be ready assets of the application with an accepted type', async () => {
  const id = newId();
  await createPublished(id, '1.0.0');
  const other = (await call('POST', '/admin/applications', { name: randomUUID() })).json().id;
  const request = (source) => ({ operationId: id, version: '1.0.0', parameters: {}, inputs: { source } });
  const refused = [
    (await createAsset(other)).id,
    (await createAsset(applicationId, 'image/png', 'staging')).id,
    (await createAsset(applicationId, 'audio/wav')).id,
    randomUUID(),
    'not-an-id',
  ];
  for (const source of refused) await rejected(request(source), 'invalid_job', '/inputs/source');
  await rejected({ ...request(refused[0]), parameters: { steps: 51 } }, 'invalid_job', '/parameters/steps');
  await rejected({ ...request(refused[0]), workflow: {} }, 'invalid_job', '/workflow');
});

test('disabling waits for the transaction that admits a job', async () => {
  const id = newId();
  await createPublished(id, '1.0.0');
  const source = (await createAsset(applicationId)).id;
  let release;
  const held = new Promise((done) => { release = done; });
  let locked;
  const taken = new Promise((done) => { locked = done; });
  const admission = prisma.$transaction(async (tx) => {
    await resolveJobRequest(tx, applicationId, { operationId: id, version: '1.0.0', parameters: {}, inputs: { source } });
    locked();
    await held;
  });
  await taken;
  let disabled = false;
  const disabling = call('POST', `${url(id)}/disable`).then((answer) => { disabled = true; return answer; });
  await sleep(300);
  assert.equal(disabled, false);
  release();
  await admission;
  assert.equal((await disabling).statusCode, 204);
});

test('the catalogue is paginated and reserved to authenticated callers', async () => {
  for (let index = 0; index < 2; index += 1) await createPublished(newId(), '1.0.0');
  const ids = [];
  let cursor = '';
  do {
    const page = (await read(`/operations?limit=1${cursor}`)).json();
    ids.push(...page.items.map((item) => item.id));
    cursor = page.nextCursor && `&cursor=${encodeURIComponent(page.nextCursor)}`;
  } while (cursor);
  assert.ok(ids.length >= 2);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal((await app.inject({ url: '/api/operations' })).statusCode, 401);
  assert.equal((await app.inject({ url: '/admin/operations', headers: client })).statusCode, 401);
  assert.equal(await status('POST', '/admin/operations', manifest(newId()), { cookie: admin.cookie }), 403);
});
