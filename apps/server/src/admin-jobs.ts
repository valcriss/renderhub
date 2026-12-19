import { JobState, type Job, type PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { downloadLink, isPreviewable, type AssetStorage } from './assets.js';
import { auditAdmin } from './audit.js';
import { cancelJob, describeJobs, IdempotencyConflict, retryJob, WrongJobState } from './jobs.js';
import { RequestRejected, type ReadObject } from './operations.js';
import { problem } from './problem.js';
import { queueState } from './queue.js';

export type JobFiles = { storage?: AssetStorage; read?: ReadObject };

const QUEUE_LIMIT = 200;
const uuid = { type: 'string', format: 'uuid' } as const;
const params = { type: 'object', properties: { jobId: uuid, assetId: uuid } } as const;
const KEY = /^[\x21-\x7e]{1,255}$/;
const notFound = (request: FastifyRequest, reply: FastifyReply) => problem(request, reply, 404, 'not_found', 'Not found');

type Target = { Params: { jobId: string } };
type History = { Querystring: { cursor?: string; limit?: number; status?: JobState; applicationId?: string; operationId?: string } };

/** Must be registered inside the administration scope, which authenticates every route. */
export const adminJobs: FastifyPluginAsync<{ prisma: PrismaClient; files: JobFiles }> = async (app, { prisma, files }) => {
  /** The public status of jobs, with the name of their application. Never their parameters. */
  const summaries = async (jobs: Job[]) => {
    const applications = await prisma.application.findMany({
      where: { id: { in: jobs.map((job) => job.applicationId) } }, select: { id: true, name: true },
    });
    const described = await describeJobs(prisma, jobs);
    return described.map((status, index) => {
      const { id: applicationId, name } = applications.find((item) => item.id === jobs[index]!.applicationId)!;
      return { ...status, applicationId, application: name };
    });
  };

  app.get('/queue', async () => {
    const [state, total, queued, active] = await Promise.all([
      queueState(prisma),
      prisma.job.count({ where: { state: 'queued' } }),
      prisma.job.findMany({ where: { state: 'queued' }, orderBy: { sequence: 'asc' }, take: QUEUE_LIMIT }),
      prisma.job.findMany({
        where: { state: { in: ['assigned', 'running', 'uploading', 'recovering', 'retrying'] } }, orderBy: { sequence: 'asc' },
      }),
    ]);
    return {
      paused: state.paused, blocked: state.blocked, reason: state.reason, total,
      queued: await summaries(queued), active: await summaries(active),
    };
  });

  app.get<History>('/jobs', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          cursor: uuid, limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
          status: { enum: Object.values(JobState) }, applicationId: uuid, operationId: { type: 'string', maxLength: 128 },
        },
      },
    },
  }, async (request, reply) => {
    const { cursor, limit = 50, status, applicationId, operationId } = request.query;
    if (cursor && !await prisma.job.findUnique({ where: { id: cursor }, select: { id: true } })) {
      return problem(request, reply, 400, 'invalid_cursor', 'Unknown cursor');
    }
    const found = await prisma.job.findMany({
      where: { ...(status && { state: status }), ...(applicationId && { applicationId }), ...(operationId && { operationId }) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    });
    const page = found.slice(0, limit);
    return { items: await summaries(page), nextCursor: found.length > limit ? page.at(-1)!.id : null };
  });

  app.get<Target>('/jobs/:jobId', { schema: { params } }, async (request, reply) => {
    const job = await prisma.job.findUnique({
      where: { id: request.params.jobId },
      include: {
        inputs: { include: { asset: true }, orderBy: [{ name: 'asc' }, { position: 'asc' }] },
        attempts: { include: { worker: { select: { label: true } } }, orderBy: { ordinal: 'asc' } },
        retries: { select: { id: true }, orderBy: { createdAt: 'asc' } },
      },
    });
    if (!job) return notFound(request, reply);
    const [summary] = await summaries([job]);
    return {
      ...summary,
      completedAt: job.completedAt?.toISOString() ?? null,
      parameters: job.parameters,
      inputs: job.inputs.map(({ name, asset }) => ({
        name, assetId: asset.id, fileName: asset.name, contentType: asset.contentType,
        sizeBytes: Number(asset.sizeBytes), state: asset.state,
      })),
      // Nothing of the lease: its hash stays in the database.
      attempts: job.attempts.map((attempt) => ({
        ordinal: attempt.ordinal, worker: attempt.worker.label, status: attempt.status, errorCode: attempt.errorCode,
        startedAt: attempt.startedAt.toISOString(), endedAt: attempt.endedAt?.toISOString() ?? null,
      })),
      retries: job.retries.map((retry) => retry.id),
    };
  });

  /** A short-lived link to an input or a committed output of this job. */
  app.get<{ Params: { jobId: string; assetId: string }; Querystring: { disposition?: 'attachment' | 'inline' } }>(
    '/jobs/:jobId/assets/:assetId/download', {
      schema: { params, querystring: { type: 'object', properties: { disposition: { enum: ['attachment', 'inline'] } } } },
    }, async (request, reply) => {
      const { jobId, assetId } = request.params;
      const asset = await prisma.asset.findFirst({
        where: { id: assetId, state: 'ready', OR: [{ inputOf: { some: { jobId } } }, { outputOf: { is: { jobId } } }] },
      });
      if (!asset) return notFound(request, reply);
      const inline = request.query.disposition === 'inline';
      if (inline && !isPreviewable(asset.contentType)) {
        return problem(request, reply, 422, 'not_previewable', 'Only images, audio and video can be previewed');
      }
      const signer = files.storage?.signer;
      if (!signer) return problem(request, reply, 503, 'storage_not_public', 'File transfer is not configured on this server');
      await auditAdmin(prisma, 'asset.link_created', request, asset.id);
      return downloadLink({ ...files.storage!, signer }, asset, inline);
    });

  app.post<Target>('/jobs/:jobId/cancel', { schema: { params } }, async (request, reply) => {
    const job = await prisma.job.findUnique({ where: { id: request.params.jobId } });
    if (!job) return notFound(request, reply);
    try {
      const cancelled = await cancelJob(prisma, job.applicationId, job.id,
        (tx) => auditAdmin(tx, 'job.cancel_requested', request, job.id));
      return reply.code(202).send((await summaries([cancelled!]))[0]);
    } catch (error) {
      if (error instanceof WrongJobState) return problem(request, reply, 409, 'wrong_job_state', 'The state of the job does not allow this');
      throw error;
    }
  });

  app.post<Target>('/jobs/:jobId/retry', { schema: { params } }, async (request, reply) => {
    const key = request.headers['idempotency-key'];
    if (key !== undefined && (typeof key !== 'string' || !KEY.test(key))) {
      return problem(request, reply, 400, 'invalid_idempotency_key', 'Idempotency-Key must be 1 to 255 visible ASCII characters');
    }
    const job = await prisma.job.findUnique({ where: { id: request.params.jobId }, include: { application: true } });
    if (!job) return notFound(request, reply);
    // A disabled application gets no new work, whoever asks.
    if (!job.application.enabled) return problem(request, reply, 409, 'application_disabled', 'The application is disabled');
    try {
      const retried = await retryJob(prisma, job.applicationId, job.id, key, files.read,
        (tx) => auditAdmin(tx, 'job.retried', request, job.id));
      return reply.code(202).send((await summaries([retried!]))[0]);
    } catch (error) {
      if (error instanceof WrongJobState) return problem(request, reply, 409, 'wrong_job_state', 'The state of the job does not allow this');
      if (error instanceof IdempotencyConflict) return problem(request, reply, 409, 'idempotency_conflict', 'This Idempotency-Key was used for another request');
      if (error instanceof RequestRejected) return problem(request, reply, 422, error.code, error.message, error.fieldErrors);
      throw error;
    }
  });
};
