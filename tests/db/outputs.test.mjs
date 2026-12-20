import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createApiKey } from '../../apps/server/src/api-keys.ts';
import { AttemptRejected, expireLeases, failAttempt } from '../../apps/server/src/attempts.ts';
import { clientApi } from '../../apps/server/src/client-api.ts';
import { clientAssets } from '../../apps/server/src/client-assets.ts';
import { clientJobs } from '../../apps/server/src/client-jobs.ts';
import { cancelJob, retryJob, submitJob, WrongJobState } from '../../apps/server/src/jobs.ts';
import { configureCloud, runCloud } from '../../apps/server/src/elevenlabs.ts';
import { CLOUD_WORKER, CLOUD_SPEECH, cloudDefinition } from '../../apps/server/src/elevenlabs-operation.ts';
import { checkDefinition } from '../../apps/server/src/operation-contract.ts';
import { encryptSecret } from '../../apps/server/src/secrets.ts';
import { cleanOutputs, completeAttempt, OutputRejected, prepareOutput, verifyOutput } from '../../apps/server/src/outputs.ts';
import { claimJob, GRACE_MS } from '../../apps/server/src/queue.ts';
import { ensureBucket } from '../../apps/server/src/storage.ts';
import { PRODUCT_VERSION } from '../../apps/server/src/version.ts';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const { S3Client, ListMultipartUploadsCommand, ListObjectsV2Command } = server('@aws-sdk/client-s3');
const Fastify = server('fastify');
const prisma = new PrismaClient();
const s3 = new S3Client({
  endpoint: process.env.S3_ENDPOINT, region: 'us-east-1', forcePathStyle: true, requestChecksumCalculation: 'WHEN_REQUIRED',
  credentials: { accessKeyId: process.env.S3_ACCESS_KEY, secretAccessKey: process.env.S3_SECRET_KEY },
});
const MIB = 1024 ** 2;
const storage = { s3, signer: s3, bucket: 'renderhub-outputs', partBytes: 5 * MIB, maxBytes: 20 * MIB };
let app;
let applicationId;
let headers;
let operationId;
let workerA;
let workerB;

before(async () => {
  await ensureBucket(s3, storage.bucket);
  app = Fastify();
  await app.register(clientApi, {
    prefix: '/api', prisma,
    routes: async (scope) => {
      await scope.register(clientJobs, { prisma });
      await scope.register(clientAssets, { prisma, storage, maxBytes: storage.maxBytes });
    },
  });
  applicationId = (await prisma.application.create({ data: { name: randomUUID() } })).id;
  const { key, prefix, secretHash } = createApiKey();
  await prisma.apiKey.create({ data: { applicationId, prefix, secretHash } });
  headers = { authorization: `Bearer ${key}` };
  operationId = `mock.${randomUUID()}`;
  await prisma.operation.create({ data: { id: operationId, providerId: 'mock' } });
  const definition = {
    parameterSchema: { type: 'object', additionalProperties: false, properties: {} }, inputs: [],
    outputs: [
      { name: 'image', mimeTypes: ['image/png'], required: true },
      { name: 'frames', mimeTypes: ['image/png'], required: false, multiple: true },
    ],
  };
  await prisma.operationVersion.create({ data: { operationId, version: '1.0.0', definition, status: 'published' } });
  const worker = () => prisma.worker.create({
    data: { label: 'fictional', version: PRODUCT_VERSION, ready: true, readyOperations: [`${operationId}@1.0.0`] },
  });
  [workerA, workerB] = [(await worker()).id, (await worker()).id];
});
beforeEach(async () => {
  await prisma.attempt.updateMany({ where: { status: 'active' }, data: { status: 'cancelled', endedAt: new Date() } });
  await prisma.job.updateMany({ where: { state: { notIn: ['completed', 'failed', 'cancelled'] } }, data: { state: 'cancelled' } });
  await prisma.worker.updateMany({ where: { id: { in: [workerA, workerB] } }, data: { lastSeenAt: new Date() } });
});
after(async () => {
  await app.close();
  s3.destroy();
  await prisma.$disconnect();
});

