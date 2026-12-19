// The Playground: the administrator submits jobs through the same catalogue, queue
// and validation as any client, for one internal application (decision P08).
import { createHash, randomUUID } from 'node:crypto';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { JobFiles } from './admin-jobs.js';
import { assetView, completeUpload, stagingKey, UploadRejected } from './assets.js';
import { auditAdmin } from './audit.js';
import { describeJobs, IdempotencyConflict, submitJob } from './jobs.js';
import { ACCEPTED_TYPES } from './media-types.js';
import type { OperationDefinition } from './operation-contract.js';
import { RequestRejected } from './operations.js';
import { problem } from './problem.js';

/** A file of the console goes through the server, held in memory: it stays small. */
export const PLAYGROUND_MAX_BYTES = 64 * 1024 ** 2;
const KEY = /^[\x21-\x7e]{1,255}$/;

/** The internal application, created at its first use. */
export async function playgroundApplication(prisma: PrismaClient) {
  const existing = () => prisma.application.findFirst({ where: { internal: true } });
  const found = await existing();
  if (found) return found;
  // The name may already belong to an application of the administrator.
  const taken = await prisma.application.findUnique({ where: { name: 'Playground' }, select: { id: true } });
  try {
    return await prisma.application.create({ data: { name: taken ? `Playground ${randomUUID().slice(0, 8)}` : 'Playground', internal: true } });
  } catch (error) {
    const winner = (error as { code?: unknown }).code === 'P2002' ? await existing() : null;
    if (winner) return winner;
    throw error;
  }
}

/** Must be registered inside the administration scope, which authenticates every route. */
export const adminPlayground: FastifyPluginAsync<{ prisma: PrismaClient; files: JobFiles }> = async (app, { prisma, files }) => {
  const disabled = (request: FastifyRequest, reply: FastifyReply) =>
    problem(request, reply, 409, 'application_disabled', 'The Playground application is disabled');

  /** What can be run now, with what a form needs. Never the workflow. */
  app.get('/playground/operations', async () => {
    const operations = await prisma.operation.findMany({
      where: { enabled: true, versions: { some: { status: 'published' } } },
      orderBy: { id: 'asc' },
      include: { versions: { where: { status: 'published' }, orderBy: { createdAt: 'desc' } } },
    });
    return {
      items: operations.map((operation) => ({
        id: operation.id,
        defaultVersion: operation.defaultVersion,
        versions: operation.versions.map((version) => {
          const { displayName, description, parameterSchema, inputs, outputs } = version.definition as unknown as OperationDefinition;
          return { version: version.version, displayName, description: description ?? null, parameterSchema, inputs, outputs };
        }),
      })),
    };
  });

  app.get('/playground/assets', async () => {
    const { id } = await playgroundApplication(prisma);
    const assets = await prisma.asset.findMany({
      where: { applicationId: id, state: 'ready' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200,
    });
    return { items: assets.map(assetView) };
  });

  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));

  app.post<{ Querystring: { name: string; contentType: string } }>('/playground/assets', {
    bodyLimit: PLAYGROUND_MAX_BYTES,
    schema: {
      querystring: {
        type: 'object', required: ['name', 'contentType'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 255, pattern: '^[^\\u0000-\\u001f\\u007f]*$' },
          contentType: { type: 'string', enum: ACCEPTED_TYPES },
        },
      },
    },
  }, async (request, reply) => {
    const content = request.body;
    if (!Buffer.isBuffer(content) || content.length === 0) return problem(request, reply, 422, 'invalid_asset', 'The file is empty');
    const storage = files.storage;
    if (!storage) return problem(request, reply, 503, 'storage_unavailable', 'File storage is not configured');
    const application = await playgroundApplication(prisma);
    if (!application.enabled) return disabled(request, reply);
    const { name, contentType } = request.query;
    const id = randomUUID();
    const asset = await prisma.asset.create({
      data: {
        id, applicationId: application.id, objectKey: `assets/${id}`, name, contentType,
        sizeBytes: BigInt(content.length), sha256: createHash('sha256').update(content).digest('hex'),
      },
    });
    await storage.s3.send(new PutObjectCommand({ Bucket: storage.bucket, Key: stagingKey(id), Body: content, ContentType: contentType }));
    try {
      // The same checks as for a client: declared type against the first bytes.
      const completed = await completeUpload(prisma, storage, asset);
      if (!completed) return problem(request, reply, 409, 'upload_missing', 'The upload was abandoned');
      await auditAdmin(prisma, 'playground.asset_uploaded', request, completed.id);
      return reply.code(201).send(assetView(completed));
    } catch (error) {
      if (!(error instanceof UploadRejected)) throw error;
      return problem(request, reply, 422, error.code, error.message);
    }
  });

  // No body schema, as for clients: unknown fields must be refused, not dropped.
  app.post('/playground/jobs', { bodyLimit: 256 * 1024 }, async (request, reply) => {
    const key = request.headers['idempotency-key'];
    if (key !== undefined && (typeof key !== 'string' || !KEY.test(key))) {
      return problem(request, reply, 400, 'invalid_idempotency_key', 'Idempotency-Key must be 1 to 255 visible ASCII characters');
    }
    const application = await playgroundApplication(prisma);
    if (!application.enabled) return disabled(request, reply);
    try {
      const job = await submitJob(prisma, application.id, request.body, key, files.read);
      await auditAdmin(prisma, 'playground.job_submitted', request, job.id);
      return reply.code(202).send((await describeJobs(prisma, [job]))[0]);
    } catch (error) {
      if (error instanceof IdempotencyConflict) return problem(request, reply, 409, 'idempotency_conflict', 'This Idempotency-Key was used for another request');
      if (error instanceof RequestRejected) return problem(request, reply, 422, error.code, error.message, error.fieldErrors);
      throw error;
    }
  });
};
