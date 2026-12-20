import type { Prisma, PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync } from 'fastify';
import type { OperationDefinition } from './operation-contract.js';
import { problem } from './problem.js';
import { clientVoice } from './voices.js';

const withPublished = {
  versions: { where: { status: 'published' }, orderBy: { createdAt: 'desc' } },
} satisfies Prisma.OperationInclude;
type Operation = Prisma.OperationGetPayload<{ include: typeof withPublished }>;

/** What a client may see: the contract, never the workflow, its mapping or the dependencies. */
function view(operation: Operation, wanted: string | null) {
  // Without a default, the latest published version is shown; it is not a default.
  const shown = wanted ? operation.versions.find((entry) => entry.version === wanted) : operation.versions[0];
  if (!shown) return null;
  const { displayName, description, parameterSchema, inputs, outputs, requirements, timeoutSeconds } =
    shown.definition as unknown as OperationDefinition;
  return {
    id: operation.id, providerId: operation.providerId, version: shown.version, displayName,
    ...(description !== undefined && { description }),
    parameterSchema, inputs, outputs, requirements, timeoutSeconds,
    defaultVersion: operation.defaultVersion,
    versions: operation.versions.map((entry) => entry.version),
  };
}

/** Must be registered inside the client scope, which authenticates every route. */
export const clientOperations: FastifyPluginAsync<{ prisma: PrismaClient }> = async (app, { prisma }) => {
  app.get<{ Querystring: { cursor?: string; limit?: number; providerId?: string } }>('/operations', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          cursor: { type: 'string', maxLength: 128 }, limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
          providerId: { type: 'string', maxLength: 128 },
        },
      },
    },
  }, async (request) => {
    const { cursor, limit = 50, providerId } = request.query;
    const found = await prisma.operation.findMany({
      where: {
        enabled: true, versions: { some: { status: 'published' } }, ...(cursor && { id: { gt: cursor } }), ...(providerId && { providerId }),
      },
      include: withPublished, orderBy: { id: 'asc' }, take: limit + 1,
    });
    const page = found.slice(0, limit);
    return {
      items: page.map((operation) => view(operation, operation.defaultVersion)),
      nextCursor: found.length > limit ? page.at(-1)!.id : null,
    };
  });

  // The voices this application can name in a speech job. Its own only.
  app.get('/voice-profiles', async (request) => {
    const found = await prisma.voiceProfile.findMany({
      where: { applicationId: request.client!.applicationId, disabledAt: null }, orderBy: [{ name: 'asc' }], take: 200,
    });
    return { items: found.map(clientVoice) };
  });

  app.get<{ Params: { operationId: string }; Querystring: { version?: string } }>('/operations/:operationId', {
    schema: {
      params: { type: 'object', properties: { operationId: { type: 'string', maxLength: 128 } } },
      querystring: { type: 'object', properties: { version: { type: 'string', maxLength: 64 } } },
    },
  }, async (request, reply) => {
    const operation = await prisma.operation.findFirst({
      where: { id: request.params.operationId, enabled: true }, include: withPublished,
    });
    const found = operation && view(operation, request.query.version ?? operation.defaultVersion);
    return found ?? problem(request, reply, 404, 'not_found', 'Not found');
  });
};
