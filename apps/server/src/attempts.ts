// What a worker reports about its attempt. The caller must have authenticated it.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { AttemptStatus, Job, Prisma, PrismaClient } from '@prisma/client';
import { JOB_ERRORS, MAX_ATTEMPTS, retryDelayMs, type JobErrorCode } from './job-errors.js';
import { addOutboxEvent, type NewOutboxEvent } from './outbox.js';
import { GRACE_MS, LEASE_MS } from './queue.js';
import { CLOUD_SPEECH } from './elevenlabs-operation.js';

/** Unknown, foreign, ended, expired or badly proven attempt: the worker must drop it. */
export class AttemptRejected extends Error {}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Db = Prisma.TransactionClient;

// The job first, as for a cancellation: both are then read in their latest state.
async function lockJobOfAttempt(tx: Db, jobId: string, attemptId: string) {
  await tx.$queryRaw`SELECT 1 FROM "jobs" WHERE "id" = ${jobId}::uuid FOR UPDATE`;
  return tx.attempt.findUniqueOrThrow({ where: { id: attemptId }, include: { job: true } });
}

// Fencing: every mutation by a worker passes here.
export async function lockAttempt(tx: Db, workerId: string, attemptId: string, leaseToken: string, allowSucceeded = false) {
  const found = uuid.test(attemptId) ? await tx.attempt.findUnique({ where: { id: attemptId } }) : null;
  const proof = createHash('sha256').update(leaseToken).digest('hex');
  if (!found || found.workerId !== workerId || !timingSafeEqual(Buffer.from(proof), Buffer.from(found.leaseHash))) {
    throw new AttemptRejected();
  }
  const attempt = await lockJobOfAttempt(tx, found.jobId, attemptId);
  // Lets a worker whose final answer was lost ask again.
  if (allowSucceeded && attempt.status === 'succeeded') return attempt;
  // Refused as soon as the grace is over, whether or not the sweep has run.
  if (attempt.status !== 'active' || attempt.leaseUntil.getTime() + GRACE_MS < Date.now()) throw new AttemptRejected();
  return attempt;
}

const event = (tx: Db, job: Job, type: NewOutboxEvent['type'], payload: Prisma.InputJsonObject) =>
  addOutboxEvent(tx, { type, jobId: job.id, applicationId: job.applicationId, payload });

/** Renews the lease and records the phase. A worker back within the grace resumes here. */
export function reportAttempt(
  prisma: PrismaClient, workerId: string, attemptId: string, leaseToken: string,
  report: { phase: 'assigned' | 'running' | 'uploading'; progress?: number | null },
) {
  return prisma.$transaction(async (tx) => {
    const { job } = await lockAttempt(tx, workerId, attemptId, leaseToken);
    const leaseUntil = new Date(Date.now() + LEASE_MS);
    await tx.attempt.update({ where: { id: attemptId }, data: { leaseUntil } });
    const lease = { leaseUntil: leaseUntil.toISOString() };
    // A job being cancelled no longer advances: the worker is told to stop.
    if (job.cancelRequested) return { ...lease, cancelRequested: true };
    if (report.phase === 'assigned' && job.state !== 'assigned' && job.state !== 'recovering') throw new AttemptRejected();
    if (job.state === 'uploading' && report.phase === 'running') throw new AttemptRejected();
    // Never goes back within an attempt, and 100 only comes with the outputs.
    const progress = report.progress == null ? job.progress : Math.min(99, Math.max(job.progress ?? 0, report.progress));
    if (job.state === 'assigned' && report.phase === 'uploading') {
      await tx.job.update({ where: { id: job.id }, data: { state: 'running' } });
    }
    await tx.job.update({ where: { id: job.id }, data: { state: report.phase, progress } });
    if (job.state !== report.phase) await event(tx, job, 'job.status_changed', { status: report.phase });
    return { ...lease, cancelRequested: false };
  });
}

/**
 * Ends an attempt without result. A requested cancellation wins; otherwise the
 * job is retried a bounded number of times when the category allows it.
 */
