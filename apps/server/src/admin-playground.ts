// The Playground: the administrator submits jobs through the same catalogue, queue
// and validation as any client, for one internal application (decision P08).
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { JobFiles } from './admin-jobs.js';
import { acceptFiles, CONSOLE_MAX_BYTES, receiveFile, uploadSchema } from './admin-assets.js';
import { assetView } from './assets.js';
import { auditAdmin } from './audit.js';
import { describeJobs, IdempotencyConflict, submitJob } from './jobs.js';
import type { OperationDefinition } from './operation-contract.js';
import { RequestRejected } from './operations.js';
import { problem } from './problem.js';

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

  /** What can be run or tested, with what a form needs. Never the workflow. */
  app.get('/playground/operations', async () => {
    const operations = await prisma.operation.findMany({
      where: { enabled: true, versions: { some: { status: { in: ['published', 'draft'] } } } },
      orderBy: { id: 'asc' },
      include: { versions: { where: { status: { in: ['published', 'draft'] } }, orderBy: { createdAt: 'desc' } } },
    });
    return {
      items: operations.map((operation) => ({
        id: operation.id,
        defaultVersion: operation.defaultVersion,
        versions: operation.versions.map((version) => {
          const { displayName, description, parameterSchema, inputs, outputs } = version.definition as unknown as OperationDefinition;
          return { version: version.version, draft: version.status === 'draft', displayName, description: description ?? null, parameterSchema, inputs, outputs };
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

  acceptFiles(app);

  app.post('/playground/assets', { bodyLimit: CONSOLE_MAX_BYTES, schema: uploadSchema() }, async (request, reply) =>
    receiveFile(prisma, files, await playgroundApplication(prisma), request, reply));

  // No body schema, as for clients: unknown fields must be refused, not dropped.
  app.post('/playground/jobs', { bodyLimit: 256 * 1024 }, async (request, reply) => {
    const key = request.headers['idempotency-key'];
    if (key !== undefined && (typeof key !== 'string' || !KEY.test(key))) {
      return problem(request, reply, 400, 'invalid_idempotency_key', 'Idempotency-Key must be 1 to 255 visible ASCII characters');
    }
    const application = await playgroundApplication(prisma);
    if (!application.enabled) return disabled(request, reply);
    try {
      const job = await submitJob(prisma, application.id, request.body, key, files.read, { drafts: true });
      const tested = await prisma.operationVersion.findFirst({
        where: { operationId: job.operationId, version: job.operationVersion, status: 'draft' }, select: { version: true },
      });
      await auditAdmin(prisma, tested ? 'playground.draft_test_submitted' : 'playground.job_submitted', request, job.id);
      return reply.code(202).send((await describeJobs(prisma, [job]))[0]);
    } catch (error) {
      if (error instanceof IdempotencyConflict) return problem(request, reply, 409, 'idempotency_conflict', 'This Idempotency-Key was used for another request');
      if (error instanceof RequestRejected) return problem(request, reply, 422, error.code, error.message, error.fieldErrors);
      throw error;
    }
  });
};
