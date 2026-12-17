import type { CatalogManifest, Prisma, PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { auditAdmin } from './audit.js';
import { checkManifest, type CatalogKind, type ModelManifest } from './catalog-contract.js';
import { lockCatalog } from './catalog.js';
import type { FieldError } from './operation-contract.js';
import { problem } from './problem.js';
import { testProviderErrors } from './test-provider.js';

const BODY_LIMIT = 256 * 1024;
const params = {
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 128, pattern: '^[A-Za-z0-9._:-]+$' },
    version: { type: 'string', maxLength: 64, pattern: '^[A-Za-z0-9.-]+$' },
  },
} as const;
type Target = { id: string; version: string };

const notFound = (request: FastifyRequest, reply: FastifyReply) => problem(request, reply, 404, 'not_found', 'Not found');
const conflict = (request: FastifyRequest, reply: FastifyReply, code: string, title: string) =>
  problem(request, reply, 409, code, title);
const invalid = (request: FastifyRequest, reply: FastifyReply, errors: FieldError[]) =>
  problem(request, reply, 422, 'invalid_manifest', 'Invalid manifest', errors);

// A provider says whether it is approved, a model carries a status: both live in one column.
const statusField = (kind: CatalogKind, status: CatalogManifest['status']) =>
  (kind === 'provider' ? { approved: status === 'approved', status } : { status });
const view = (row: CatalogManifest) => ({ ...(row.definition as object), ...statusField(row.kind, row.status) });

/** The stored definition is the manifest without its status. */
function readManifest(kind: CatalogKind, body: unknown) {
  const errors = checkManifest(kind, body);
  if (errors.length === 0) errors.push(...testProviderErrors(body as Record<string, unknown>));
  if (errors.length > 0) return { errors, definition: null };
  const definition: Record<string, unknown> = { ...(body as Record<string, unknown>) };
  delete definition.status;
  delete definition.approved;
  const id = String(kind === 'provider' ? definition.providerId : definition.id);
  return { errors, definition, id, version: String(definition.version) };
}

/** What a manifest needs from the catalogue before it can be approved. */
async function missingDependencies(tx: Prisma.TransactionClient, row: CatalogManifest): Promise<FieldError[]> {
  if (row.kind !== 'model') return [];
  const model = row.definition as unknown as ModelManifest;
  const errors: FieldError[] = [];
  if (!await tx.catalogManifest.findFirst({ where: { kind: 'provider', id: model.providerId, status: 'approved' } })) {
    errors.push({ path: '/providerId', message: 'has no approved version' });
  }
  for (const [index, { modelId, version }] of (model.dependencies ?? []).entries()) {
    const found = await tx.catalogManifest.findUnique({ where: { kind_id_version: { kind: 'model', id: modelId, version } } });
    if (found?.status !== 'approved') errors.push({ path: `/dependencies/${index}`, message: 'is not an approved model' });
  }
  return errors;
}

