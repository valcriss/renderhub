import type { Prisma } from '@prisma/client';
import type { FastifyRequest } from 'fastify';

/** Records an administrator action, in the transaction that performs it. */
export const auditAdmin = (tx: Prisma.TransactionClient, type: string, request: FastifyRequest, targetId: string) =>
  tx.auditEvent.create({ data: { type, targetId, adminId: request.admin!.adminId, ip: request.ip.slice(0, 64) } });
