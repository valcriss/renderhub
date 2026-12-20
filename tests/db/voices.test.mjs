import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { adminAuth } from '../../apps/server/src/admin-auth.ts';
import { deleteAsset, AssetInUse } from '../../apps/server/src/assets.ts';
import { workerDeployment } from '../../apps/server/src/catalog.ts';
import { retryJob, submitJob } from '../../apps/server/src/jobs.ts';
import { hashPassword } from '../../apps/server/src/password.ts';
import { claimJob } from '../../apps/server/src/queue.ts';
import { PRODUCT_VERSION } from '../../apps/server/src/version.ts';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const Fastify = server('fastify');
const prisma = new PrismaClient();
const password = 'fictional passphrase for tests';
const operationId = 'qwen3tts.text-to-speech';
const definition = {
  id: operationId, providerId: 'qwen3tts', version: '1.0.0', displayName: 'Texte vers parole', status: 'published',
  parameterSchema: {
    type: 'object', additionalProperties: false, required: ['text', 'voiceProfileId'],
    properties: {
      text: { type: 'string', minLength: 1, maxLength: 5000 }, voiceProfileId: { type: 'string', maxLength: 36 },
      seed: { type: 'integer', minimum: 0, maximum: 1000 },
    },
  },
  inputs: [], outputs: [{ name: 'audio', mimeTypes: ['audio/wav'], required: true }],
  dependencies: [], requirements: { gpuRequired: true }, timeoutSeconds: 1800,
};
let app;
let admin;

before(async () => {
  const data = { email: 'admin@example.invalid', passwordHash: await hashPassword(password) };
  await prisma.adminAccount.upsert({ where: { id: 1 }, create: data, update: data });
  for (const providerId of ['qwen3tts', 'chatterbox']) {
    const operationId = providerId + '.text-to-speech';
    await prisma.operation.upsert({ where: { id: operationId }, create: { id: operationId, providerId }, update: {} });
    await prisma.operationVersion.upsert({
      where: { operationId_version: { operationId, version: '1.0.0' } },
      create: { operationId, version: '1.0.0', status: 'published', definition: { ...definition, id: operationId, providerId } }, update: {},
    });
    await prisma.operation.update({ where: { id: operationId }, data: { defaultVersion: '1.0.0', enabled: true } });
  }
  app = Fastify();
  const throttle = { hit: async () => 1, reset: async () => {} };
  await app.register(adminAuth, { prefix: '/admin', prisma, secureCookie: true, throttle });
  const opened = await app.inject({ method: 'POST', url: '/admin/auth/login', payload: { email: data.email, password } });
  admin = { cookie: opened.headers['set-cookie'].split(';')[0], 'x-csrf-token': opened.json().csrfToken };
});
after(async () => {
  await app.close();
  await prisma.$disconnect();
});

const call = (method, url, payload) =>
  app.inject({ method, url: `/admin${url}`, headers: admin, ...(payload !== undefined && { payload }) });
const application = () => prisma.application.create({ data: { name: `voices ${randomUUID()}` } });
const recording = (applicationId, contentType = 'audio/wav') => prisma.asset.create({
  data: {
    applicationId, objectKey: `assets/${randomUUID()}`, name: 'voix fictive.wav', contentType,
    sizeBytes: 1000n, sha256: 'a'.repeat(64), state: 'ready',
  },
});
const profileOf = (applicationId, referenceAssetId, extra = {}) => ({
  applicationId, name: 'Narratrice fictive', language: 'fr', referenceAssetId,
  referenceText: 'Phrase fictive enregistrée.', consentBy: 'Personne fictive', consent: true, ...extra,
});
test('a voice needs consent, a recording of its application and a name of its own', async () => {
  const [mine, other] = [await application(), await application()];
  const asset = await recording(mine.id);
  const create = (body) => call('POST', '/voice-profiles', body);
  assert.equal((await create(profileOf(mine.id, asset.id, { consent: false }))).statusCode, 400);
  assert.equal((await create(profileOf(other.id, asset.id))).json().code, 'reference_unavailable');
  assert.equal((await create(profileOf(mine.id, (await recording(mine.id, 'image/png')).id))).json().code, 'reference_unavailable');
  assert.equal((await create(profileOf(mine.id, asset.id))).statusCode, 201);
  assert.equal((await create(profileOf(mine.id, asset.id))).json().code, 'name_taken');
  await assert.rejects(() => deleteAsset(prisma, mine.id, asset.id), AssetInUse);
  assert.equal((await app.inject('/admin/voice-profiles')).statusCode, 401);
});