/** Must be registered inside the administration scope, which authenticates every route. */
export const adminCatalog: FastifyPluginAsync<{ prisma: PrismaClient }> = async (app, { prisma }) => {
  for (const kind of ['provider', 'model'] as const) {
    const base = `/${kind}s`;
    const item = `${base}/:id/versions/:version`;
    const find = (tx: Prisma.TransactionClient, { id, version }: Target) =>
      tx.catalogManifest.findUnique({ where: { kind_id_version: { kind, id, version } } });
    const audit = (tx: Prisma.TransactionClient, type: string, request: FastifyRequest, { id, version }: Target) =>
      auditAdmin(tx, type, request, `${kind}:${id}@${version}`.slice(0, 200));

    app.get(base, async () => ({
      items: (await prisma.catalogManifest.findMany({ where: { kind }, orderBy: [{ id: 'asc' }, { createdAt: 'asc' }] }))
        .map(({ id, version, status, createdAt, approvedAt }) => ({ id, version, status, createdAt, approvedAt })),
    }));

    app.get<{ Params: Target }>(item, { schema: { params } }, async (request, reply) => {
      const row = await find(prisma, request.params);
      return row ? view(row) : notFound(request, reply);
    });

    app.post(base, { bodyLimit: BODY_LIMIT }, async (request, reply) => {
      const read = readManifest(kind, request.body);
      if (!read.definition) return invalid(request, reply, read.errors);
      const { id, version, definition } = read;
      try {
        const row = await prisma.$transaction(async (tx) => {
          const created = await tx.catalogManifest.create({
            data: { kind, id, version, definition: definition as Prisma.InputJsonValue },
          });
          await audit(tx, 'catalog.manifest_created', request, created);
          return created;
        });
        return reply.code(201).send(view(row));
      } catch (error) {
        if ((error as { code?: unknown }).code !== 'P2002') throw error;
        return conflict(request, reply, 'version_exists', 'This version already exists');
      }
    });

    app.put<{ Params: Target }>(item, { bodyLimit: BODY_LIMIT, schema: { params } }, async (request, reply) => {
      const read = readManifest(kind, request.body);
      if (!read.definition) return invalid(request, reply, read.errors);
      const target = request.params;
      const outcome = await prisma.$transaction(async (tx) => {
        await lockCatalog(tx);
        const existing = await find(tx, target);
        if (!existing) return 'missing';
        if (existing.status !== 'draft') return 'not_draft';
        if (read.id !== target.id || read.version !== target.version) return 'identity_mismatch';
        const row = await tx.catalogManifest.update({
          where: { kind_id_version: { kind, ...target } }, data: { definition: read.definition as Prisma.InputJsonValue },
        });
        await audit(tx, 'catalog.manifest_updated', request, target);
        return row;
      });
      if (outcome === 'missing') return notFound(request, reply);
      if (outcome === 'not_draft') return conflict(request, reply, outcome, 'Only a draft can be changed: create a new version');
      if (outcome === 'identity_mismatch') return conflict(request, reply, outcome, 'Id and version cannot change');
      return view(outcome);
    });

    app.post<{ Params: Target; Body: { licenseAccepted: boolean } }>(`${item}/publish`, {
      schema: {
        params,
        body: {
          type: 'object', additionalProperties: false, required: ['licenseAccepted'],
          properties: { licenseAccepted: { type: 'boolean' } },
        },
      },
    }, async (request, reply) => {
      // The administrator operates the workers: nothing is downloaded before this acceptance (ADR 0002).
      if (request.body.licenseAccepted !== true) {
        return problem(request, reply, 422, 'license_not_accepted', 'The licence must be accepted to publish');
      }
      const target = request.params;
      const outcome = await prisma.$transaction(async (tx) => {
        await lockCatalog(tx);
        const existing = await find(tx, target);
        if (!existing) return 'missing';
        if (existing.status === 'deprecated') return 'deprecated';
        if (existing.status === 'approved') return [];
        // Checked again: the approved sources may have changed since the import.
        const draft = { ...(existing.definition as object), ...(kind === 'provider' ? { approved: false } : { status: 'draft' }) };
        const errors = [
          ...checkManifest(kind, draft), ...testProviderErrors(draft as Record<string, unknown>), ...await missingDependencies(tx, existing),
        ];
        if (errors.length > 0) return errors;
        await tx.catalogManifest.update({
          where: { kind_id_version: { kind, ...target } }, data: { status: 'approved', approvedAt: new Date() },
        });
        // Records who accepted which licence.
        await audit(tx, 'catalog.published_license_accepted', request, target);
        return [];
      });
      if (outcome === 'missing') return notFound(request, reply);
      if (outcome === 'deprecated') return conflict(request, reply, outcome, 'A deprecated version cannot come back');
      if (outcome.length > 0) return invalid(request, reply, outcome);
      return reply.code(204).send();
    });

    app.post<{ Params: Target }>(`${item}/deprecate`, { schema: { params } }, async (request, reply) => {
      const target = request.params;
      const outcome = await prisma.$transaction(async (tx) => {
        await lockCatalog(tx);
        const existing = await find(tx, target);
        if (!existing) return 'missing';
        if (existing.status === 'draft') return 'not_published';
        if (existing.status === 'approved') {
          await tx.catalogManifest.update({ where: { kind_id_version: { kind, ...target } }, data: { status: 'deprecated' } });
          await audit(tx, 'catalog.deprecated', request, target);
        }
        return 'deprecated';
      });
      if (outcome === 'missing') return notFound(request, reply);
      if (outcome === 'not_published') return conflict(request, reply, outcome, 'A draft was never available');
      return reply.code(204).send();
    });
  }
};

