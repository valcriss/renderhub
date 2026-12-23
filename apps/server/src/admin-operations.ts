import type { Prisma, PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { auditAdmin } from './audit.js';
import { FINISHED_JOB } from './catalog.js';
import { checkDefinition, type OperationDefinition } from './operation-contract.js';
import { problem } from './problem.js';
import { testProviderErrors } from './test-provider.js';

const BODY_LIMIT = 256 * 1024;
const operationId = { type: 'string', maxLength: 128, pattern: '^[A-Za-z0-9._:-]+$' } as const;
const version = { type: 'string', maxLength: 64, pattern: '^[A-Za-z0-9.-]+$' } as const;
const params = { type: 'object', properties: { operationId, version } } as const;
type VersionParams = { operationId: string; version: string };

const notFound = (request: FastifyRequest, reply: FastifyReply) => problem(request, reply, 404, 'not_found', 'Not found');
const conflict = (request: FastifyRequest, reply: FastifyReply, code: string, title: string) =>
  problem(request, reply, 409, code, title);

// Every change of an operation or of its versions takes this lock, so that the
// default and the statuses cannot be changed against each other.
const lockOperation = (tx: Prisma.TransactionClient, id: string) =>
  tx.$queryRaw`SELECT 1 FROM "operations" WHERE "id" = ${id} FOR UPDATE`;
const findVersion = (tx: Prisma.TransactionClient, { operationId, version }: VersionParams) =>
  tx.operationVersion.findUnique({ where: { operationId_version: { operationId, version } } });

/** The stored definition is the manifest without its status, which lives in its own column. */
function readManifest(body: unknown) {
  const errors = checkDefinition(body);
  const manifest = body as OperationDefinition & { status: string };
  if (errors.length === 0) errors.push(...testProviderErrors(manifest));
  if (errors.length === 0 && manifest.status !== 'draft') errors.push({ path: '/status', message: 'must be draft' });
  if (errors.length > 0) return { errors, definition: null };
  const definition: OperationDefinition & { status?: string } = { ...manifest };
  delete definition.status;
  return { errors, definition };
}

/** Must be registered inside the administration scope, which authenticates every route. */
export const adminOperations: FastifyPluginAsync<{ prisma: PrismaClient }> = async (app, { prisma }) => {
  app.get('/operations', async () => {
    const items = await prisma.operation.findMany({
      orderBy: { id: 'asc' },
      include: { versions: { select: { version: true, status: true, createdAt: true, definition: true }, orderBy: { createdAt: 'asc' } } },
    });
    return {
      items: items.map(({ versions, ...operation }) => ({
        ...operation,
        // The name of the version served by default, else of the latest one.
        displayName: ((versions.find((item) => item.version === operation.defaultVersion) ?? versions.at(-1))
          ?.definition as { displayName?: string } | undefined)?.displayName ?? null,
        versions: versions.map(({ version, status, createdAt }) => ({ version, status, createdAt })),
      })),
    };
  });

  app.get<{ Params: VersionParams }>('/operations/:operationId/versions/:version', {
    schema: { params },
  }, async (request, reply) => {
    const found = await findVersion(prisma, request.params);
    return found ? { ...(found.definition as object), status: found.status } : notFound(request, reply);
  });

  app.post('/operations', { bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const { errors, definition } = readManifest(request.body);
    if (!definition) return problem(request, reply, 422, 'invalid_definition', 'Invalid operation manifest', errors);
    const { id, providerId } = definition;
    try {
      const outcome = await prisma.$transaction(async (tx) => {
        await lockOperation(tx, id);
        const operation = await tx.operation.findUnique({ where: { id } })
          ?? await tx.operation.create({ data: { id, providerId } });
        if (operation.providerId !== providerId) return 'provider_mismatch';
        await tx.operationVersion.create({
          data: { operationId: id, version: definition.version, definition: definition as unknown as Prisma.InputJsonValue },
        });
        await auditAdmin(tx, 'operation.version_created', request, `${id}@${definition.version}`);
        return 'created';
      });
      if (outcome !== 'created') return conflict(request, reply, outcome, 'The operation belongs to another provider');
      return reply.code(201).send({ ...definition, status: 'draft' });
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'P2002') throw error;
      return conflict(request, reply, 'version_exists', 'This version already exists');
    }
  });

  app.put<{ Params: VersionParams }>('/operations/:operationId/versions/:version', {
    bodyLimit: BODY_LIMIT, schema: { params },
  }, async (request, reply) => {
    const { errors, definition } = readManifest(request.body);
    if (!definition) return problem(request, reply, 422, 'invalid_definition', 'Invalid operation manifest', errors);
    const target = request.params;
    const outcome = await prisma.$transaction(async (tx) => {
      await lockOperation(tx, target.operationId);
      const existing = await findVersion(tx, target);
      if (!existing) return 'missing';
      if (existing.status !== 'draft') return 'not_draft';
      const { providerId } = existing.definition as unknown as OperationDefinition;
      if (definition.id !== target.operationId || definition.version !== target.version || definition.providerId !== providerId) {
        return 'identity_mismatch';
      }
      // A test runs what was submitted: the draft is frozen until it ends.
      if (await tx.job.count({
        where: { operationId: target.operationId, operationVersion: target.version, state: { notIn: FINISHED_JOB } },
      }) > 0) return 'draft_in_use';
      await tx.operationVersion.update({
        where: { operationId_version: target }, data: { definition: definition as unknown as Prisma.InputJsonValue },
      });
      await auditAdmin(tx, 'operation.version_updated', request, `${target.operationId}@${target.version}`);
      return 'updated';
    });
    if (outcome === 'missing') return notFound(request, reply);
    if (outcome === 'not_draft') return conflict(request, reply, outcome, 'Only a draft can be changed: create a new version');
    if (outcome === 'draft_in_use') return conflict(request, reply, outcome, 'A test of this draft is not finished: wait for it or cancel it');
    if (outcome === 'identity_mismatch') return conflict(request, reply, outcome, 'Id, provider and version cannot change');
    return { ...definition, status: 'draft' };
  });

  app.post<{ Params: VersionParams }>('/operations/:operationId/versions/:version/publish', {
    schema: { params },
  }, async (request, reply) => {
    const target = request.params;
    const outcome = await prisma.$transaction(async (tx) => {
      await lockOperation(tx, target.operationId);
      const existing = await findVersion(tx, target);
      if (!existing) return null;
      // Checked again: the rules may have become stricter since the import.
      const stored = existing.definition as { providerId?: unknown };
      const errors = [...checkDefinition({ ...stored, status: existing.status }), ...testProviderErrors(stored)];
      if (errors.length === 0 && existing.status !== 'published') {
        await tx.operationVersion.update({ where: { operationId_version: target }, data: { status: 'published' } });
        await auditAdmin(tx, 'operation.version_published', request, `${target.operationId}@${target.version}`);
      }
      return errors;
    });
    if (!outcome) return notFound(request, reply);
    if (outcome.length > 0) return problem(request, reply, 422, 'invalid_definition', 'Invalid operation manifest', outcome);
    return reply.code(204).send();
  });

  app.post<{ Params: VersionParams }>('/operations/:operationId/versions/:version/disable', {
    schema: { params },
  }, async (request, reply) => {
    const target = request.params;
    const outcome = await prisma.$transaction(async (tx) => {
      await lockOperation(tx, target.operationId);
      const existing = await findVersion(tx, target);
      if (!existing) return 'missing';
      if (existing.status === 'draft') return 'draft';
      if (existing.status === 'published') {
        // A disabled version cannot stay the default.
        await tx.operation.updateMany({
          where: { id: target.operationId, defaultVersion: target.version }, data: { defaultVersion: null },
        });
        await tx.operationVersion.update({ where: { operationId_version: target }, data: { status: 'disabled' } });
        await auditAdmin(tx, 'operation.version_disabled', request, `${target.operationId}@${target.version}`);
      }
      return 'disabled';
    });
    if (outcome === 'missing') return notFound(request, reply);
    if (outcome === 'draft') return conflict(request, reply, 'not_published', 'A draft is not available to clients');
    return reply.code(204).send();
  });

  app.patch<{ Params: { operationId: string }; Body: { enabled?: boolean; defaultVersion?: string | null } }>('/operations/:operationId', {
    schema: {
      params,
      body: {
        type: 'object', additionalProperties: false, minProperties: 1,
        properties: { enabled: { type: 'boolean' }, defaultVersion: { type: ['string', 'null'], maxLength: 64 } },
      },
    },
  }, async (request, reply) => {
    const { operationId: id } = request.params;
    const { defaultVersion } = request.body;
    const outcome = await prisma.$transaction(async (tx) => {
      await lockOperation(tx, id);
      if (!await tx.operation.findUnique({ where: { id }, select: { id: true } })) return 'missing';
      if (typeof defaultVersion === 'string'
          && (await findVersion(tx, { operationId: id, version: defaultVersion }))?.status !== 'published') {
        return 'not_published';
      }
      const operation = await tx.operation.update({ where: { id }, data: request.body });
      await auditAdmin(tx, 'operation.updated', request, id);
      return operation;
    });
    if (outcome === 'missing') return notFound(request, reply);
    if (outcome === 'not_published') return conflict(request, reply, outcome, 'The default must be a published version');
    return outcome;
  });
};