test('paid speech needs consent, respects FIFO and never repeats a charge', async (t) => {
  const key = randomBytes(32);
  const secret = randomBytes(32).toString('hex');
  const voice = randomUUID();
  const env = {
    ELEVENLABS_ENABLED: 'false', SECRETS_ENCRYPTION_KEY: key.toString('base64'),
    ELEVENLABS_APPLICATION_ID: applicationId, ELEVENLABS_VOICE_ID: voice,
    ELEVENLABS_ENCRYPTED_KEY: encryptSecret(key, secret, `elevenlabs:${applicationId}:${voice}`),
  };
  const previous = { ...process.env };
  t.after(async () => {
    process.env.ELEVENLABS_ENABLED = 'false';
    await configureCloud(prisma);
    for (const name of Object.keys(env)) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  });
  Object.assign(process.env, env);
  const text = 'Vous économisez 75 euros.';
  const request = { operationId: CLOUD_SPEECH, parameters: { text, acceptCost: true } };
  const submit = () => submitJob(prisma, applicationId, request);
  assert.deepEqual(checkDefinition(cloudDefinition), []);
  assert.equal(await configureCloud(prisma), false);
  await assert.rejects(submit, { code: 'operation_unavailable' });
  process.env.ELEVENLABS_ENABLED = 'true';
  process.env.ELEVENLABS_VOICE_ID = randomUUID();
  assert.equal(await configureCloud(prisma), false);
  process.env.ELEVENLABS_VOICE_ID = voice;
  assert.equal(await configureCloud(prisma), true);
  await assert.rejects(submitJob(prisma, randomUUID(), request), { code: 'operation_unavailable' });
  for (const parameters of [{ text }, { text, acceptCost: false }, { text: 'a'.repeat(2001), acceptCost: true }]) {
    await assert.rejects(submitJob(prisma, applicationId, { ...request, parameters }), { code: 'invalid_job' });
  }
  const local = await submitJob(prisma, applicationId, { operationId, version: '1.0.0', parameters: {} });
  const first = await submit();
  const second = await submit();
  assert.equal(await claimJob(prisma, CLOUD_WORKER), null);
  await cancelJob(prisma, applicationId, local.id);
  assert.equal(await claimJob(prisma, workerA), null);
  let calls = 0;
  const send = async (url, options) => {
    calls++;
    assert.equal(url, `https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`);
    assert.equal(options.headers['xi-api-key'], secret);
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), { text, model_id: 'eleven_multilingual_v2' });
    assert.equal(await claimJob(prisma, CLOUD_WORKER), null);
    return new globalThis.Response('ID3' + 'x'.repeat(512), { headers: { 'content-type': 'audio/mpeg' } });
  };
  const job = (id) => prisma.job.findUniqueOrThrow({ where: { id }, include: { outputs: { include: { asset: true } } } });
  await runCloud(prisma, storage, send);
  const done = await job(first.id);
  assert.equal(done.state, 'completed', done.errorCode);
  assert.equal(done.outputs[0].asset.applicationId, applicationId);
  assert.equal(done.outputs[0].asset.contentType, 'audio/mpeg');
  assert.equal(calls, 1);
  await runCloud(prisma, storage, async () => new globalThis.Response(secret, { status: 429 }));
  const failed = await job(second.id);
  assert.equal(failed.state, 'failed');
  assert.equal(failed.errorCode, 'EXTERNAL_RATE_LIMIT');
  assert.ok(!failed.errorMessage.includes(secret));
  await assert.rejects(retryJob(prisma, applicationId, second.id), { code: 'invalid_job' });
  const lost = await submit();
  const attempt = await claimJob(prisma, CLOUD_WORKER);
  await prisma.attempt.update({ where: { id: attempt.attemptId }, data: { leaseUntil: new Date(Date.now() - GRACE_MS - 1000) } });
  await expireLeases(prisma);
  assert.equal((await job(lost.id)).state, 'failed');
});

