import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { auditAdmin as audit } from './audit.js';
import { SCOPE, type OAuth } from './oauth.js';
import { revokeGrant } from './oauth-store.js';
import { problem } from './problem.js';

const uid = { type: 'object', required: ['uid'], properties: { uid: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' } } } as const;
const id = { type: 'string', format: 'uuid' } as const;
const grantFields = {
  id: true, clientName: true, redirectHost: true, createdAt: true, lastUsedAt: true, revokedAt: true,
} as const;

const notFound = (request: FastifyRequest, reply: FastifyReply) => problem(request, reply, 404, 'not_found', 'Not found');

/** Consent and grants. Must be registered inside the administration scope, which authenticates every route. */
export const adminOAuth: FastifyPluginAsync<{ prisma: PrismaClient; oauth: OAuth | null }> = async (app, { prisma, oauth }) => {
  /** The pending authorization of this browser, bound to it by the provider's cookie. */
  async function pending(request: FastifyRequest<{ Params: { uid: string } }>, reply: FastifyReply) {
    if (!oauth) return null;
    const details = await oauth.provider.interactionDetails(request.raw, reply.raw).catch(() => null);
    if (!details || details.uid !== request.params.uid) return null;
    const client = await oauth.provider.Client.find(String(details.params.client_id));
    if (!client) return null;
    const resource = typeof details.params.resource === 'string' ? details.params.resource : oauth.resources.mcp;
    return { oauth, client, resource, redirectUri: String(details.params.redirect_uri ?? client.redirectUris?.[0] ?? '') };
  }

  app.get<{ Params: { uid: string } }>('/oauth/interactions/:uid', { schema: { params: uid } }, async (request, reply) => {
    const found = await pending(request, reply);
    if (!found) return notFound(request, reply);
    // The name is chosen by the client: the address it returns to is what identifies it.
    return { clientName: found.client.clientName ?? '', redirectUri: found.redirectUri, resource: found.resource, scopes: [SCOPE] };
  });

  app.post<{ Params: { uid: string }; Body: { decision: 'allow' | 'deny'; applicationId?: string } }>('/oauth/interactions/:uid', {
    schema: {
      params: uid,
      body: {
        type: 'object', additionalProperties: false, required: ['decision'],
        properties: { decision: { type: 'string', enum: ['allow', 'deny'] }, applicationId: id },
      },
    },
  }, async (request, reply) => {
    const found = await pending(request, reply);
    if (!found) return notFound(request, reply);
    const { provider } = found.oauth;
    const { decision, applicationId } = request.body;
    const finish = async (result: Parameters<typeof provider.interactionResult>[2]) =>
      ({ redirectTo: await provider.interactionResult(request.raw, reply.raw, result, { mergeWithLastSubmission: false }) });

    if (decision === 'deny') {
      await audit(prisma, 'oauth.denied', request, found.client.clientId);
      return finish({ error: 'access_denied', error_description: 'The administrator refused the access' });
    }
    const application = applicationId ? await prisma.application.findUnique({ where: { id: applicationId } }) : null;
    if (!application?.enabled || application.internal) {
      return problem(request, reply, 409, 'application_unavailable', 'This application cannot be connected');
    }
    const grant = new provider.Grant({ accountId: application.id, clientId: found.client.clientId });
    // The provider asks for the scope on both sides: as a scope of its own and on the resource.
    grant.addOIDCScope(SCOPE);
    grant.addResourceScope(found.resource, SCOPE);
    const grantId = await grant.save();
    await prisma.$transaction(async (tx) => {
      await tx.oAuthGrant.create({ data: {
        id: grantId, applicationId: application.id, clientId: found.client.clientId,
        clientName: (found.client.clientName ?? '').slice(0, 255), redirectHost: new URL(found.redirectUri).host.slice(0, 255),
      } });
      await audit(tx, 'oauth.consented', request, grantId);
    });
    return finish({ login: { accountId: application.id }, consent: { grantId } });
  });

  app.get<{ Params: { applicationId: string } }>('/applications/:applicationId/oauth-grants', {
    schema: { params: { type: 'object', required: ['applicationId'], properties: { applicationId: id } } },
  }, async (request, reply) => {
    const application = await prisma.application.findUnique({
      where: { id: request.params.applicationId },
      select: { oauthGrants: { select: grantFields, orderBy: { createdAt: 'desc' }, take: 100 } },
    });
    return application ? { enabled: oauth !== null, items: application.oauthGrants } : notFound(request, reply);
  });

  app.delete<{ Params: { applicationId: string; grantId: string } }>('/applications/:applicationId/oauth-grants/:grantId', {
    schema: {
      params: {
        type: 'object', required: ['applicationId', 'grantId'],
        properties: { applicationId: id, grantId: { type: 'string', maxLength: 64 } },
      },
    },
  }, async (request, reply) => {
    const { applicationId, grantId } = request.params;
    const found = await prisma.$transaction(async (tx) => {
      const grant = await tx.oAuthGrant.findFirst({ where: { id: grantId, applicationId }, select: { revokedAt: true } });
      if (!grant) return false;
      if (!grant.revokedAt) {
        await revokeGrant(tx, grantId);
        await audit(tx, 'oauth.revoked', request, grantId);
      }
      return true;
    });
    return found ? reply.code(204).send() : notFound(request, reply);
  });
};
