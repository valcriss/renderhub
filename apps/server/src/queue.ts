import { createHash, randomBytes } from 'node:crypto';
import type { Job, Prisma, PrismaClient } from '@prisma/client';
import { COMPOSITION_PROVIDER, FFMPEG_PROVIDER, SPEECH_PROVIDERS, WHISPER_PROVIDER, type JobRequest, type OperationDefinition } from './operation-contract.js';
import { OPEN_UPDATES } from './agent-releases.js';
import { addOutboxEvent } from './outbox.js';
import { readAvailability, readResources } from './resources.js';
import { normalizeFrench, segment } from './speech-text.js';
import { PRODUCT_VERSION } from './version.js';
import { CLOUD_SPEECH, CLOUD_WORKER } from './elevenlabs-operation.js';

export const OFFLINE_AFTER_MS = 60_000;
export const LEASE_MS = 60_000;
// How long after its lease a silent worker may still come back to its attempt.
export const GRACE_MS = 30 * 60_000;

export type BlockReason =
  | 'queue_paused' | 'no_worker' | 'no_worker_online' | 'version_mismatch' | 'worker_updating'
  | 'worker_not_ready' | 'worker_paused' | 'worker_unavailable' | 'operation_not_supported' | 'workers_busy';

type Db = Prisma.TransactionClient;

const loadWorkers = (db: Db, workerId?: string) => db.worker.findMany({
  where: workerId ? { id: workerId } : {},
  include: {
    attempts: { where: { status: 'active' }, select: { id: true } },
    updates: { where: { status: { in: OPEN_UPDATES } }, select: { id: true } },
  },
});
type QueuedWorker = Awaited<ReturnType<typeof loadWorkers>>[number];

const isPaused = async (db: Db) => (await db.queueSettings.findUniqueOrThrow({ where: { id: 1 } })).paused;

// The oldest queued job. It alone may be reserved: nothing overtakes it.
const findHead = (db: Db) => db.job.findFirst({ where: { state: 'queued' }, orderBy: { sequence: 'asc' } });

/** Why none of these workers can take this job now, or null if one of them can. */
export function blockReason(job: Pick<Job, 'operationId' | 'operationVersion'>, workers: QueuedWorker[], now = Date.now()): BlockReason | null {
  const operation = `${job.operationId}@${job.operationVersion}`;
  const steps: [BlockReason, (worker: QueuedWorker) => boolean][] = [
    ['no_worker', () => true],
    ['no_worker_online', (worker) => worker.lastSeenAt !== null && now - worker.lastSeenAt.getTime() < OFFLINE_AFTER_MS],
    ['version_mismatch', (worker) => worker.version === PRODUCT_VERSION],
    // An update drains the worker: nothing new starts on it.
    ['worker_updating', (worker) => worker.updates.length === 0],
    ['worker_not_ready', (worker) => worker.ready],
    // Paused by the administrator, then by the worker itself (schedule, thresholds, local pause).
    ['worker_paused', (worker) => readResources(worker.desiredConfig)?.paused !== true],
    ['worker_unavailable', (worker) => readAvailability(worker.inventory)?.available !== false],
    ['operation_not_supported', (worker) => worker.readyOperations.includes(operation)],
    ['workers_busy', (worker) => worker.attempts.length === 0],
  ];
  let candidates = workers.filter((worker) => job.operationId === CLOUD_SPEECH
    ? worker.id === CLOUD_WORKER && worker.kind === 'server' : worker.id !== CLOUD_WORKER);
  for (const [reason, eligible] of steps) {
    candidates = candidates.filter(eligible);
    if (candidates.length === 0) return reason;
  }
  return null;
}

export async function queueState(db: Db) {
  const paused = await isPaused(db);
  const head = await findHead(db);
  const reason = paused ? 'queue_paused' as const : head ? blockReason(head, await loadWorkers(db)) : null;
  // Waiting for a busy worker is the ordinary course of a queue, not a block.
  return { paused, headId: head?.id ?? null, reason, blocked: reason !== null && reason !== 'workers_busy' };
}