async function hold(workerId = workerA) {
  const job = await submitJob(prisma, applicationId, { operationId, version: '1.0.0', parameters: {} });
  return claim(job.id, workerId);
}
async function claim(jobId, workerId) {
  const claimed = await claimJob(prisma, workerId);
  assert.equal(claimed.jobId, jobId);
  return { jobId, proof: { workerId, attemptId: claimed.attemptId, leaseToken: claimed.leaseToken } };
}
const png = (size = 64) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(size - 8)]);
const describe = (content, outputName = 'image') => ({
  outputName, name: 'result.png', contentType: 'image/png', sizeBytes: content.length,
  sha256: createHash('sha256').update(content).digest('hex'),
});
const send = async (content, part) => {
  const answer = await fetch(part.url, { method: 'PUT', headers: part.headers, body: content.subarray(part.offset, part.offset + part.length) });
  assert.equal(answer.status, 200, `${await answer.text()} ${new URL(part.url).searchParams.get("X-Amz-SignedHeaders")} ${[...new URL(part.url).searchParams.keys()]}`);
};
async function upload(proof, content, outputName) {
  const prepared = await prepareOutput(prisma, storage, proof, describe(content, outputName));
  for (const part of prepared.parts) await send(content, part);
  await verifyOutput(prisma, storage, proof, prepared.uploadId);
  return prepared.uploadId;
}
const job = async (id) => (await app.inject({ url: `/api/jobs/${id}`, headers })).json();
const objects = async (prefix) => (await s3.send(new ListObjectsV2Command({ Bucket: storage.bucket, Prefix: prefix }))).KeyCount;

test('outputs are published together, once, and reusable by the application', async () => {
  const { jobId, proof } = await hold();
  const image = png();
  await assert.rejects(completeAttempt(prisma, proof), OutputRejected);
  const main = await upload(proof, image);
  const frames = [await upload(proof, png(), 'frames'), await upload(proof, png(), 'frames')];

  // Verified, but not visible before the commit.
  assert.equal((await app.inject({ url: `/api/assets/${main}`, headers })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: `/api/assets/uploads/${main}/complete`, headers })).statusCode, 404);
  assert.deepEqual((await job(jobId)).outputs, []);

  const answers = await Promise.all([completeAttempt(prisma, proof), completeAttempt(prisma, proof)]);
  assert.deepEqual(answers, [{ completed: true, cancelRequested: false }, { completed: true, cancelRequested: false }]);
  const done = await job(jobId);
  assert.deepEqual([done.status, done.progress], ['completed', 100]);
  assert.deepEqual(done.outputs.map((output) => output.name), ['frames', 'frames', 'image']);
  assert.deepEqual(done.outputs.map((output) => output.assetId).sort(), [main, ...frames].sort());
  assert.equal((await app.inject({ url: `/api/assets?originJobId=${jobId}`, headers })).json().items.length, 3);
  assert.equal(await prisma.outboxEvent.count({ where: { jobId, type: 'job.completed' } }), 1);
  await assert.rejects(prepareOutput(prisma, storage, proof, describe(image)), AttemptRejected);
});

test('an interrupted multipart transfer resumes without sending the parts again', async () => {
  const { jobId, proof } = await hold();
  const content = png(11 * MIB);
  const first = await prepareOutput(prisma, storage, proof, describe(content));
  assert.deepEqual([first.multipart, first.parts.length], [true, 3]);
  await send(content, first.parts[0]);
  await assert.rejects(verifyOutput(prisma, storage, proof, first.uploadId), /missing/);

  const resumed = await prepareOutput(prisma, storage, proof, describe(content));
  assert.equal(resumed.uploadId, first.uploadId);
  assert.deepEqual(resumed.parts.map((part) => part.partNumber), [2, 3]);
  for (const part of resumed.parts) await send(content, part);
  await verifyOutput(prisma, storage, proof, first.uploadId);
  await verifyOutput(prisma, storage, proof, first.uploadId);
  assert.equal((await prepareOutput(prisma, storage, proof, describe(content))).verified, true);
  await completeAttempt(prisma, proof);
  assert.equal((await job(jobId)).outputs[0].sizeBytes, 11 * MIB);
  assert.equal(await objects(`assets/${first.uploadId}/`), 1);
  assert.equal(await objects(`staging/${first.uploadId}`), 0);
});

test('wrong bytes and undeclared outputs are refused, and can be sent again', async () => {
  const { proof } = await hold();
  const content = png();
  const prepared = await prepareOutput(prisma, storage, proof, describe(content));
  await send(png(), prepared.parts[0]);
  await assert.rejects(verifyOutput(prisma, storage, proof, prepared.uploadId), /SHA-256/);
  await assert.rejects(completeAttempt(prisma, proof), OutputRejected);
  await upload(proof, content);
  for (const file of [
    describe(content, 'other'),
    { ...describe(content), contentType: 'video/mp4' },
    { ...describe(content), name: 'a\u0000' },
    { ...describe(content), sizeBytes: 21 * MIB },
  ]) await assert.rejects(prepareOutput(prisma, storage, proof, file), OutputRejected);
  await assert.rejects(prepareOutput(prisma, storage, { ...proof, leaseToken: 'forged' }, describe(content)), AttemptRejected);
  assert.equal((await completeAttempt(prisma, proof)).completed, true);
});