for (const providerId of ['qwen3tts', 'chatterbox']) test(`${providerId} uses only an active voice of its application`, async () => {
  const operationId = providerId + '.text-to-speech';
  const speak = (applicationId, voiceProfileId, text = 'Vous avez -75 € au 01/03/2026.') =>
    submitJob(prisma, applicationId, { operationId, parameters: { text, voiceProfileId } });
  const [mine, other] = [await application(), await application()];
  const asset = await recording(mine.id);
  const { id } = (await call('POST', '/voice-profiles', profileOf(mine.id, asset.id))).json();
  await assert.rejects(() => speak(other.id, id), { code: 'invalid_job' });
  await assert.rejects(() => speak(mine.id, randomUUID()), { code: 'invalid_job' });
  await assert.rejects(() => speak(mine.id, 'not-an-id'), { code: 'invalid_job' });

  const job = await speak(mine.id, id);
  const links = await prisma.jobInput.findMany({ where: { jobId: job.id } });
  assert.deepEqual(links.map((link) => [link.name, link.assetId]), [['voice.reference', asset.id]]);

  // Only the job under test may be at the head of the queue.
  await prisma.job.updateMany({ where: { state: 'queued', id: { not: job.id } }, data: { state: 'cancelled' } });
  const worker = await prisma.worker.create({
    data: { label: 'PC fictif', version: PRODUCT_VERSION, ready: true, readyOperations: [`${operationId}@1.0.0`], lastSeenAt: new Date() },
  });
  await prisma.queueSettings.update({ where: { id: 1 }, data: { paused: false } });
  const claimed = await claimJob(prisma, worker.id);
  assert.equal(claimed.jobId, job.id);
  assert.deepEqual(claimed.execution.voice, {
    segments: ['Vous avez moins 75 euros au 1er mars 2026.'], referenceText: 'Phrase fictive enregistrée.', language: 'fr', seed: 0,
  });
  assert.equal(claimed.execution.providerId, providerId);
  // The text of the client is kept as it was sent.
  assert.equal(claimed.job.parameters.text, 'Vous avez -75 € au 01/03/2026.');

  const waiting = await speak(mine.id, id, 'Bonjour.');
  assert.equal((await call('POST', `/voice-profiles/${id}/disable`)).statusCode, 204);
  const state = async (jobId) => prisma.job.findUnique({ where: { id: jobId }, select: { state: true, cancelRequested: true } });
  assert.deepEqual(await state(waiting.id), { state: 'cancelled', cancelRequested: true });
  assert.deepEqual(await state(job.id), { state: 'assigned', cancelRequested: true });
  await assert.rejects(() => speak(mine.id, id), { code: 'invalid_job' });
  await assert.rejects(() => retryJob(prisma, mine.id, waiting.id), { code: 'invalid_job' });
  assert.equal((await call('POST', `/voice-profiles/${id}/sample`)).statusCode, 422);
});

test('a worker given the speech provider is offered its operation', async () => {
  const manifest = { providerId: 'qwen3tts', version: '0.1.1', platform: 'windows-x64', files: [] };
  await prisma.catalogManifest.upsert({
    where: { kind_id_version: { kind: 'provider', id: 'qwen3tts', version: '0.1.1' } },
    create: { kind: 'provider', id: 'qwen3tts', version: '0.1.1', status: 'approved', definition: manifest }, update: {},
  });
  const worker = await prisma.worker.create({
    data: { label: 'PC vocal fictif', desiredConfig: { providers: [{ providerId: 'qwen3tts', version: '0.1.1' }], models: [] } },
  });
  const { operations } = await workerDeployment(prisma, worker);
  assert.deepEqual(operations, [{ operation: `${operationId}@1.0.0`, providerId: 'qwen3tts', models: [] }]);
});

test('a sample is a job of the application of the voice', async () => {
  const mine = await application();
  const { id } = (await call('POST', '/voice-profiles', profileOf(mine.id, (await recording(mine.id)).id))).json();
  const submitted = await call('POST', `/voice-profiles/${id}/sample`);
  assert.equal(submitted.statusCode, 202, submitted.body);
  const listed = (await call('GET', '/voice-profiles')).json().items.find((profile) => profile.id === id);
  assert.deepEqual(listed.sample, { jobId: submitted.json().id, state: 'queued', assetId: null });
  const engineOf = async (response) => (await prisma.job.findUniqueOrThrow({ where: { id: response.json().id } })).operationId;
  assert.equal(await engineOf(submitted), 'qwen3tts.text-to-speech');
  const where = { id: 'qwen3tts.text-to-speech' };
  await prisma.operation.update({ where, data: { enabled: false } });
  try {
    const fallback = await call('POST', `/voice-profiles/${id}/sample`);
    assert.equal(fallback.statusCode, 202, fallback.body);
    assert.equal(await engineOf(fallback), 'chatterbox.text-to-speech');
  } finally {
    await prisma.operation.update({ where, data: { enabled: true } });
  }
});
