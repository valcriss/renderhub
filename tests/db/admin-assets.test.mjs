import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { adminAuth } from '../../apps/server/src/admin-auth.ts';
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
const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(32, 2)]);
let app;
let admin;
let application;

before(async () => {
  await ensureBucket(s3, storage.bucket);
  const data = { email: 'admin@example.invalid', passwordHash: await hashPassword(password) };
  await prisma.adminAccount.upsert({ where: { id: 1 }, create: data, update: data });
  app = Fastify();
  const throttle = { hit: async () => 1, reset: async () => {} };
  await app.register(adminAuth, { prefix: '/admin', prisma, secureCookie: true, throttle, files: { storage } });
  const opened = await app.inject({ method: 'POST', url: '/admin/auth/login', payload: { email: data.email, password } });
  admin = { cookie: opened.headers['set-cookie'].split(';')[0], 'x-csrf-token': opened.json().csrfToken };
  application = await prisma.application.create({ data: { name: randomUUID() } });
});
after(async () => {
  await app.close();
  s3.destroy();
  await prisma.$disconnect();
});

const call = (method, url, payload, headers = {}) =>
  app.inject({ method, url: `/admin${url}`, headers: { ...admin, ...headers }, ...(payload !== undefined && { payload }) });
const send = (name, id = application.id, content = png) => call(
  'POST', `/assets?applicationId=${id}&name=${name}&contentType=image%2Fpng`, content, { 'content-type': 'application/octet-stream' },
);
const list = async (query) => (await call('GET', `/assets?applicationId=${application.id}${query}`)).json();

test('a file is imported into the chosen application, found and previewed', async () => {
  const first = await send('Alpha.png');
  assert.equal(first.statusCode, 201, first.body);
  await send('beta.png');
  assert.equal((await send('c.png', randomUUID())).statusCode, 404);
  assert.equal((await send('d.png', application.id, Buffer.from('text'))).statusCode, 422);
  const found = await list('&q=alph&kind=image');
  assert.deepEqual(found.items.map((item) => [item.name, item.application, item.inUse]), [['Alpha.png', application.name, false]]);
  assert.equal((await list('&kind=other')).items.length, 0);
  const page = await list('&limit=1');
  assert.equal(page.items.length, 1);
  assert.notEqual((await list(`&limit=1&cursor=${page.nextCursor}`)).items[0].id, page.items[0].id);
  const link = await call('GET', `/assets/${first.json().id}/download?disposition=inline`);
  assert.equal((await fetch(link.json().url)).status, 200);
  assert.equal((await app.inject('/admin/assets')).statusCode, 401);
});

test('a file named by a job is kept; another is deleted once and stays listed', async () => {
  const [used, free] = [(await send('used.png')).json(), (await send('free.png')).json()];
  const operationId = `mock.${randomUUID()}`;
  await prisma.operation.create({ data: { id: operationId, providerId: 'mock' } });
  await prisma.operationVersion.create({ data: { operationId, version: '1.0.0', definition: {}, status: 'published' } });
  const job = await prisma.job.create({
    data: { applicationId: application.id, operationId, operationVersion: '1.0.0', parameters: {}, state: 'cancelled' },
  });
  await prisma.jobInput.create({ data: { jobId: job.id, applicationId: application.id, assetId: used.id, name: 'source', position: 0 } });
  const refused = await call('DELETE', `/assets/${used.id}`);
  assert.deepEqual([refused.statusCode, refused.json().code], [409, 'asset_in_use']);
  const noCsrf = await app.inject({ method: 'DELETE', url: `/admin/assets/${free.id}`, headers: { cookie: admin.cookie } });
  assert.equal(noCsrf.statusCode, 403);
  assert.equal((await call('DELETE', `/assets/${free.id}`)).statusCode, 204);
  assert.equal((await call('DELETE', `/assets/${free.id}`)).statusCode, 404);
  assert.equal((await call('GET', `/assets/${free.id}/download`)).statusCode, 404);
  assert.deepEqual((await list('&state=deleted')).items.map((item) => item.id), [free.id]);
  assert.equal(await prisma.auditEvent.count({ where: { type: 'asset.deleted', targetId: free.id } }), 1);
});
