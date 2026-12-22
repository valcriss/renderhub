import { createHash } from 'node:crypto';
import type { Job, Prisma, PrismaClient } from '@prisma/client';
import { resolveJobRequest, RequestRejected, type ReadObject } from './operations.js';
import { JOB_ERRORS, type JobErrorCode } from './job-errors.js';
import { addOutboxEvent } from './outbox.js';
import { findOwnedJob } from './ownership.js';
import { jobRequest, queueState } from './queue.js';
import { CLOUD_SPEECH } from './elevenlabs-operation.js';

const MAX_DEPTH = 32;

/**
 * JSON with sorted keys, so that two writings of one request have one hash. It
 * also refuses what PostgreSQL cannot store or what would exhaust the stack.
 */
export function canonicalJson(value: unknown, depth = 0): string {
  const refuse = (message: string) => new RequestRejected('invalid_job', 'The request cannot be stored', [{ path: '', message }]);
  if (depth > MAX_DEPTH) throw refuse(`must not nest more than ${MAX_DEPTH} levels`);
  const text = (given: string) => {
    if (given.includes('\0') || /\p{Surrogate}/u.test(given)) throw refuse('must only contain valid Unicode text');
    return JSON.stringify(given);
  };
  if (typeof value === 'string') return text(value);
  if (typeof value !== 'object' || value === null) return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item, depth + 1)).join(',')}]`;
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([key, item]) => `${text(key)}:${canonicalJson(item, depth + 1)}`).join(',')}}`;
}

export class IdempotencyConflict extends Error {}

type Db = Prisma.TransactionClient;

/** What to write with an action, in its transaction: the audit of an administrator. */
type Record = (tx: Db) => Promise<unknown>;

/** With a key, the same payload gives the job it first created. */
async function once(
  prisma: PrismaClient, applicationId: string, payload: unknown, idempotencyKey: string | undefined,
  create: (tx: Db, idempotency: { idempotencyKey?: string; payloadHash?: string }) => Promise<Job>,
) {
  const payloadHash = createHash('sha256').update(canonicalJson(payload)).digest('hex');
  const replay = async () => {
    if (!idempotencyKey) return null;
    const job = await prisma.job.findUnique({ where: { applicationId_idempotencyKey: { applicationId, idempotencyKey } } });
    if (job && job.payloadHash !== payloadHash) throw new IdempotencyConflict();
    return job;
  };
  const previous = await replay();
  if (previous) return previous;
  try {
    return await prisma.$transaction((tx) => create(tx, idempotencyKey ? { idempotencyKey, payloadHash } : {}));
  } catch (error) {
    // A concurrent submission with the same key may have committed first.
    const winner = await replay();
    if (winner) return winner;
    throw error;
  }
}

/** Validates a request and writes the job, its inputs and its event, which commit together. */
async function admit(
  tx: Db, applicationId: string, body: unknown, extra: { idempotencyKey?: string; payloadHash?: string; retryOfJobId?: string }, read?: ReadObject,
  options?: { drafts: boolean },
) {
  const request = await resolveJobRequest(tx, applicationId, body, read, options);
  const job = await tx.job.create({
    data: {
      applicationId,
      operationId: request.operationId,
      operationVersion: request.version,
      parameters: request.parameters as Prisma.InputJsonObject,
      externalId: (body as { externalId?: string }).externalId ?? null,
      ...extra,
    },
  });
  if (request.inputs.length > 0) {
    await tx.jobInput.createMany({ data: request.inputs.map((input) => ({ ...input, jobId: job.id, applicationId })) });
  }
  await addOutboxEvent(tx, {
    type: 'job.queued', jobId: job.id, applicationId,
    payload: { operationId: job.operationId, version: job.operationVersion },
  });
  return job;
}

/** A replay still answers if the catalogue has changed since the first submission. */
export const submitJob = (
  prisma: PrismaClient, applicationId: string, body: unknown, idempotencyKey?: string, read?: ReadObject, options?: { drafts: boolean },
) => once(prisma, applicationId, body, idempotencyKey,
  (tx, idempotency) => admit(tx, applicationId, body, idempotency, read, options));

export class WrongJobState extends Error {}
const TERMINAL: Job['state'][] = ['completed', 'failed', 'cancelled'];

