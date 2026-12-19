import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { workerStatus } from './admin-dashboard.js';
import { auditAdmin } from './audit.js';
import { checkConfig, deploymentStatus, lockCatalog, readConfig, type DesiredConfig } from './catalog.js';
import { problem } from './problem.js';
import { checkResources, readAvailability, readResources, resourcesSchema, type Resources } from './resources.js';
import { createEnrollment, ENROLLMENT_SECONDS, revokeWorker } from './worker-identity.js';

const params = { type: 'object', properties: { workerId: { type: 'string', format: 'uuid' } } } as const;
const ref = (name: string) => ({
  type: 'array', maxItems: 200,
  items: {
    type: 'object', additionalProperties: false, required: [name, 'version'],
    properties: { [name]: { type: 'string', maxLength: 128 }, version: { type: 'string', maxLength: 64 } },
  },
});
const desiredConfig = {
  type: 'object', additionalProperties: false, required: ['providers', 'models'],
  properties: { providers: ref('providerId'), models: ref('modelId') },
};
const label = { type: 'string', maxLength: 128, pattern: '^\\S(.*\\S)?$' } as const;
const notFound = (request: FastifyRequest, reply: FastifyReply) => problem(request, reply, 404, 'not_found', 'Not found');

/** Must be registered inside the administration scope, which authenticates every route. */
export const adminWorkers: FastifyPluginAsync<{ prisma: PrismaClient }> = async (app, { prisma }) => {
  app.get('/workers', async () => {
    const workers = await prisma.worker.findMany({
      orderBy: { createdAt: 'asc' },
      select: {
        id: true, kind: true, label: true, version: true, os: true, ready: true, lastSeenAt: true, createdAt: true,
        desiredRevision: true, appliedRevision: true, inventory: true, desiredConfig: true, metrics: true, metricsAt: true,
        credentials: { where: { revokedAt: null }, select: { createdAt: true } },
        attempts: { where: { status: 'active' }, select: { id: true } },
      },
    });
    return {
      items: workers.map(({ credentials, desiredConfig, attempts, ...worker }) => ({
        ...worker, status: workerStatus({ ...worker, desiredConfig, attempts }), config: readConfig(desiredConfig), enrolledAt: credentials[0]?.createdAt ?? null,
        // What is wanted of its resources, and what the worker says of its availability.
        resources: readResources(desiredConfig), availability: readAvailability(worker.inventory),
      })),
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

  app.put<{ Params: { workerId: string }; Body: DesiredConfig }>('/workers/:workerId/config', {
    bodyLimit: 65_536, schema: { params, body: desiredConfig },
  }, async (request, reply) => {
    const { workerId } = request.params;
    const outcome = await prisma.$transaction(async (tx) => {
      await lockCatalog(tx);
      // Locked: two changes of one worker cannot both be checked against the same configuration.
      await tx.$queryRaw`SELECT 1 FROM "workers" WHERE "id" = ${workerId}::uuid FOR UPDATE`;
      const worker = await tx.worker.findUnique({ where: { id: workerId } });
      if (!worker) return null;
      const errors = await checkConfig(tx, worker, request.body);
      if (errors.length > 0) return { errors };
      const changed = await tx.worker.update({
        where: { id: workerId },
        // The resource policy has its own route: a catalogue change keeps it.
        data: { desiredConfig: { ...request.body, ...(readResources(worker.desiredConfig) && { resources: readResources(worker.desiredConfig)! }) }, desiredRevision: { increment: 1 } },
      });
      await auditAdmin(tx, 'worker.config_changed', request, workerId);
      return { desiredRevision: changed.desiredRevision };
    });
    if (!outcome) return notFound(request, reply);
    if ('errors' in outcome) {
      return problem(request, reply, 422, 'invalid_config', 'This configuration cannot be applied', outcome.errors);
    }
    return outcome;
  });

  app.put<{ Params: { workerId: string }; Body: Resources }>('/workers/:workerId/resources', {
    bodyLimit: 8192, schema: { params, body: resourcesSchema },
  }, async (request, reply) => {
    const { workerId } = request.params;
    const errors = checkResources(request.body);
    if (errors.length > 0) return problem(request, reply, 422, 'invalid_resources', 'This policy cannot be applied', errors);
    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "workers" WHERE "id" = ${workerId}::uuid FOR UPDATE`;
      const worker = await tx.worker.findUnique({ where: { id: workerId } });
      if (!worker) return null;
      const changed = await tx.worker.update({
        where: { id: workerId },
        data: { desiredConfig: { ...(worker.desiredConfig as object), resources: request.body }, desiredRevision: { increment: 1 } },
      });
      await auditAdmin(tx, 'worker.resources_changed', request, workerId);
      return { desiredRevision: changed.desiredRevision };
    });
    return outcome ?? notFound(request, reply);
  });

  app.get<{ Params: { workerId: string } }>('/workers/:workerId/deployment', {
    schema: { params },
  }, async (request, reply) => {
    const worker = await prisma.worker.findUnique({ where: { id: request.params.workerId } });
    return worker ? deploymentStatus(prisma, worker) : notFound(request, reply);
  });

  app.delete<{ Params: { workerId: string } }>('/workers/:workerId/credential', {
    schema: { params },
  }, async (request, reply) => {
    const { workerId } = request.params;
    const found = await revokeWorker(prisma, workerId, (tx) => auditAdmin(tx, 'worker.revoked', request, workerId));
    return found ? reply.code(204).send() : notFound(request, reply);
  });
};
