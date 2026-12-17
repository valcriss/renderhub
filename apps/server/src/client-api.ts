import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync } from 'fastify';
import { parseApiKey } from './api-keys.js';
import { problem, problemErrorHandler } from './problem.js';

declare module 'fastify' {
  interface FastifyRequest { client: { applicationId: string; apiKeyId: string } | null }
}

export type ClientApiOptions = { prisma: PrismaClient; routes: FastifyPluginAsync };

/** Production scope of client applications: every route in `routes` requires a valid API key. */
export const clientApi: FastifyPluginAsync<ClientApiOptions> = async (app, { prisma, routes }) => {
  app.decorateRequest('client', null);
  app.setErrorHandler(problemErrorHandler);
  app.addHook('onRequest', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const [scheme, credential, ...rest] = (request.headers.authorization ?? '').split(' ');
    const parsed = scheme?.toLowerCase() === 'bearer' && credential && rest.length === 0 ? parseApiKey(credential) : null;
    const key = parsed ? await prisma.apiKey.findUnique({
      where: { prefix: parsed.prefix }, include: { application: { select: { enabled: true } } },
    }) : null;
    // One answer for unknown, wrong, revoked and disabled.
    if (!parsed || !key || !parsed.matches(key.secretHash) || key.revokedAt || !key.application.enabled) {
      reply.header('www-authenticate', 'Bearer');
      return problem(request, reply, 401, 'unauthenticated', 'Authentication required');
    }
    if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > 60_000) {
      await prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } });
    }
    request.client = { applicationId: key.applicationId, apiKeyId: key.id };
  });
  await app.register(routes);
};