async function endAttempt(
  tx: Db, job: Job, attemptId: string, status: AttemptStatus, failure: { code: JobErrorCode; retryable: boolean },
) {
  const now = new Date();
  const code: JobErrorCode = job.cancelRequested ? 'CANCELLED' : failure.code;
  await tx.attempt.update({
    where: { id: attemptId }, data: { status: job.cancelRequested ? 'cancelled' : status, errorCode: code, endedAt: now },
  });
  if (job.cancelRequested) {
    await tx.job.update({ where: { id: job.id }, data: { state: 'cancelled', completedAt: now } });
    await event(tx, job, 'job.cancelled', {});
    return;
  }
  const attempts = await tx.attempt.count({ where: { jobId: job.id } });
  const error = { errorCode: code, errorMessage: JOB_ERRORS[code].message, progress: null };
  if (job.operationId !== CLOUD_SPEECH && JOB_ERRORS[code].retryable && failure.retryable && attempts < MAX_ATTEMPTS) {
    const retryAt = new Date(now.getTime() + retryDelayMs(attempts));
    await tx.job.update({ where: { id: job.id }, data: { ...error, state: 'retrying', retryAt } });
    await event(tx, job, 'job.status_changed', { status: 'retrying', attempt: attempts });
    return;
  }
  // A recovering job only reaches failure through retrying.
  if (job.state === 'recovering') await tx.job.update({ where: { id: job.id }, data: { state: 'retrying' } });
  await tx.job.update({ where: { id: job.id }, data: { ...error, state: 'failed', completedAt: now } });
  await event(tx, job, 'job.failed', { code });
}

/** Ends as lost whatever a worker was doing, when it loses its identity. */
export async function abandonAttempts(tx: Db, workerId: string) {
  const held = await tx.attempt.findMany({ where: { workerId, status: 'active' }, select: { id: true, jobId: true } });
  for (const { id, jobId } of held) {
    const { status, job } = await lockJobOfAttempt(tx, jobId, id);
    if (status === 'active') await endAttempt(tx, job, id, 'expired', { code: 'LEASE_EXPIRED', retryable: true });
  }
}

export function failAttempt(
  prisma: PrismaClient, workerId: string, attemptId: string, leaseToken: string,
  failure: { code: string; retryable: boolean },
) {
  return prisma.$transaction(async (tx) => {
    const { job } = await lockAttempt(tx, workerId, attemptId, leaseToken);
    const code = Object.hasOwn(JOB_ERRORS, failure.code) ? failure.code as JobErrorCode : 'INTERNAL_ERROR';
    await endAttempt(tx, job, attemptId, 'failed', { code, retryable: failure.retryable });
  });
}

/**
 * A silent worker first puts its job in recovering, and keeps it. Once the grace
 * is over the attempt expires, and the job is retried, failed or cancelled.
 */
export async function expireLeases(prisma: PrismaClient) {
  const lapsed = await prisma.attempt.findMany({
    where: { status: 'active', leaseUntil: { lt: new Date() } }, select: { id: true, jobId: true },
  });
  const failures: unknown[] = [];
  for (const { id, jobId } of lapsed) {
    // One transaction each: a job in trouble does not hold back the others.
    await prisma.$transaction(async (tx) => {
      const { status, leaseUntil, job } = await lockJobOfAttempt(tx, jobId, id);
      const now = Date.now();
      // Renewed or ended in the meantime.
      if (status !== 'active' || leaseUntil.getTime() >= now) return;
      if (leaseUntil.getTime() + GRACE_MS < now) {
        await endAttempt(tx, job, id, 'expired', { code: 'LEASE_EXPIRED', retryable: true });
      } else if (job.state !== 'recovering') {
        await tx.job.update({ where: { id: jobId }, data: { state: 'recovering' } });
        await event(tx, job, 'job.status_changed', { status: 'recovering' });
      }
    }).catch((error: unknown) => failures.push(error));
  }
  if (failures.length > 0) throw new AggregateError(failures, 'Some leases could not be expired');
}
