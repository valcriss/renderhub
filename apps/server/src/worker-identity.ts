// Enrollment tokens and the individual credential of each worker. Only hashes are stored.
import { createHash, randomBytes } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { createWorkerCredential } from './api-keys.js';
import { abandonAttempts } from './attempts.js';
import { lockQueue } from './queue.js';

export const ENROLLMENT_SECONDS = 900;

type Db = Prisma.TransactionClient;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** A new token replaces the ones not yet used. It is returned only here. Null if there is no such agent. */
export function createEnrollment(prisma: PrismaClient, workerId: string, ttlSeconds: number, record: (tx: Db) => Promise<unknown>) {
  return prisma.$transaction(async (tx) => {
    // Locked so that two requests cannot leave two valid tokens.
    await tx.$queryRaw`SELECT 1 FROM "workers" WHERE "id" = ${workerId}::uuid FOR UPDATE`;
    if (!await tx.worker.findFirst({ where: { id: workerId, kind: 'agent' }, select: { id: true } })) return null;
    const token = `rhe_${randomBytes(32).toString('base64url')}`;
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    await tx.enrollmentToken.deleteMany({ where: { workerId, consumedAt: null } });
    await tx.enrollmentToken.create({ data: { workerId, tokenHash: sha256(token), expiresAt } });
    await record(tx);
    return { token, expiresAt: expiresAt.toISOString() };
  });
}

// Cuts off whatever held the identity: its credential and the work it was doing.
async function withdraw(tx: Db, workerId: string) {
  const revoked = await tx.workerCredential.updateMany({ where: { workerId, revokedAt: null }, data: { revokedAt: new Date() } });
  await tx.worker.update({ where: { id: workerId }, data: { ready: false, lastSeenAt: null } });
  await abandonAttempts(tx, workerId);
  return revoked.count;
}

/** Revokes the credential and the pending tokens. False if there is no such worker. */
export function revokeWorker(prisma: PrismaClient, workerId: string, record: (tx: Db) => Promise<unknown>) {
  return prisma.$transaction(async (tx) => {
    // No reservation can slip in between the revocation and its effects.
    await lockQueue(tx);
    if (!await tx.worker.findUnique({ where: { id: workerId }, select: { id: true } })) return false;
    const pending = await tx.enrollmentToken.deleteMany({ where: { workerId, consumedAt: null } });
    if (await withdraw(tx, workerId) + pending.count > 0) await record(tx);
    return true;
  });
}

/** Consumes a token once and gives the credential of its worker. Null if the token is not usable. */
export function enrollWorker(
  prisma: PrismaClient, request: { enrollmentToken: string; version: string; installationId: string; os: string }, ip: string,
) {
  const tokenHash = sha256(request.enrollmentToken);
  return prisma.$transaction(async (tx) => {
    await lockQueue(tx);
    // One statement: of two simultaneous uses, only one finds the token free.
    const consumed = await tx.enrollmentToken.updateMany({
      where: { tokenHash, consumedAt: null, expiresAt: { gt: new Date() } }, data: { consumedAt: new Date() },
    });
    if (consumed.count !== 1) return null;
    const { workerId } = await tx.enrollmentToken.findUniqueOrThrow({ where: { tokenHash } });
    await withdraw(tx, workerId);
    const { credential, prefix, secretHash } = createWorkerCredential();
    await tx.workerCredential.create({ data: { workerId, prefix, secretHash } });
    await tx.worker.update({
      where: { id: workerId },
      data: { version: request.version, installationId: request.installationId, os: request.os },
    });
    await tx.auditEvent.create({ data: { type: 'worker.enrolled', targetId: workerId, ip: ip.slice(0, 64) } });
    return { workerId, credential };
  });
}
