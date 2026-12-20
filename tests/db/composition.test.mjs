import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createApiKey } from '../../apps/server/src/api-keys.ts';
import { clientApi } from '../../apps/server/src/client-api.ts';
import { clientJobs } from '../../apps/server/src/client-jobs.ts';
import { claimJob } from '../../apps/server/src/queue.ts';
import { ensureBucket, objectReader } from '../../apps/server/src/storage.ts';
import { PRODUCT_VERSION } from '../../apps/server/src/version.ts';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const { S3Client, PutObjectCommand } = server('@aws-sdk/client-s3');
const Fastify = server('fastify');
const prisma = new PrismaClient();
const s3 = new S3Client({
  endpoint: process.env.S3_ENDPOINT, region: 'us-east-1', forcePathStyle: true, requestChecksumCalculation: 'WHEN_REQUIRED',
  credentials: { accessKeyId: process.env.S3_ACCESS_KEY, secretAccessKey: process.env.S3_SECRET_KEY },
});
const bucket = 'renderhub-test';
let app;
let operationId;

before(async () => {
  await ensureBucket(s3, bucket);
  app = Fastify();
  await app.register(clientApi, {
    prefix: '/api', prisma,
    routes: async (scope) => { await scope.register(clientJobs, { prisma, read: objectReader({ s3, bucket }) }); },
  });
  operationId = `remotion.${randomUUID()}`;
  await prisma.operation.create({ data: { id: operationId, providerId: 'remotion' } });
  const definition = {
    parameterSchema: { type: 'object', additionalProperties: false, properties: {} },
    inputs: [{ name: 'composition', mimeTypes: ['application/json'], required: true }],
    providerId: 'remotion', dependencies: [], timeoutSeconds: 600,
    outputs: [{ name: 'video', mimeTypes: ['video/mp4'], required: true }],
  };
  await prisma.operationVersion.create({ data: { operationId, version: '1.0.0', definition, status: 'published' } });
  await prisma.operation.update({ where: { id: operationId }, data: { defaultVersion: '1.0.0' } });
});
after(async () => {
  await app.close();
  s3.destroy();
  await prisma.$disconnect();
});

async function createClient() {
  const application = await prisma.application.create({ data: { name: randomUUID() } });
  const { key, prefix, secretHash } = createApiKey();
  await prisma.apiKey.create({ data: { applicationId: application.id, prefix, secretHash } });
  const headers = { authorization: `Bearer ${key}` };
  const asset = async (contentType, content = 'x') => {
    const objectKey = randomUUID();
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: objectKey, Body: content }));
    return (await prisma.asset.create({
      data: {
        applicationId: application.id, objectKey, name: 'fictional', contentType,
        sizeBytes: BigInt(Buffer.byteLength(content)), sha256: 'a'.repeat(64), state: 'ready',
      },
    })).id;
  };
  const post = (url, payload) => app.inject({
    method: 'POST', url: `/api${url}`, headers: { ...headers, 'content-type': 'application/json' }, payload: payload ?? {},
  });
  return {
    asset,
    post,
    composition: async (image, audio) => {
      const composition = JSON.parse(readFileSync(new URL('../../examples/composition.json', import.meta.url), 'utf8'));
      composition.scenes[0].layers[0].assetId = image;
      composition.audioTracks[0].assetId = audio;
      return asset('application/json', JSON.stringify(composition));
    },
    render: (id) => post('/jobs', { operationId, parameters: {}, inputs: { composition: id } }),
  };
}
const inputsOf = async (jobId) => (await prisma.jobInput.findMany({ where: { jobId }, orderBy: { name: 'asc' } }))
  .map(({ name, assetId }) => [name, assetId]);

test('the assets of a composition become inputs of the job, also on a retry', async () => {
  const client = await createClient();
  const image = await client.asset('image/png');
  const audio = await client.asset('audio/wav');
  const composition = await client.composition(image, audio);
  const answer = await client.render(composition);
  assert.equal(answer.statusCode, 202, answer.body);
  const expected = [[`asset:${image}`, image], [`asset:${audio}`, audio], ['composition', composition]]
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const { id } = answer.json();
  assert.deepEqual(await inputsOf(id), expected);

  await client.post(`/jobs/${id}/cancel`);
  const retried = await client.post(`/jobs/${id}/retry`);
  assert.equal(retried.statusCode, 202, retried.body);
  assert.deepEqual(await inputsOf(retried.json().id), expected);
});

test('a composition cannot reach foreign, missing or mistyped assets', async () => {
  const client = await createClient();
  const other = await createClient();
  const audio = await client.asset('audio/wav');
  for (const [image, message] of [
    [await other.asset('image/png'), 'asset is not available'],
    [randomUUID(), 'asset is not available'],
    ['logo', 'asset is not available'],
    [await client.asset('video/mp4'), 'must be of type image'],
  ]) {
    const answer = await client.render(await client.composition(image, audio));
    assert.equal(answer.statusCode, 422, answer.body);
    assert.deepEqual(answer.json().fieldErrors, [{ path: '/inputs/composition/scenes/0/layers/0/assetId', message }]);
  }
});

