import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { adminAuth } from '../../apps/server/src/admin-auth.ts';
import { syncUpdate } from '../../apps/server/src/agent-releases.ts';
import { hashPassword } from '../../apps/server/src/password.ts';
import { claimJob, queueState } from '../../apps/server/src/queue.ts';
import { ensureBucket } from '../../apps/server/src/storage.ts';
import { PRODUCT_VERSION } from '../../apps/server/src/version.ts';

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
const programs = { 'renderhub-agent.exe': Buffer.from('fictional program'), 'renderhub-agentw.exe': Buffer.from('fictional background') };
const manifest = JSON.stringify({
  version: PRODUCT_VERSION, platform: 'windows-x86_64',
  files: Object.entries(programs).map(([name, content]) => ({ name, size: content.length, sha256: createHash('sha256').update(content).digest('hex') })),
});
// The server only stores it: the agent is the one that verifies.
const signature = 'ab'.repeat(64);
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
});
after(async () => {
  await app.close();
  s3.destroy();
  await prisma.$disconnect();
});

const call = (method, url, payload, headers = {}) =>
  app.inject({ method, url: `/admin${url}`, headers: { ...admin, ...headers }, ...(payload !== undefined && { payload }) });
const file = (name, content = programs[name]) => call(
  'POST', `/releases/${PRODUCT_VERSION}/files/${name}`, content, { 'content-type': 'application/octet-stream' },
);

test('a release is published once all its announced files are there', async () => {
  assert.equal((await call('POST', '/releases', { manifest: '{}', signature })).statusCode, 422);
  assert.equal((await call('POST', '/releases', { manifest, signature })).statusCode, 201);
  assert.equal((await file('renderhub-agent.exe', Buffer.from('another program!!'))).json().code, 'file_mismatch');
  assert.equal((await file('renderhub-agent.exe')).statusCode, 204);
  assert.equal((await call('POST', `/releases/${PRODUCT_VERSION}/complete`)).json().code, 'incomplete_release');
  assert.equal((await file('renderhub-agentw.exe')).statusCode, 204);
  assert.equal((await call('POST', `/releases/${PRODUCT_VERSION}/complete`)).statusCode, 204);
  assert.equal((await call('POST', '/releases', { manifest, signature })).json().code, 'version_exists');
  assert.equal((await file('renderhub-agent.exe')).json().code, 'version_exists');
  assert.equal((await app.inject('/admin/releases')).statusCode, 401);
});

test('a worker drains, downloads and is up to date only once it runs the version', async () => {
  const operationId = `mock.${randomUUID()}`;
  const worker = await prisma.worker.create({
    data: { label: 'PC fictif', version: '0.0.1', ready: true, readyOperations: [`${operationId}@1.0.0`], lastSeenAt: new Date() },
  });
  const deploy = (version = PRODUCT_VERSION) => call('POST', '/deployments', { version, workerId: worker.id });
  assert.equal((await deploy('9.9.9')).json().code, 'version_not_server');
  const created = await deploy();
  assert.equal(created.statusCode, 201, created.body);
  assert.equal((await deploy()).json().code, 'update_in_progress');
  const deploymentId = created.json().id;
  const sync = (version, report) => syncUpdate(prisma, storage, worker.id, version, report);
  const status = async () => (await prisma.agentDeployment.findUnique({ where: { id: deploymentId } })).status;

  const offer = await sync('0.0.1');
  assert.deepEqual([offer.version, offer.manifest, offer.signature], [PRODUCT_VERSION, manifest, signature]);
  for (const { name, url } of offer.files) assert.equal(await (await fetch(url)).text(), programs[name].toString());
  await sync('0.0.1', { deploymentId, state: 'installing' });
  assert.equal(await status(), 'installing');
  assert.equal(await sync(PRODUCT_VERSION), null);
  assert.equal(await status(), 'succeeded');
  // Its check failed afterwards: the former version is back.
  await sync('0.0.1', { deploymentId, state: 'rolled_back', error: 'UPDATE_ROLLED_BACK' });
  assert.equal(await status(), 'rolled_back');
  const alert = async () => (await call('GET', '/dashboard')).json().workers.find((item) => item.id === worker.id).updateAlert;
  assert.deepEqual([(await alert()).status, (await alert()).errorCode], ['rolled_back', 'UPDATE_ROLLED_BACK']);
  const [listed] = (await call('GET', '/deployments')).json().items;
  assert.deepEqual([listed.worker, listed.errorCode], ['PC fictif', 'UPDATE_ROLLED_BACK']);
  // Asked again, the alert waits for the result; up to date, it goes away.
  assert.equal((await deploy()).statusCode, 201);
  assert.equal(await alert(), null);
  await prisma.worker.update({ where: { id: worker.id }, data: { version: PRODUCT_VERSION } });
  await sync(PRODUCT_VERSION);
  assert.equal(await alert(), null);
});

test('nothing starts on a worker being updated, until the update ends or is cancelled', async () => {
  await prisma.job.updateMany({ where: { state: { in: ['queued', 'assigned', 'running'] } }, data: { state: 'cancelled' } });
  const operationId = `mock.${randomUUID()}`;
  await prisma.operation.create({ data: { id: operationId, providerId: 'mock' } });
  await prisma.operationVersion.create({
    data: {
      operationId, version: '1.0.0', status: 'published',
      definition: { parameterSchema: { type: 'object', additionalProperties: false, properties: {} }, inputs: [] },
    },
  });
  const application = await prisma.application.create({ data: { name: randomUUID() } });
  await prisma.job.create({ data: { applicationId: application.id, operationId, operationVersion: '1.0.0', parameters: {} } });
  const worker = await prisma.worker.create({
    data: { label: 'PC en mise à jour', version: PRODUCT_VERSION, ready: true, readyOperations: [`${operationId}@1.0.0`], lastSeenAt: new Date() },
  });
  const deployment = await prisma.agentDeployment.create({ data: { workerId: worker.id, version: PRODUCT_VERSION } });
  assert.equal(await claimJob(prisma, worker.id), null);
  assert.equal((await call('DELETE', `/deployments/${deployment.id}`)).statusCode, 204);
  assert.equal((await call('DELETE', `/deployments/${deployment.id}`)).statusCode, 404);
  assert.ok(await claimJob(prisma, worker.id));
  assert.equal((await queueState(prisma)).headId, null);
});

test('what was asked for a former version of the server is dropped, not installed', async () => {
  await prisma.agentRelease.create({ data: { version: '0.0.5', manifest, signature, complete: true } });
  const worker = await prisma.worker.create({ data: { label: 'PC en retard', version: '0.0.1' } });
  const { id } = await prisma.agentDeployment.create({ data: { workerId: worker.id, version: '0.0.5' } });
  assert.equal(await syncUpdate(prisma, storage, worker.id, '0.0.1', undefined), null);
  const dropped = await prisma.agentDeployment.findUnique({ where: { id } });
  assert.deepEqual([dropped.status, dropped.errorCode], ['cancelled', 'VERSION_SUPERSEDED']);
});
