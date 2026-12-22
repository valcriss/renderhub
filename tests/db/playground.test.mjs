import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { adminAuth } from '../../apps/server/src/admin-auth.ts';
import { workerDeployment } from '../../apps/server/src/catalog.ts';
import { submitJob } from '../../apps/server/src/jobs.ts';
import { ensureBucket } from '../../apps/server/src/storage.ts';
import { hashPassword } from '../../apps/server/src/password.ts';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const { S3Client } = server('@aws-sdk/client-s3');
const Fastify = server('fastify');
const prisma = new PrismaClient();
const s3 = new S3Client({
  endpoint: process.env.S3_ENDPOINT, region: 'us-east-1', forcePathStyle: true, requestChecksumCalculation: 'WHEN_REQUIRED',
  credentials: { accessKeyId: process.env.S3_ACCESS_KEY, secretAccessKey: process.env.S3_SECRET_KEY },
});
const storage = { s3, signer: s3, bucket: 'renderhub-test' };
const password = 'fictional passphrase for tests';
const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(32, 1)]);
const operationId = `mock.${randomUUID()}`;
let app;
let admin;

before(async () => {
  await ensureBucket(s3, storage.bucket);
  const data = { email: 'admin@example.invalid', passwordHash: await hashPassword(password) };
  await prisma.adminAccount.upsert({ where: { id: 1 }, create: data, update: data });
  app = Fastify();
  const throttle = { hit: async () => 1, reset: async () => {} };
  await app.register(adminAuth, { prefix: '/admin', prisma, secureCookie: true, throttle, files: { storage } });
  const opened = await app.inject({ method: 'POST', url: '/admin/auth/login', payload: { email: data.email, password } });
  admin = { cookie: opened.headers['set-cookie'].split(';')[0], 'x-csrf-token': opened.json().csrfToken };
  await prisma.operation.create({ data: { id: operationId, providerId: 'mock' } });
  const definition = {
    displayName: 'Fictional', parameterSchema: { type: 'object', additionalProperties: false, properties: { strength: { type: 'integer', minimum: 1, maximum: 10, default: 3 } } },
    inputs: [{ name: 'source', mimeTypes: ['image/png'], required: true }], outputs: [], workflow: { 1: { class_type: 'Secret', inputs: {} } },
  };
  await prisma.operationVersion.create({ data: { operationId, version: '1.0.0', definition, status: 'published' } });
});
after(async () => {
  await prisma.job.updateMany({ where: { operationId, state: 'queued' }, data: { state: 'cancelled' } });
  await app.close();
  s3.destroy();
  await prisma.$disconnect();
});

const call = (method, url, payload, headers = {}) =>
  app.inject({ method, url: `/admin${url}`, headers: { ...admin, ...headers }, ...(payload !== undefined && { payload }) });
const send = (name, contentType, content) =>
  call('POST', `/playground/assets?name=${name}&contentType=${encodeURIComponent(contentType)}`, content, { 'content-type': 'application/octet-stream' });
const internal = () => prisma.application.findMany({ where: { internal: true } });

test('the operations offered carry their form, never their workflow', async () => {
  const items = (await call('GET', '/playground/operations')).json().items;
  const found = items.find((item) => item.id === operationId);
  assert.deepEqual(found.versions[0].parameterSchema.properties.strength.default, 3);
  assert.ok(!JSON.stringify(found).includes('Secret'));
  assert.equal((await app.inject('/admin/playground/operations')).statusCode, 401);
});

test('a file is checked and stored for one internal application without API keys', async () => {
  const [first, second] = await Promise.all([send('a.png', 'image/png', png), send('b.png', 'image/png', png)]);
  assert.equal(first.statusCode, 201, first.body);
  assert.equal(second.statusCode, 201, second.body);
  assert.equal(first.json().state, 'ready');
  const applications = await internal();
  assert.equal(applications.length, 1);
  assert.ok((await call('GET', '/playground/assets')).json().items.some((item) => item.id === first.json().id));
  assert.equal((await send('c.png', 'image/png', Buffer.from('not a picture'))).statusCode, 422);
  assert.equal((await send('d.svg', 'image/svg+xml', png)).statusCode, 400);
  const keys = await call('POST', `/applications/${applications[0].id}/keys`);
  assert.deepEqual([keys.statusCode, keys.json().code], [409, 'internal_application']);
  const forged = await app.inject({
    method: 'POST', url: '/admin/playground/assets?name=e.png&contentType=image%2Fpng',
    headers: { cookie: admin.cookie, 'content-type': 'application/octet-stream' }, payload: png,
  });
  assert.equal(forged.statusCode, 403);
});

