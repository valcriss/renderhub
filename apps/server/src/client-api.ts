import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync } from 'fastify';
import { parseApiKey } from './api-keys.js';
import type { OAuth } from './oauth.js';
import { problem, problemErrorHandler } from './problem.js';

declare module 'fastify' {
  interface FastifyRequest { client: { applicationId: string } | null }
}

export type ClientApiOptions = { prisma: PrismaClient; routes: FastifyPluginAsync; oauth?: OAuth | null };

/** The application and key behind an API key, or null: unknown, wrong, revoked and disabled look alike. */
export async function authenticateApiKey(prisma: PrismaClient, value: string) {
  const parsed = parseApiKey(value);
  if (!parsed) return null;
  const key = await prisma.apiKey.findUnique({
    where: { prefix: parsed.prefix }, include: { application: { select: { enabled: true } } },
  });
  if (!key || !parsed.matches(key.secretHash) || key.revokedAt || !key.application.enabled) return null;
  if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > 60_000) {
    await prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } });
  }
  return { applicationId: key.applicationId };
}

/** Production scope of client applications: every route in `routes` requires a valid API key or OAuth access token. */
export const clientApi: FastifyPluginAsync<ClientApiOptions> = async (app, { prisma, routes, oauth }) => {
  app.decorateRequest('client', null);
  app.setErrorHandler(problemErrorHandler);
  app.addHook('onRequest', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const [scheme, credential, ...rest] = (request.headers.authorization ?? '').split(' ');
    const bearer = scheme?.toLowerCase() === 'bearer' && rest.length === 0 ? credential : undefined;
    const found = bearer
      ? await authenticateApiKey(prisma, bearer) ?? await oauth?.authenticate(bearer, oauth.resources.api) ?? null
      : null;
    if (!found) {
      reply.header('www-authenticate', oauth ? oauth.challenge('/api/v1') : 'Bearer');
      return problem(request, reply, 401, 'unauthenticated', 'Authentication required');
    }
    request.client = { applicationId: found.applicationId };
  });
  await app.register(routes);
};
