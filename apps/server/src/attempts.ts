// What a worker reports about its attempt. The caller must have authenticated it.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Job, Prisma, PrismaClient } from '@prisma/client';
import { JOB_ERRORS, MAX_ATTEMPTS, retryDelayMs, type JobErrorCode } from './job-errors.js';
import { addOutboxEvent, type NewOutboxEvent } from './outbox.js';

/** Unknown, foreign, ended or badly proven attempt: the worker must drop it. */
export class AttemptRejected extends Error {}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Db = Prisma.TransactionClient;

async function lockAttempt(tx: Db, workerId: string, attemptId: string, leaseToken: string) {
  const found = uuid.test(attemptId) ? await tx.attempt.findUnique({ where: { id: attemptId } }) : null;
  const proof = createHash('sha256').update(leaseToken).digest('hex');
  if (!found || found.workerId !== workerId || !timingSafeEqual(Buffer.from(proof), Buffer.from(found.leaseHash))) {
    throw new AttemptRejected();
  }
  // The job first, as for a cancellation: both are then read in their latest state.
  await tx.$queryRaw`SELECT 1 FROM "jobs" WHERE "id" = ${found.jobId}::uuid FOR UPDATE`;
  const attempt = await tx.attempt.findUniqueOrThrow({ where: { id: attemptId }, include: { job: true } });
  if (attempt.status !== 'active') throw new AttemptRejected();
  return attempt;
}

const event = (tx: Db, job: Job, type: NewOutboxEvent['type'], payload: Prisma.InputJsonObject) =>
  addOutboxEvent(tx, { type, jobId: job.id, applicationId: job.applicationId, payload });

export function reportAttempt(
  prisma: PrismaClient, workerId: string, attemptId: string, leaseToken: string,
  report: { phase: 'running' | 'uploading'; progress?: number | null },
) {
  return prisma.$transaction(async (tx) => {
    const { job } = await lockAttempt(tx, workerId, attemptId, leaseToken);
    // A job being cancelled no longer advances: the worker is told to stop.
    if (job.cancelRequested) return { cancelRequested: true };
    if (job.state === 'uploading' && report.phase === 'running') throw new AttemptRejected();
    // Never goes back within an attempt, and 100 only comes with the outputs.
    const progress = report.progress == null ? job.progress : Math.min(99, Math.max(job.progress ?? 0, report.progress));
    if (job.state === 'assigned' && report.phase === 'uploading') {
      await tx.job.update({ where: { id: job.id }, data: { state: 'running' } });
    }
    await tx.job.update({ where: { id: job.id }, data: { state: report.phase, progress } });
    if (job.state !== report.phase) await event(tx, job, 'job.status_changed', { status: report.phase });
    return { cancelRequested: false };
  });
}

/**
 * Ends an attempt without result. A requested cancellation wins; otherwise the
 * job is retried a bounded number of times when the category allows it.
 */
export function failAttempt(
  prisma: PrismaClient, workerId: string, attemptId: string, leaseToken: string,
  failure: { code: string; retryable: boolean },
) {
  return prisma.$transaction(async (tx) => {
    const { job } = await lockAttempt(tx, workerId, attemptId, leaseToken);
    const now = new Date();
    const code: JobErrorCode = job.cancelRequested ? 'CANCELLED'
      : Object.hasOwn(JOB_ERRORS, failure.code) ? failure.code as JobErrorCode : 'INTERNAL_ERROR';
    await tx.attempt.update({
      where: { id: attemptId }, data: { status: job.cancelRequested ? 'cancelled' : 'failed', errorCode: code, endedAt: now },
    });
    if (job.cancelRequested) {
      await tx.job.update({ where: { id: job.id }, data: { state: 'cancelled', completedAt: now } });
      await event(tx, job, 'job.cancelled', {});
      return;
    }
    const attempts = await tx.attempt.count({ where: { jobId: job.id } });
    const error = { errorCode: code, errorMessage: JOB_ERRORS[code].message, progress: null };
    if (JOB_ERRORS[code].retryable && failure.retryable && attempts < MAX_ATTEMPTS) {
      const retryAt = new Date(now.getTime() + retryDelayMs(attempts));
      await tx.job.update({ where: { id: job.id }, data: { ...error, state: 'retrying', retryAt } });
      await event(tx, job, 'job.status_changed', { status: 'retrying', attempt: attempts });
      return;
    }
    // A recovering job only reaches failure through retrying.
    if (job.state === 'recovering') await tx.job.update({ where: { id: job.id }, data: { state: 'retrying' } });
    await tx.job.update({ where: { id: job.id }, data: { ...error, state: 'failed', completedAt: now } });
    await event(tx, job, 'job.failed', { code });
  });
}
