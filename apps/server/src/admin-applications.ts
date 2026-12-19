import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { createApiKey } from './api-keys.js';
import { auditAdmin as audit } from './audit.js';
import { problem } from './problem.js';

const id = { type: 'string', format: 'uuid' } as const;
const params = (...names: string[]) =>
  ({ type: 'object', required: names, properties: Object.fromEntries(names.map((name) => [name, id])) });
// At least one visible character, no surrounding spaces.
const name = { type: 'string', maxLength: 128, pattern: '^\\S(.*\\S)?$' } as const;
const keyFields = { id: true, prefix: true, createdAt: true, lastUsedAt: true, revokedAt: true } as const;

const notFound = (request: FastifyRequest, reply: FastifyReply) => problem(request, reply, 404, 'not_found', 'Not found');
const prismaCode = (error: unknown) => (error as { code?: unknown }).code;

/** Must be registered inside the administration scope, which authenticates every route. */
export const adminApplications: FastifyPluginAsync<{ prisma: PrismaClient }> = async (app, { prisma }) => {
  app.get('/applications', async () => ({ items: await prisma.application.findMany({ orderBy: { createdAt: 'asc' } }) }));

  app.post<{ Body: { name: string } }>('/applications', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['name'], properties: { name } } },
  }, async (request, reply) => {
    try {
      const created = await prisma.$transaction(async (tx) => {
        const application = await tx.application.create({ data: { name: request.body.name } });
        await audit(tx, 'application.created', request, application.id);
        return application;
      });
      return reply.code(201).send(created);
    } catch (error) {
      if (prismaCode(error) !== 'P2002') throw error;
      return problem(request, reply, 409, 'name_taken', 'An application already has this name');
    }
  });

  app.patch<{ Params: { applicationId: string }; Body: { name?: string; enabled?: boolean } }>('/applications/:applicationId', {
    schema: {
      params: params('applicationId'),
      body: { type: 'object', additionalProperties: false, minProperties: 1, properties: { name, enabled: { type: 'boolean' } } },
    },
  }, async (request, reply) => {
    try {
      return await prisma.$transaction(async (tx) => {
        const application = await tx.application.update({ where: { id: request.params.applicationId }, data: request.body });
        await audit(tx, 'application.updated', request, application.id);
        return application;
      });
    } catch (error) {
      if (prismaCode(error) === 'P2025') return notFound(request, reply);
      if (prismaCode(error) === 'P2002') return problem(request, reply, 409, 'name_taken', 'An application already has this name');
      throw error;
    }
  });

  app.get<{ Params: { applicationId: string } }>('/applications/:applicationId/keys', {
    schema: { params: params('applicationId') },
  }, async (request, reply) => {
    const application = await prisma.application.findUnique({
      where: { id: request.params.applicationId },
      select: { apiKeys: { select: keyFields, orderBy: { createdAt: 'asc' } } },
    });
    return application ? { items: application.apiKeys } : notFound(request, reply);
  });

  app.post<{ Params: { applicationId: string } }>('/applications/:applicationId/keys', {
    schema: { params: params('applicationId') },
  }, async (request, reply) => {
    const { applicationId } = request.params;
    const { key, prefix, secretHash } = createApiKey();
    const created = await prisma.$transaction(async (tx) => {
      const application = await tx.application.findUnique({ where: { id: applicationId }, select: { internal: true } });
      if (!application) return null;
      // The Playground is used through the console session only.
      if (application.internal) return 'internal';
      const apiKey = await tx.apiKey.create({ data: { applicationId, prefix, secretHash }, select: keyFields });
      await audit(tx, 'api_key.created', request, apiKey.id);
      return apiKey;
    });
    if (created === 'internal') return problem(request, reply, 409, 'internal_application', 'This application cannot have API keys');
    // The only time the key is ever returned.
    return created ? reply.code(201).send({ ...created, key }) : notFound(request, reply);
  });

  app.delete<{ Params: { applicationId: string; keyId: string } }>('/applications/:applicationId/keys/:keyId', {
    schema: { params: params('applicationId', 'keyId') },
  }, async (request, reply) => {
    const { applicationId, keyId } = request.params;
    const found = await prisma.$transaction(async (tx) => {
      const existing = await tx.apiKey.findFirst({ where: { id: keyId, applicationId }, select: { revokedAt: true } });
      if (!existing) return false;
      if (!existing.revokedAt) {
        await tx.apiKey.update({ where: { id: keyId }, data: { revokedAt: new Date() } });
        await audit(tx, 'api_key.revoked', request, keyId);
      }
      return true;
    });
    return found ? reply.code(204).send() : notFound(request, reply);
  });
};