/** A new job with the request of a finished one, checked again. Null if it is not this application's. */
export async function retryJob(
  prisma: PrismaClient, applicationId: string, id: string, idempotencyKey?: string, read?: ReadObject, record?: Record,
) {
  const source = await findOwnedJob(prisma, applicationId, id);
  if (!source) return null;
  if (source.operationId === CLOUD_SPEECH) throw new RequestRejected('invalid_job', 'Submit a new request to confirm charges again');
  return once(prisma, applicationId, { retryOf: source.id }, idempotencyKey, async (tx, idempotency) => {
    const current = await tx.job.findUniqueOrThrow({ where: { id: source.id } });
    if (!TERMINAL.includes(current.state)) throw new WrongJobState();
    await record?.(tx);
    return admit(tx, applicationId, await jobRequest(tx, current), { ...idempotency, retryOfJobId: current.id }, read);
  });
}

/**
 * Cancels at once a job that no worker holds. Otherwise the request is recorded
 * and the job stays until its worker stops. Null if it is not this application's.
 */
export async function cancelJob(prisma: PrismaClient, applicationId: string, id: string, record?: Record) {
  if (!await findOwnedJob(prisma, applicationId, id)) return null;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "jobs" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const job = await tx.job.findUniqueOrThrow({ where: { id } });
    if (job.state === 'cancelled') return job;
    if (TERMINAL.includes(job.state)) throw new WrongJobState();
    const waiting = job.state === 'queued' || job.state === 'retrying';
    if (!waiting && job.cancelRequested) return job;
    await record?.(tx);
    return requestCancel(tx, job);
  });
}

/** Cancels a locked job that is not finished, or asks its worker to stop. */
export async function requestCancel(tx: Db, job: Job) {
  const { id, applicationId } = job;
  const waiting = job.state === 'queued' || job.state === 'retrying';
  const updated = await tx.job.update({
    where: { id },
    data: {
      cancelRequested: true,
      ...(waiting && { state: 'cancelled', completedAt: new Date(), retryAt: null, errorCode: null, errorMessage: null }),
    },
  });
  await addOutboxEvent(tx, {
    type: waiting ? 'job.cancelled' : 'job.status_changed', jobId: id, applicationId,
    payload: waiting ? {} : { cancelRequested: true },
  });
  return updated;
}

/** Public status of jobs, as described by contracts/job-status.schema.json. */
export async function describeJobs(prisma: PrismaClient, jobs: Job[]) {
  const ids = jobs.map((job) => job.id);
  // Position in the global queue: a count, which reveals nothing about other jobs.
  const positions = await prisma.$queryRaw<{ id: string; position: bigint }[]>`
    SELECT "id"::text AS "id", "position" FROM (
      SELECT "id", row_number() OVER (ORDER BY "sequence") AS "position" FROM "jobs" WHERE "state" = 'queued'
    ) AS "queue" WHERE "id"::text = ANY(${ids})`;
  const queue = await queueState(prisma);
  // Only the head has a reason of its own: the others wait behind it.
  const blockedReason = (job: Job) => {
    if (job.state !== 'queued') return null;
    if (queue.paused || job.id === queue.headId) return queue.reason;
    return queue.blocked ? 'queue_head_blocked' : null;
  };
  const attempts = await prisma.attempt.groupBy({ by: ['jobId'], where: { jobId: { in: ids } }, _count: true });
  const outputs = await prisma.jobOutput.findMany({
    where: { jobId: { in: ids }, asset: { state: 'ready' } }, include: { asset: true }, orderBy: [{ name: 'asc' }, { position: 'asc' }],
  });
  return jobs.map((job) => {
    const position = positions.find((entry) => entry.id === job.id)?.position;
    return {
      id: job.id,
      operationId: job.operationId,
      version: job.operationVersion,
      externalId: job.externalId,
      status: job.state,
      progress: job.progress,
      queuePosition: position === undefined ? null : Number(position),
      blockedReason: blockedReason(job),
      attempt: attempts.find((entry) => entry.jobId === job.id)?._count ?? 0,
      createdAt: job.createdAt.toISOString(),
      updatedAt: job.updatedAt.toISOString(),
      retryAt: job.retryAt?.toISOString() ?? null,
      cancelRequested: job.cancelRequested,
      retryOf: job.retryOfJobId,
      error: job.errorCode ? {
        code: job.errorCode, message: job.errorMessage ?? '',
        retryable: job.operationId !== CLOUD_SPEECH && (JOB_ERRORS[job.errorCode as JobErrorCode]?.retryable ?? false),
      } : null,
      outputs: outputs.filter((output) => output.jobId === job.id).map((output) => ({
        name: output.name, assetId: output.assetId,
        contentType: output.asset.contentType, sizeBytes: Number(output.asset.sizeBytes),
      })),
    };
  });
}
