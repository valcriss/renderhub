import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync } from 'fastify';
import { parseApiKey } from './api-keys.js';
import type { OAuth } from './oauth.js';
import { problem, problemErrorHandler } from './problem.js';

declare module 'fastify' {
  interface FastifyRequest { client: { applicationId: string } | null }
}

export type ClientApiOptions = { prisma: PrismaClient; routes: FastifyPluginAsync; oauth?: OAuth | null };

/** Production scope of client applications: every route in `routes` requires a valid API key or OAuth access token. */
export const clientApi: FastifyPluginAsync<ClientApiOptions> = async (app, { prisma, routes, oauth }) => {
  app.decorateRequest('client', null);
  app.setErrorHandler(problemErrorHandler);
  app.addHook('onRequest', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const [scheme, credential, ...rest] = (request.headers.authorization ?? '').split(' ');
    const bearer = scheme?.toLowerCase() === 'bearer' && rest.length === 0 ? credential : undefined;
    const parsed = bearer ? parseApiKey(bearer) : null;
    // Anything that is not an API key may be an access token issued for this API.
    const granted = oauth && bearer && !parsed ? await oauth.authenticate(bearer, oauth.resources.api) : null;
    if (granted) {
      request.client = { applicationId: granted.applicationId };
      return;
    }
    const key = parsed ? await prisma.apiKey.findUnique({
      where: { prefix: parsed.prefix }, include: { application: { select: { enabled: true } } },
    }) : null;
    // One answer for unknown, wrong, revoked and disabled.
    if (!parsed || !key || !parsed.matches(key.secretHash) || key.revokedAt || !key.application.enabled) {
      reply.header('www-authenticate', oauth ? oauth.challenge('/api/v1') : 'Bearer');
      return problem(request, reply, 401, 'unauthenticated', 'Authentication required');
    }
    if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > 60_000) {
      await prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } });
    }
    request.client = { applicationId: key.applicationId };
  });
  await app.register(routes);
};
