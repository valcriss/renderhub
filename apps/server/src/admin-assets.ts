// The files of every application, seen by the administrator (decision P08): browse,
// import, preview, download and delete, under the same rules as for clients.
import { createHash, randomUUID } from 'node:crypto';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { AssetState, type Application, type Prisma, type PrismaClient } from '@prisma/client';
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { JobFiles } from './admin-jobs.js';
import {
  AssetInUse, assetView, completeUpload, deleteAsset, downloadLink, isPreviewable, stagingKey, UploadRejected,
} from './assets.js';
import { auditAdmin } from './audit.js';
import { ACCEPTED_TYPES } from './media-types.js';
import { problem } from './problem.js';

/** A file of the console goes through the server, held in memory: it stays small. */
export const CONSOLE_MAX_BYTES = 64 * 1024 ** 2;
const uuid = { type: 'string', format: 'uuid' } as const;
const params = { type: 'object', properties: { assetId: uuid } } as const;
const fileQuery = {
  name: { type: 'string', minLength: 1, maxLength: 255, pattern: '^[^\\u0000-\\u001f\\u007f]*$' },
  contentType: { type: 'string', enum: ACCEPTED_TYPES },
} as const;
const MEDIA = ['image', 'audio', 'video'] as const;
const notFound = (request: FastifyRequest, reply: FastifyReply) => problem(request, reply, 404, 'not_found', 'Not found');

export type FileQuery = { name: string; contentType: string };

/** Lets the routes of a scope receive the bytes of a file. */
export const acceptFiles = (app: FastifyInstance) =>
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));

export const uploadSchema = (extra: Record<string, object> = {}) => ({
  querystring: { type: 'object', required: ['name', 'contentType'], properties: { ...fileQuery, ...extra } },
});

/** Stores a file sent by the console for an application, with the checks made on a client's file. */
export async function receiveFile(
  prisma: PrismaClient, files: JobFiles, application: Application, request: FastifyRequest, reply: FastifyReply,
) {
  const content = request.body;
  if (!Buffer.isBuffer(content) || content.length === 0) return problem(request, reply, 422, 'invalid_asset', 'The file is empty');
  const { storage } = files;
  if (!storage) return problem(request, reply, 503, 'storage_unavailable', 'File storage is not configured');
  if (!application.enabled) return problem(request, reply, 409, 'application_disabled', 'This application is disabled');
  const { name, contentType } = request.query as FileQuery;
  const id = randomUUID();
  const asset = await prisma.asset.create({
    data: {
      id, applicationId: application.id, objectKey: `assets/${id}`, name, contentType,
      sizeBytes: BigInt(content.length), sha256: createHash('sha256').update(content).digest('hex'),
    },
  });
  await storage.s3.send(new PutObjectCommand({ Bucket: storage.bucket, Key: stagingKey(id), Body: content, ContentType: contentType }));
  try {
    const completed = await completeUpload(prisma, storage, asset);
    if (!completed) return problem(request, reply, 409, 'upload_missing', 'The upload was abandoned');
    await auditAdmin(prisma, 'asset.imported', request, completed.id);
    return reply.code(201).send(assetView(completed));
  } catch (error) {
    if (!(error instanceof UploadRejected)) throw error;
    return problem(request, reply, 422, error.code, error.message);
  }
}

type List = {
  Querystring: {
    applicationId?: string; kind?: (typeof MEDIA)[number] | 'other'; q?: string;
    state?: 'ready' | 'staging' | 'deleted'; cursor?: string; limit?: number;
  };
};

/** Must be registered inside the administration scope, which authenticates every route. */
export const adminAssets: FastifyPluginAsync<{ prisma: PrismaClient; files: JobFiles }> = async (app, { prisma, files }) => {
  acceptFiles(app);

  app.get<List>('/assets', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          applicationId: uuid, kind: { type: 'string', enum: [...MEDIA, 'other'] }, q: { type: 'string', maxLength: 255 },
          state: { type: 'string', enum: ['ready', 'staging', 'deleted'], default: 'ready' },
          cursor: uuid, limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
        },
      },
    },
  }, async (request, reply) => {
    const { applicationId, kind, q, state = 'ready', cursor, limit = 50 } = request.query;
    if (cursor && !await prisma.asset.findUnique({ where: { id: cursor }, select: { id: true } })) {
      return problem(request, reply, 400, 'invalid_cursor', 'Unknown cursor');
    }
    const media: Prisma.AssetWhereInput[] = MEDIA.map((type) => ({ contentType: { startsWith: `${type}/` } }));
    const found = await prisma.asset.findMany({
      where: {
        // A tombstone waiting for its purge counts as deleted.
        state: { in: state === 'deleted' ? [AssetState.deleting, AssetState.deleted] : [state] },
        ...(applicationId && { applicationId }),
        ...(q && { name: { contains: q, mode: 'insensitive' } }),
        ...(kind && (kind === 'other' ? { NOT: { OR: media } } : { contentType: { startsWith: `${kind}/` } })),
      },
      include: { application: { select: { name: true } }, _count: { select: { inputOf: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    });
    const page = found.slice(0, limit);
    return {
      items: page.map((asset) => ({
        ...assetView(asset), applicationId: asset.applicationId, application: asset.application.name,
        // A file a job names cannot be deleted.
        inUse: asset._count.inputOf > 0,
      })),
      nextCursor: found.length > limit ? page.at(-1)!.id : null,
    };
  });

  app.post<{ Querystring: FileQuery & { applicationId: string } }>('/assets', {
    bodyLimit: CONSOLE_MAX_BYTES,
    schema: { querystring: { ...uploadSchema({ applicationId: uuid }).querystring, required: ['name', 'contentType', 'applicationId'] } },
  }, async (request, reply) => {
    const application = await prisma.application.findUnique({ where: { id: request.query.applicationId } });
    return application ? receiveFile(prisma, files, application, request, reply) : notFound(request, reply);
  });

  app.get<{ Params: { assetId: string }; Querystring: { disposition?: 'attachment' | 'inline' } }>('/assets/:assetId/download', {
    schema: { params, querystring: { type: 'object', properties: { disposition: { type: 'string', enum: ['attachment', 'inline'] } } } },
  }, async (request, reply) => {
    const asset = await prisma.asset.findUnique({ where: { id: request.params.assetId } });
    if (asset?.state !== 'ready') return notFound(request, reply);
    const inline = request.query.disposition === 'inline';
    if (inline && !isPreviewable(asset.contentType)) {
      return problem(request, reply, 422, 'not_previewable', 'Only images, audio and video can be previewed');
    }
    const { storage } = files;
    if (!storage?.signer) return problem(request, reply, 503, 'storage_not_public', 'File transfer is not configured on this server');
    reply.header('cache-control', 'no-store');
    await auditAdmin(prisma, 'asset.link_created', request, asset.id);
    return downloadLink({ ...storage, signer: storage.signer }, asset, inline);
  });

  app.delete<{ Params: { assetId: string } }>('/assets/:assetId', { schema: { params } }, async (request, reply) => {
    const { assetId } = request.params;
    const asset = await prisma.asset.findUnique({ where: { id: assetId }, select: { applicationId: true } });
    if (!asset) return notFound(request, reply);
    try {
      const deleted = await deleteAsset(prisma, asset.applicationId, assetId,
        (tx) => auditAdmin(tx, 'asset.deleted', request, assetId));
      return deleted ? reply.code(204).send() : notFound(request, reply);
    } catch (error) {
      if (!(error instanceof AssetInUse)) throw error;
      return problem(request, reply, 409, 'asset_in_use', 'A job uses this asset');
    }
  });
};
