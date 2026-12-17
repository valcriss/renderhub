import { JobState, type PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { describeJobs, IdempotencyConflict, submitJob } from './jobs.js';
import { RequestRejected } from './operations.js';
import { findOwnedJob } from './ownership.js';
import { queueState } from './queue.js';
import { problem } from './problem.js';

const BODY_LIMIT = 256 * 1024;
const KEY = /^[\x21-\x7e]{1,255}$/;

const notFound = (request: FastifyRequest, reply: FastifyReply) => problem(request, reply, 404, 'not_found', 'Not found');

/** Must be registered inside the client scope, which authenticates every route. */
export const clientJobs: FastifyPluginAsync<{ prisma: PrismaClient }> = async (app, { prisma }) => {
  // No body schema: Fastify would drop unknown fields and convert types, while
  // the job contract has to refuse them.
  app.post('/jobs', { bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const key = request.headers['idempotency-key'];
    if (key !== undefined && (typeof key !== 'string' || !KEY.test(key))) {
      return problem(request, reply, 400, 'invalid_idempotency_key', 'Idempotency-Key must be 1 to 255 visible ASCII characters');
    }
    try {
      const job = await submitJob(prisma, request.client!.applicationId, request.body, key);
      const [status] = await describeJobs(prisma, [job]);
      return reply.code(202).header('location', `${app.prefix}/jobs/${job.id}`).send(status);
    } catch (error) {
      if (error instanceof IdempotencyConflict) {
        return problem(request, reply, 409, 'idempotency_conflict', 'This Idempotency-Key was used for another request');
      }
      if (error instanceof RequestRejected) {
        return problem(request, reply, 422, error.code, error.message, error.fieldErrors);
      }
      throw error;
    }
  });

  app.get<{ Querystring: { cursor?: string; limit?: number; status?: JobState } }>('/jobs', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          cursor: { type: 'string', maxLength: 36 },
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
          status: { enum: Object.values(JobState) },
        },
      },
    },
  }, async (request, reply) => {
    const { applicationId } = request.client!;
    const { cursor, limit = 50, status } = request.query;
    // The cursor is a job id: it is checked like any other access to a job.
    if (cursor && !await findOwnedJob(prisma, applicationId, cursor)) {
      return problem(request, reply, 400, 'invalid_cursor', 'Unknown cursor');
    }
    const found = await prisma.job.findMany({
      where: { applicationId, ...(status && { state: status }) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    });
    const page = found.slice(0, limit);
    return { items: await describeJobs(prisma, page), nextCursor: found.length > limit ? page.at(-1)!.id : null };
  });

  app.get('/queue', async (request) => {
    const { paused, blocked } = await queueState(prisma);
    const ownQueued = await prisma.job.count({ where: { applicationId: request.client!.applicationId, state: 'queued' } });
    return { paused, ownQueued, blocked };
  });

  app.get<{ Params: { jobId: string } }>('/jobs/:jobId', async (request, reply) => {
    const job = await findOwnedJob(prisma, request.client!.applicationId, request.params.jobId);
    return job ? (await describeJobs(prisma, [job]))[0] : notFound(request, reply);
  });
};
