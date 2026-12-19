import type { PrismaClient, WebhookConfig } from '@prisma/client';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { auditAdmin } from './audit.js';
import { problem } from './problem.js';
import type { SecretKey } from './secrets.js';
import { urlProblem } from './webhook-target.js';
import { newWebhookSecret, sealSecret } from './webhooks.js';

/** `key` is null when no encryption key is configured: webhooks cannot be set up. */
export type WebhookSettings = { key: SecretKey | null; named: Set<string> };

const id = { type: 'string', format: 'uuid' } as const;
const params = (...names: string[]) =>
  ({ type: 'object', required: names, properties: Object.fromEntries(names.map((name) => [name, id])) });
const notFound = (request: FastifyRequest, reply: FastifyReply) => problem(request, reply, 404, 'not_found', 'Not found');

// The secret is never returned: only when it is made.
const view = ({ url, enabled, statusChanges, createdAt, updatedAt }: WebhookConfig) =>
  ({ url, enabled, statusChanges, createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString() });

type Body = { url: string; enabled?: boolean; statusChanges?: boolean };
type Application = { Params: { applicationId: string } };

/** Must be registered inside the administration scope, which authenticates every route. */
export const adminWebhooks: FastifyPluginAsync<{ prisma: PrismaClient; webhooks: WebhookSettings }> = async (app, options) => {
  const { prisma, webhooks } = options;
  const base = '/applications/:applicationId/webhook';
  const schema = { params: params('applicationId') };
  const unconfigured = (request: FastifyRequest, reply: FastifyReply) =>
    problem(request, reply, 503, 'secrets_not_configured', 'No encryption key is configured on this server');

  app.get<Application>(base, { schema }, async (request, reply) => {
    const config = await prisma.webhookConfig.findUnique({ where: { applicationId: request.params.applicationId } });
    return config ? view(config) : notFound(request, reply);
  });

  app.put<Application & { Body: Body }>(base, {
    bodyLimit: 8192,
    schema: {
      ...schema,
      body: {
        type: 'object', additionalProperties: false, required: ['url'],
        properties: { url: { type: 'string', maxLength: 2048 }, enabled: { type: 'boolean' }, statusChanges: { type: 'boolean' } },
      },
    },
  }, async (request, reply) => {
    const { key, named } = webhooks;
    if (!key) return unconfigured(request, reply);
    const { applicationId } = request.params;
    const { url, enabled, statusChanges } = request.body;
    const refused = urlProblem(url, named);
    if (refused) return problem(request, reply, 422, 'invalid_url', 'This address cannot receive webhooks', [{ path: '/url', message: refused }]);
    const secret = newWebhookSecret();
    const outcome = await prisma.$transaction(async (tx) => {
      // Locked: two first configurations of one application do not both create.
      const [application] = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "applications" WHERE "id" = ${applicationId}::uuid FOR UPDATE`;
      if (!application) return null;
      const existing = await tx.webhookConfig.findUnique({ where: { applicationId } });
      const data = { url, ...(enabled !== undefined && { enabled }), ...(statusChanges !== undefined && { statusChanges }) };
      const config = existing
        ? await tx.webhookConfig.update({ where: { applicationId }, data })
        : await tx.webhookConfig.create({ data: { ...data, applicationId, encryptedSecret: sealSecret(key, secret, applicationId) } });
      await auditAdmin(tx, existing ? 'webhook.updated' : 'webhook.created', request, applicationId);
      return { config, created: !existing };
    });
    if (!outcome) return notFound(request, reply);
    // The only time the secret of a new webhook is ever returned.
    return outcome.created ? reply.code(201).send({ ...view(outcome.config), secret }) : view(outcome.config);
  });

  app.post<Application>(`${base}/secret`, { schema }, async (request, reply) => {
    const { key } = webhooks;
    if (!key) return unconfigured(request, reply);
    const { applicationId } = request.params;
    const secret = newWebhookSecret();
    const found = await prisma.$transaction(async (tx) => {
      const { count } = await tx.webhookConfig.updateMany({
        where: { applicationId }, data: { encryptedSecret: sealSecret(key, secret, applicationId), updatedAt: new Date() },
      });
      if (count) await auditAdmin(tx, 'webhook.secret_rotated', request, applicationId);
      return count > 0;
    });
    return found ? { secret } : notFound(request, reply);
  });

  app.delete<Application>(base, { schema }, async (request, reply) => {
    const { applicationId } = request.params;
    const found = await prisma.$transaction(async (tx) => {
      const { count } = await tx.webhookConfig.deleteMany({ where: { applicationId } });
      if (!count) return false;
      await tx.webhookDelivery.updateMany({ where: { applicationId, status: 'pending' }, data: { status: 'dead', lastError: 'disabled' } });
      await auditAdmin(tx, 'webhook.deleted', request, applicationId);
      return true;
    });
    return found ? reply.code(204).send() : notFound(request, reply);
  });

  app.get<Application & { Querystring: { status?: 'pending' | 'delivered' | 'dead'; limit?: number } }>(`${base}/deliveries`, {
    schema: {
      ...schema,
      querystring: {
        type: 'object',
        properties: { status: { type: 'string', enum: ['pending', 'delivered', 'dead'] }, limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
      },
    },
  }, async (request, reply) => {
    const { applicationId } = request.params;
    if (!await prisma.application.findUnique({ where: { id: applicationId }, select: { id: true } })) return notFound(request, reply);
    const { status, limit = 50 } = request.query;
    const items = await prisma.webhookDelivery.findMany({
      where: { applicationId, ...(status && { status }) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      select: {
        id: true, eventId: true, jobId: true, type: true, status: true, attempts: true, nextAttemptAt: true,
        lastStatusCode: true, lastError: true, durationMs: true, createdAt: true, deliveredAt: true,
      },
    });
    return { items };
  });

  app.post<{ Params: { applicationId: string; deliveryId: string } }>(`${base}/deliveries/:deliveryId/replay`, {
    schema: { params: params('applicationId', 'deliveryId') },
  }, async (request, reply) => {
    const { applicationId, deliveryId } = request.params;
    const found = await prisma.$transaction(async (tx) => {
      // The same event and body: the application recognises a message it already had.
      const { count } = await tx.webhookDelivery.updateMany({
        where: { id: deliveryId, applicationId },
        data: { status: 'pending', attempts: 0, nextAttemptAt: new Date(), lastError: null, deliveredAt: null },
      });
      if (count) await auditAdmin(tx, 'webhook.replayed', request, deliveryId);
      return count > 0;
    });
    return found ? reply.code(202).send() : notFound(request, reply);
  });
};
