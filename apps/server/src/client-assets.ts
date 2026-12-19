import type { PrismaClient } from '@prisma/client';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import {
  AssetInUse, assetView, completeUpload, deleteAsset, downloadLink, isPreviewable, startUpload, UploadRejected,   type AssetStorage,
} from './assets.js';
import { ACCEPTED_TYPES } from './media-types.js';
import { findOwnedAsset, findOwnedJob } from './ownership.js';
import { problem } from './problem.js';

type NewFile = { name: string; contentType: string; sizeBytes: number; sha256: string };

// Compiled here: Fastify's own validation would drop unknown fields and convert types.
const validFile = new Ajv2020({ allErrors: true }).compile<NewFile>({
  type: 'object', additionalProperties: false, required: ['name', 'contentType', 'sizeBytes', 'sha256'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 255, pattern: '^[^\\u0000-\\u001f\\u007f]*$' },
    contentType: { type: 'string', enum: ACCEPTED_TYPES },
    sizeBytes: { type: 'integer', minimum: 1 },
    sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
  },
});

const notFound = (request: FastifyRequest, reply: FastifyReply) => problem(request, reply, 404, 'not_found', 'Not found');

/** Must be registered inside the client scope, which authenticates every route. */
export const clientAssets: FastifyPluginAsync<{ prisma: PrismaClient; storage: AssetStorage; maxBytes: number }> =
  async (app, { prisma, storage, maxBytes }) => {
    app.post('/assets/uploads', { bodyLimit: 4096 }, async (request, reply) => {
      const { signer } = storage;
      if (!signer) return problem(request, reply, 503, 'storage_not_public', 'File transfer is not configured on this server');
      const file = request.body;
      if (!validFile(file) || !file.name.isWellFormed()) {
        const errors = (validFile.errors ?? []).map((error) => ({ path: error.instancePath, message: error.message ?? 'is invalid' }));
        return problem(request, reply, 422, 'invalid_asset', 'The file description does not match the contract', errors);
      }
      if (file.sizeBytes > maxBytes) return problem(request, reply, 413, 'too_large', 'The file exceeds the size limit');
      return reply.code(201).send(await startUpload(prisma, { ...storage, signer }, request.client!.applicationId, file));
    });

    app.post<{ Params: { uploadId: string } }>('/assets/uploads/:uploadId/complete', async (request, reply) => {
      const asset = await findOwnedAsset(prisma, request.client!.applicationId, request.params.uploadId);
      // The files of workers are completed with their attempt, never by a client.
      if (!asset || asset.originJobId) return notFound(request, reply);
      try {
        const completed = await completeUpload(prisma, storage, asset);
        return completed ? assetView(completed) : notFound(request, reply);
      } catch (error) {
        if (!(error instanceof UploadRejected)) throw error;
        return problem(request, reply, error.code === 'upload_missing' ? 409 : 422, error.code, error.message);
      }
    });

    app.get<{ Querystring: { cursor?: string; limit?: number; contentType?: string; originJobId?: string } }>('/assets', {
      schema: {
        querystring: {
          type: 'object',
          properties: {
            cursor: { type: 'string', maxLength: 36 },
            limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
            contentType: { type: 'string', maxLength: 127 },
            originJobId: { type: 'string', maxLength: 36 },
          },
        },
      },
    }, async (request, reply) => {
      const { applicationId } = request.client!;
      const { cursor, limit = 50, contentType, originJobId } = request.query;
      if (cursor && !await findOwnedAsset(prisma, applicationId, cursor)) {
        return problem(request, reply, 400, 'invalid_cursor', 'Unknown cursor');
      }
      // A job of another application gives the same empty list as an unknown one.
      if (originJobId && !await findOwnedJob(prisma, applicationId, originJobId)) return { items: [], nextCursor: null };
      const found = await prisma.asset.findMany({
        where: { applicationId, state: 'ready', ...(contentType && { contentType }), ...(originJobId && { originJobId }) },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      });
      const page = found.slice(0, limit);
      return { items: page.map(assetView), nextCursor: found.length > limit ? page.at(-1)!.id : null };
    });

    app.get<{ Params: { assetId: string } }>('/assets/:assetId', async (request, reply) => {
      const asset = await findOwnedAsset(prisma, request.client!.applicationId, request.params.assetId);
      // An output only exists for its application once its job has committed it.
      const visible = asset && asset.state !== 'deleted' && asset.state !== 'deleting' && !(asset.originJobId && asset.state !== 'ready');
      return visible ? assetView(asset) : notFound(request, reply);
    });
    // Preview and download are the same link: the disposition decides whether the page may show the file.
    app.get<{ Params: { assetId: string }; Querystring: { disposition?: 'attachment' | 'inline' } }>('/assets/:assetId/download', {
      schema: { querystring: { type: 'object', properties: { disposition: { type: 'string', enum: ['attachment', 'inline'] } } } },
    }, async (request, reply) => {
      const { signer } = storage;
      const asset = await findOwnedAsset(prisma, request.client!.applicationId, request.params.assetId);
      if (asset?.state !== 'ready') return notFound(request, reply);
      const inline = request.query.disposition === 'inline';
      if (inline && !isPreviewable(asset.contentType)) {
        return problem(request, reply, 422, 'not_previewable', 'Only images, audio and video can be previewed');
      }
      if (!signer) return problem(request, reply, 503, 'storage_not_public', 'File transfer is not configured on this server');
      reply.header('cache-control', 'no-store');
      return downloadLink({ ...storage, signer }, asset, inline);
    });

    app.delete<{ Params: { assetId: string } }>('/assets/:assetId', async (request, reply) => {
      try {
        const deleted = await deleteAsset(prisma, request.client!.applicationId, request.params.assetId);
        return deleted ? reply.code(204).send() : notFound(request, reply);
      } catch (error) {
        if (!(error instanceof AssetInUse)) throw error;
        return problem(request, reply, 409, 'asset_in_use', 'A job uses this asset');
      }
    });
  };
