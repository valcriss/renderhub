import { cloudConfig } from './elevenlabs-config.js';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { PrismaClient } from '@prisma/client';
import { failAttempt, reportAttempt } from './attempts.js';
import { CLOUD_SPEECH, CLOUD_VERSION, CLOUD_WORKER, cloudDefinition } from './elevenlabs-operation.js';
import { serverOutput, type OutputStorage } from './outputs.js';
import { claimJob } from './queue.js';
import { PRODUCT_VERSION } from './version.js';

const operationId = CLOUD_SPEECH;
const workerId = CLOUD_WORKER;
const version = CLOUD_VERSION;
const ready = { ready: true, readyOperations: [`${operationId}@${version}`], version: PRODUCT_VERSION, lastSeenAt: new Date() };

export async function configureCloud(prisma: PrismaClient) {
  const config = cloudConfig();
  return prisma.$transaction(async (tx) => {
    const app = config && await tx.application.findUnique({ where: { id: config.applicationId } });
    if (!app?.enabled) {
      await tx.worker.updateMany({ where: { id: workerId, kind: 'server' }, data: { ready: false, readyOperations: [] } });
      await tx.operation.updateMany({ where: { id: operationId, providerId: 'elevenlabs' }, data: { enabled: false } });
      return false;
    }
    const operation = await tx.operation.upsert({
      where: { id: operationId }, create: { id: operationId, providerId: 'elevenlabs' }, update: {},
    });
    const existing = await tx.operationVersion.upsert({
      where: { operationId_version: { operationId, version } }, update: {},
      create: { operationId, version, status: 'published', definition: cloudDefinition },
    });
    if (operation.providerId !== 'elevenlabs' || existing.status !== 'published' || !isDeepStrictEqual(existing.definition, cloudDefinition)) {
      throw new Error('Reserved ElevenLabs operation conflicts with the catalog');
    }
    await tx.operation.update({ where: { id: operationId }, data: { enabled: true, defaultVersion: version } });
    const worker = await tx.worker.upsert({
      where: { id: workerId }, update: ready, create: { id: workerId, label: 'ElevenLabs', kind: 'server', ...ready },
    });
    if (worker.kind !== 'server') throw new Error('Reserved ElevenLabs worker conflict');
    return true;
  });
}

async function audio(response: Response, limit: number) {
  if (!response.body || response.headers.get('content-type')?.split(';')[0] !== 'audio/mpeg') throw new Error('Invalid audio');
  const chunks: Buffer[] = [];
  let bytes = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks, bytes);
    bytes += value.byteLength;
    if (bytes > limit) {
      await reader.cancel();
      throw new Error('Audio too large');
    }
    chunks.push(Buffer.from(value));
  }
}

export async function runCloud(prisma: PrismaClient, storage: OutputStorage, send = fetch) {
  const config = cloudConfig();
  if (!config) return;
  await prisma.worker.update({ where: { id: workerId }, data: { lastSeenAt: new Date() } });
  const held = await claimJob(prisma, workerId);
  if (!held) return;
  const { attemptId, leaseToken, jobId } = held;
  const proof = { workerId, attemptId, leaseToken };
  const phase = (phase: 'running' | 'uploading') => reportAttempt(prisma, workerId, attemptId, leaseToken, { phase });
  let code = 'PROVIDER_UNAVAILABLE';
  try {
    const { text, acceptCost } = held.job.parameters;
    const allowed = await prisma.job.findFirst({
      where: {
        id: jobId, applicationId: config.applicationId, application: { enabled: true }, operationId, operationVersion: version,
        operation: { status: 'published', operation: { enabled: true } },
      },
    });
    if (!allowed || acceptCost !== true || typeof text !== 'string' || !text.trim() || [...text].length > 2000) {
      code = 'VALIDATION_ERROR';
      throw new Error();
    }
    if ((await phase('running')).cancelRequested) throw new Error();
    const response = await send(`https://api.elevenlabs.io/v1/text-to-speech/${config.voice}?output_format=mp3_44100_128`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(cloudDefinition.timeoutSeconds * 1000),
      headers: { 'xi-api-key': config.secret, 'content-type': 'application/json', accept: 'audio/mpeg' },
      body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' }),
    });
    if (!response.ok) {
      if ([401, 403].includes(response.status)) code = 'EXTERNAL_AUTH';
      if (response.status === 429) code = 'EXTERNAL_RATE_LIMIT';
      await response.body?.cancel();
      throw new Error();
    }
    code = 'TRANSFER_ERROR';
    const body = await audio(response, Math.min(storage.maxBytes ?? Infinity, 16 * 1024 ** 2));
    if ((await phase('uploading')).cancelRequested) throw new Error();
    const result = await serverOutput(prisma, storage, proof, {
      outputName: 'audio', name: 'audio.mp3', contentType: 'audio/mpeg', sizeBytes: body.length,
      sha256: createHash('sha256').update(body).digest('hex'),
    }, body);
    if (result.completed) return;
  } catch {
    // Neither the provider response nor request details can enter the job or logs.
  }
  await failAttempt(prisma, workerId, attemptId, leaseToken, { code, retryable: false });
}

export async function startCloud(prisma: PrismaClient, storage: OutputStorage, onError: () => void) {
  if (!await configureCloud(prisma)) return async () => {};
  let active: Promise<void> | undefined;
  const timer = setInterval(() => {
    active ??= runCloud(prisma, storage).catch(onError).finally(() => { active = undefined; });
  }, 3000);
  return async () => {
    clearInterval(timer);
    await active;
  };
}