test('a job goes through the catalogue and the same queue', async () => {
  const asset = (await send('source.png', 'image/png', png)).json();
  const body = { operationId, version: '1.0.0', parameters: {}, inputs: { source: asset.id } };
  const key = { 'idempotency-key': randomUUID() };
  const accepted = await call('POST', '/playground/jobs', body, key);
  assert.equal(accepted.statusCode, 202, accepted.body);
  assert.equal(accepted.json().status, 'queued');
  assert.equal((await call('POST', '/playground/jobs', body, key)).json().id, accepted.json().id);
  const stored = await prisma.job.findUniqueOrThrow({ where: { id: accepted.json().id }, include: { application: true } });
  assert.deepEqual([stored.application.internal, stored.parameters], [true, { strength: 3 }]);

  for (const wrong of [{ ...body, parameters: { strength: 11 } }, { ...body, workflow: {} }, { ...body, inputs: { source: randomUUID() } }]) {
    const answer = await call('POST', '/playground/jobs', wrong);
    assert.equal(answer.statusCode, 422, JSON.stringify(wrong));
    assert.ok(answer.json().fieldErrors.length > 0);
  }
  await prisma.application.update({ where: { id: stored.applicationId }, data: { enabled: false } });
  assert.equal((await call('POST', '/playground/jobs', body)).json().code, 'application_disabled');
  await prisma.application.update({ where: { id: stored.applicationId }, data: { enabled: true } });
});

test('a draft is tested by the administrator only, frozen and announced while the test waits', async () => {
  const providerId = `fictional-${randomUUID().slice(0, 8)}`;
  const id = `${providerId}.test`;
  const manifest = {
    id, providerId, version: '1.0.0', displayName: 'Fictional draft', status: 'draft',
    parameterSchema: { type: 'object', additionalProperties: false, properties: {} },
    inputs: [], outputs: [{ name: 'image', mimeTypes: ['image/png'], required: true }],
    dependencies: [], requirements: { gpuRequired: false }, timeoutSeconds: 60,
    workflow: { 1: { class_type: 'Fictional', inputs: {} } }, mapping: [],
  };
  const path = `/operations/${id}/versions/1.0.0`;
  const body = { operationId: id, version: '1.0.0', parameters: {}, inputs: {} };
  assert.equal((await call('POST', '/operations', manifest)).statusCode, 201);
  const offered = (await call('GET', '/playground/operations')).json().items.find((item) => item.id === id);
  assert.equal(offered.versions[0].draft, true);

  // Strict FIFO: refused while no computer could take it.
  assert.equal((await call('POST', '/playground/jobs', body)).json().code, 'draft_not_runnable');
  await prisma.catalogManifest.create({
    data: { kind: 'provider', id: providerId, version: '1.0.0', status: 'approved', definition: { providerId, version: '1.0.0', platform: 'windows-x64' } },
  });
  const worker = await prisma.worker.create({
    data: { label: 'Fictional PC', desiredConfig: { providers: [{ providerId, version: '1.0.0' }], models: [] } },
  });
  const announced = async () => (await prisma.$transaction((tx) => workerDeployment(tx, worker)))
    .operations.map((entry) => entry.operation);
  assert.deepEqual(await announced(), []);

  // A client never reaches a draft, even with its exact version.
  const client = await prisma.application.create({ data: { name: randomUUID() } });
  await assert.rejects(submitJob(prisma, client.id, body), { code: 'operation_unavailable' });

  const accepted = await call('POST', '/playground/jobs', body);
  assert.equal(accepted.statusCode, 202, accepted.body);
  const jobId = accepted.json().id;
  assert.equal(await prisma.auditEvent.count({ where: { type: 'playground.draft_test_submitted', targetId: jobId } }), 1);
  assert.deepEqual(await announced(), [`${id}@1.0.0`]);

  const changed = await call('PUT', path, { ...manifest, timeoutSeconds: 120 });
  assert.deepEqual([changed.statusCode, changed.json().code], [409, 'draft_in_use']);

  assert.equal((await call('POST', `/jobs/${jobId}/cancel`)).statusCode < 300, true);
  assert.deepEqual(await announced(), []);
  assert.equal((await call('PUT', path, { ...manifest, timeoutSeconds: 120 })).statusCode, 200);
  // A retry goes through the client rules: the draft must be submitted again.
  assert.equal((await call('POST', `/jobs/${jobId}/retry`)).json().code, 'operation_unavailable');
  await prisma.worker.delete({ where: { id: worker.id } });
});
