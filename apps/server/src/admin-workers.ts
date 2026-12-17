import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { auditAdmin } from './audit.js';
import { problem } from './problem.js';
import { createEnrollment, ENROLLMENT_SECONDS, revokeWorker } from './worker-identity.js';

const params = { type: 'object', properties: { workerId: { type: 'string', format: 'uuid' } } } as const;
const label = { type: 'string', maxLength: 128, pattern: '^\\S(.*\\S)?$' } as const;
const notFound = (request: FastifyRequest, reply: FastifyReply) => problem(request, reply, 404, 'not_found', 'Not found');

/** Must be registered inside the administration scope, which authenticates every route. */
export const adminWorkers: FastifyPluginAsync<{ prisma: PrismaClient }> = async (app, { prisma }) => {
  app.get('/workers', async () => {
    const workers = await prisma.worker.findMany({
      orderBy: { createdAt: 'asc' },
      select: {
        id: true, kind: true, label: true, version: true, os: true, ready: true, lastSeenAt: true, createdAt: true,
        desiredRevision: true, appliedRevision: true, inventory: true,
        credentials: { where: { revokedAt: null }, select: { createdAt: true } },
      },
    });
    return {
      items: workers.map(({ credentials, ...worker }) => ({ ...worker, enrolledAt: credentials[0]?.createdAt ?? null })),
    };
  });

  app.post<{ Body: { label: string } }>('/workers', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['label'], properties: { label } } },
  }, async (request, reply) => {
    const created = await prisma.$transaction(async (tx) => {
      const worker = await tx.worker.create({
        data: { label: request.body.label }, select: { id: true, kind: true, label: true, createdAt: true },
      });
      await auditAdmin(tx, 'worker.created', request, worker.id);
      return worker;
    });
    return reply.code(201).send(created);
  });

  app.post<{ Params: { workerId: string }; Body: { ttlSeconds?: number } | undefined }>('/workers/:workerId/enrollment', {
    schema: { params },
  }, async (request, reply) => {
    const ttlSeconds = request.body?.ttlSeconds ?? ENROLLMENT_SECONDS;
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 3600) {
      return problem(request, reply, 422, 'invalid_ttl', 'The lifetime must be 60 to 3600 seconds');
    }
    const { workerId } = request.params;
    const enrollment = await createEnrollment(prisma, workerId, ttlSeconds,
      (tx) => auditAdmin(tx, 'worker.enrollment_created', request, workerId));
    return enrollment ? reply.code(201).send(enrollment) : notFound(request, reply);
  });

  // What the configuration contains belongs to the catalogue of RH-21 and RH-22.
  app.put<{ Params: { workerId: string }; Body: Record<string, unknown> }>('/workers/:workerId/config', {
    bodyLimit: 65_536, schema: { params, body: { type: 'object' } },
  }, async (request, reply) => {
    const { workerId } = request.params;
    const desiredRevision = await prisma.$transaction(async (tx) => {
      const changed = await tx.worker.updateMany({
        where: { id: workerId }, data: { desiredConfig: request.body as object, desiredRevision: { increment: 1 } },
      });
      if (changed.count === 0) return null;
      await auditAdmin(tx, 'worker.config_changed', request, workerId);
      return (await tx.worker.findUniqueOrThrow({ where: { id: workerId } })).desiredRevision;
    });
    return desiredRevision === null ? notFound(request, reply) : { desiredRevision };
  });

  app.delete<{ Params: { workerId: string } }>('/workers/:workerId/credential', {
    schema: { params },
  }, async (request, reply) => {
    const { workerId } = request.params;
    const found = await revokeWorker(prisma, workerId, (tx) => auditAdmin(tx, 'worker.revoked', request, workerId));
    return found ? reply.code(204).send() : notFound(request, reply);
  });
};