test('an expired attempt commits nothing and its files are removed', async () => {
  const late = await hold();
  const single = await upload(late.proof, png());
  const unfinished = png(11 * MIB);
  const multipart = await prepareOutput(prisma, storage, late.proof, describe(unfinished, 'frames'));
  await send(unfinished, multipart.parts[0]);

  await prisma.attempt.update({ where: { id: late.proof.attemptId }, data: { leaseUntil: new Date(Date.now() - GRACE_MS - 1000) } });
  await assert.rejects(completeAttempt(prisma, late.proof), AttemptRejected);
  await expireLeases(prisma);
  await prisma.job.update({ where: { id: late.jobId }, data: { retryAt: new Date(0) } });
  const winner = await claim(late.jobId, workerB);
  const result = await upload(winner.proof, png());
  await assert.rejects(completeAttempt(prisma, late.proof), AttemptRejected);
  await completeAttempt(prisma, winner.proof);

  await cleanOutputs(prisma, storage);
  assert.equal((await prisma.asset.findUniqueOrThrow({ where: { id: single } })).state, 'deleted');
  assert.equal(await objects(`assets/${single}`), 0);
  assert.equal(await objects(`staging/${multipart.uploadId}`), 0);
  const pending = await s3.send(new ListMultipartUploadsCommand({ Bucket: storage.bucket }));
  assert.ok(!(pending.Uploads ?? []).some((entry) => entry.Key === `staging/${multipart.uploadId}`));
  assert.deepEqual((await job(late.jobId)).outputs.map((output) => output.assetId), [result]);
  assert.equal(await objects(`assets/${result}/`), 1);
});

test('a requested cancellation refuses the result', async () => {
  const { jobId, proof } = await hold();
  const id = await upload(proof, png());
  await cancelJob(prisma, applicationId, jobId);
  assert.deepEqual(await completeAttempt(prisma, proof), { completed: false, cancelRequested: true });
  await failAttempt(prisma, proof.workerId, proof.attemptId, proof.leaseToken, { code: 'CANCELLED', retryable: false });
  await cleanOutputs(prisma, storage);
  assert.equal((await job(jobId)).status, 'cancelled');
  assert.equal(await objects(`assets/${id}`), 0);
});

test('a cancellation and a completion at the same instant leave one outcome', async () => {
  for (let round = 0; round < 6; round += 1) {
    const { jobId, proof } = await hold();
    await upload(proof, png());
    const [cancel, commit] = await Promise.allSettled([cancelJob(prisma, applicationId, jobId), completeAttempt(prisma, proof)]);
    assert.equal(commit.status, 'fulfilled', String(commit.reason));
    if (commit.value.completed) {
      // The result won: the job is over and the cancellation came too late, or had not yet been asked for.
      assert.equal((await job(jobId)).status, 'completed');
      assert.equal((await job(jobId)).outputs.length, 1);
      assert.equal(cancel.status, 'rejected');
      assert.ok(cancel.reason instanceof WrongJobState, String(cancel.reason));
    } else {
      assert.equal(cancel.status, 'fulfilled', String(cancel.reason));
      await failAttempt(prisma, proof.workerId, proof.attemptId, proof.leaseToken, { code: 'CANCELLED', retryable: false });
      assert.deepEqual([(await job(jobId)).status, (await job(jobId)).outputs], ['cancelled', []]);
    }
  }
});

test('a replaced single output keeps only the last file', async () => {
  const { jobId, proof } = await hold();
  const replaced = await upload(proof, png());
  const kept = await upload(proof, png());
  await completeAttempt(prisma, proof);
  await cleanOutputs(prisma, storage);
  assert.deepEqual((await job(jobId)).outputs.map((output) => output.assetId), [kept]);
  assert.equal(await objects(`assets/${replaced}`), 0);
});