// Reservations and pauses take turns, so that no reservation can commit after a
// pause has been acknowledged.
export const lockQueue = (tx: Db) => tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtext('renderhub.queue'))) AS "lock"`;

export function setQueuePaused(prisma: PrismaClient, paused: boolean, record: (tx: Db) => Promise<unknown>) {
  return prisma.$transaction(async (tx) => {
    await lockQueue(tx);
    const changed = await tx.queueSettings.updateMany({ where: { id: 1, paused: !paused }, data: { paused } });
    if (changed.count > 0) await record(tx);
  });
}

/** The stored request of a job, in the shape of the submission contract. */
export async function jobRequest(tx: Db, job: Job): Promise<JobRequest> {
  const version = await tx.operationVersion.findUniqueOrThrow({
    where: { operationId_version: { operationId: job.operationId, version: job.operationVersion } },
  });
  const declared = (version.definition as unknown as OperationDefinition).inputs;
  const links = await tx.jobInput.findMany({ where: { jobId: job.id }, orderBy: [{ name: 'asc' }, { position: 'asc' }] });
  const inputs: Record<string, string | string[]> = {};
  for (const { name, multiple } of declared) {
    const ids = links.filter((link) => link.name === name).map((link) => link.assetId);
    if (ids.length > 0) inputs[name] = multiple ? ids : ids[0]!;
  }
  return {
    operationId: job.operationId, version: job.operationVersion,
    parameters: job.parameters as Record<string, unknown>, inputs,
    ...(job.externalId !== null && { externalId: job.externalId }),
  };
}

/**
 * What an engine needs from the pinned version: a workflow for those driven by
 * one, nothing but the output for the renderer, whose composition is an input,
 * and for FFmpeg and Whisper, whose operation id says what to do.
 */
function execution({ providerId, workflow, mapping, dependencies, outputs }: OperationDefinition) {
  if (!workflow && ![COMPOSITION_PROVIDER, FFMPEG_PROVIDER, WHISPER_PROVIDER].includes(providerId)) return null;
  return {
    providerId, ...(workflow && { workflow, mapping: mapping ?? [] }),
    models: dependencies, output: outputs[0]!.name, contentType: outputs[0]!.mimeTypes[0]!,
  };
}

/** What the speech engine needs: the text ready to be read, and the voice. */
async function speech(tx: Db, job: Job, { providerId, dependencies, outputs }: OperationDefinition) {
  const { text, voiceProfileId, seed } = job.parameters as { text: string; voiceProfileId: string; seed?: number };
  const profile = await tx.voiceProfile.findFirstOrThrow({ where: { id: voiceProfileId, applicationId: job.applicationId } });
  return {
    providerId, models: dependencies, output: outputs[0]!.name, contentType: outputs[0]!.mimeTypes[0]!,
    voice: {
      segments: segment(normalizeFrench(text)), referenceText: profile.referenceText, language: profile.language, seed: seed ?? 0,
    },
  };
}

// A retry that has waited long enough goes back to the tail, with a new number.
export async function requeueDueJobs(tx: Db) {
  const due = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id"::text AS "id" FROM "jobs" WHERE "state" = 'retrying' AND "retry_at" <= ${new Date()}
    ORDER BY "retry_at", "sequence" FOR UPDATE`;
  for (const { id } of due) {
    const job = await tx.job.update({ where: { id }, data: { state: 'queued', retryAt: null, errorCode: null, errorMessage: null } });
    await addOutboxEvent(tx, { type: 'job.queued', jobId: id, applicationId: job.applicationId, payload: { retry: true } });
  }
}

/**
 * Reserves the head of the queue for a worker, or returns null. The caller must
 * have authenticated the worker. The lease token is returned only here.
 */
export function claimJob(prisma: PrismaClient, workerId: string) {
  return prisma.$transaction(async (tx) => {
    await lockQueue(tx);
    await requeueDueJobs(tx);
    if (await isPaused(tx)) return null;
    // Locks the head: a concurrent change of this job waits, or is seen.
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id"::text AS "id" FROM "jobs" WHERE "state" = 'queued' ORDER BY "sequence" LIMIT 1 FOR UPDATE`;
    if (!locked) return null;
    const job = await tx.job.findUniqueOrThrow({ where: { id: locked.id } });
    if (blockReason(job, await loadWorkers(tx, workerId)) !== null) return null;

    const leaseToken = randomBytes(32).toString('base64url');
    const leaseUntil = new Date(Date.now() + LEASE_MS);
    const ordinal = await tx.attempt.count({ where: { jobId: job.id } }) + 1;
    const attempt = await tx.attempt.create({
      data: { jobId: job.id, workerId, ordinal, leaseUntil, leaseHash: createHash('sha256').update(leaseToken).digest('hex') },
    });
    await tx.job.update({ where: { id: job.id }, data: { state: 'assigned' } });
    const version = await tx.operationVersion.findUniqueOrThrow({
      where: { operationId_version: { operationId: job.operationId, version: job.operationVersion } },
    });
    await addOutboxEvent(tx, {
      type: 'job.status_changed', jobId: job.id, applicationId: job.applicationId,
      payload: { status: 'assigned', attempt: ordinal },
    });
    const definition = version.definition as unknown as OperationDefinition;
    return {
      jobId: job.id, attemptId: attempt.id, leaseToken, leaseUntil: leaseUntil.toISOString(),
      job: await jobRequest(tx, job),
      // Enforced by the agent: the server only sees a lease being renewed.
      timeoutSeconds: definition.timeoutSeconds,
      execution: SPEECH_PROVIDERS.includes(definition.providerId)
        ? await speech(tx, job, definition)
        : execution(definition),
    };
  });
}