test('an invalid or oversized composition is refused with its place in the file', async () => {
  const client = await createClient();
  const broken = await client.render(await client.asset('application/json', '{"width":'));
  assert.deepEqual(broken.json().fieldErrors, [{ path: '/inputs/composition', message: 'is not valid JSON' }]);
  const huge = await client.render(await client.asset('application/json', ' '.repeat(2 * 1024 * 1024 + 1)));
  assert.equal(huge.statusCode, 422);
  assert.match(huge.json().fieldErrors[0].message, /must not exceed/);
});

test('the renderer is given the composition and its media, without any workflow', async () => {
  await prisma.job.updateMany({ where: { state: { in: ['queued', 'assigned'] } }, data: { state: 'cancelled' } });
  const client = await createClient();
  const composition = await client.composition(await client.asset('image/png'), await client.asset('audio/wav'));
  const { id } = (await client.render(composition)).json();
  const worker = await prisma.worker.create({
    data: {
      label: 'PC de montage fictif', version: PRODUCT_VERSION, ready: true, lastSeenAt: new Date(),
      readyOperations: [`${operationId}@1.0.0`],
    },
  });
  const claim = await claimJob(prisma, worker.id);
  assert.equal(claim.jobId, id);
  assert.deepEqual(claim.execution, { providerId: 'remotion', models: [], output: 'video', contentType: 'video/mp4' });
});

test('FFmpeg is given the operation and its output, the parameters carrying their defaults', async () => {
  await prisma.job.updateMany({ where: { state: { in: ['queued', 'assigned'] } }, data: { state: 'cancelled' } });
  const id = `ffmpeg.${randomUUID()}`;
  await prisma.operation.create({ data: { id, providerId: 'ffmpeg' } });
  const definition = {
    providerId: 'ffmpeg', dependencies: [], timeoutSeconds: 600,
    parameterSchema: {
      type: 'object', additionalProperties: false,
      properties: { encoder: { type: 'string', enum: ['auto', 'cpu'], default: 'auto' } },
    },
    inputs: [{ name: 'videos', mimeTypes: ['video/mp4'], required: true, multiple: true }],
    outputs: [{ name: 'video', mimeTypes: ['video/mp4'], required: true }],
  };
  await prisma.operationVersion.create({ data: { operationId: id, version: '1.0.0', definition, status: 'published' } });
  await prisma.operation.update({ where: { id }, data: { defaultVersion: '1.0.0' } });
  const client = await createClient();
  const videos = [await client.asset('video/mp4'), await client.asset('video/mp4')];
  const answer = await client.post('/jobs', { operationId: id, parameters: {}, inputs: { videos } });
  assert.equal(answer.statusCode, 202, answer.body);
  const worker = await prisma.worker.create({
    data: {
      label: 'PC de conversion fictif', version: PRODUCT_VERSION, ready: true, lastSeenAt: new Date(),
      readyOperations: [`${id}@1.0.0`],
    },
  });
  const claim = await claimJob(prisma, worker.id);
  assert.deepEqual(claim.execution, { providerId: 'ffmpeg', models: [], output: 'video', contentType: 'video/mp4' });
  assert.deepEqual(claim.job.parameters, { encoder: 'auto' });
  // The clips are joined in the order they were given.
  assert.deepEqual(claim.job.inputs.videos, videos);
});

test('the standard profile keeps to 1920 pixels, the others take a larger canvas', async () => {
  const id = `remotion.${randomUUID()}`;
  await prisma.operation.create({ data: { id, providerId: 'remotion' } });
  const definition = {
    providerId: 'remotion', dependencies: [], timeoutSeconds: 600,
    parameterSchema: {
      type: 'object', additionalProperties: false,
      properties: { profile: { type: 'string', enum: ['preview', 'standard', 'high'], default: 'standard' } },
    },
    inputs: [{ name: 'composition', mimeTypes: ['application/json'], required: true }],
    outputs: [{ name: 'video', mimeTypes: ['video/mp4'], required: true }],
  };
  await prisma.operationVersion.create({ data: { operationId: id, version: '1.0.0', definition, status: 'published' } });
  await prisma.operation.update({ where: { id }, data: { defaultVersion: '1.0.0' } });
  const client = await createClient();
  const large = JSON.parse(readFileSync(new URL('../../examples/composition.json', import.meta.url), 'utf8'));
  Object.assign(large, { width: 3840, height: 2160 });
  large.scenes[0].layers[0].assetId = await client.asset('image/png');
  large.audioTracks[0].assetId = await client.asset('audio/wav');
  const composition = await client.asset('application/json', JSON.stringify(large));
  const render = (parameters) => client.post('/jobs', { operationId: id, parameters, inputs: { composition } });

  const refused = await render({});
  assert.equal(refused.statusCode, 422, refused.body);
  assert.deepEqual(refused.json().fieldErrors.map((error) => error.path), ['/parameters/profile']);
  for (const profile of ['preview', 'high']) assert.equal((await render({ profile })).statusCode, 202, profile);
});
