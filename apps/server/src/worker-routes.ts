// REST operations of an enrolled agent. They only translate HTTP: the rules live
// in the queue, attempts and outputs services.
import type { PrismaClient } from '@prisma/client';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { syncUpdate, type UpdateReport } from './agent-releases.js';
import { UploadRejected } from './assets.js';
import { abandonAttempts, AttemptRejected, failAttempt, reportAttempt } from './attempts.js';
import { workerDeployment } from './catalog.js';
import { inputLinks } from './inputs.js';
import { completeAttempt, OutputRejected, prepareOutput, verifyOutput, type OutputFile, type OutputStorage } from './outputs.js';
import { problem } from './problem.js';
import { claimJob, lockQueue } from './queue.js';
import { PRODUCT_VERSION } from './version.js';

type Schema = Record<string, unknown>;
const ajv = new Ajv2020();
const object = (required: string[], properties: Schema) => ({ type: 'object', additionalProperties: false, required, properties });
const leaseToken = { type: 'string', minLength: 1, maxLength: 128 };

function body<T>(schema: Schema) {
  const valid = ajv.compile<T>(schema);
  return (request: FastifyRequest): T => {
    if (!valid(request.body)) throw new InvalidBody();
    return request.body as T;
  };
}
class InvalidBody extends Error {}

type Sync = {
  update?: UpdateReport;
  version: string; appliedRevision: number; localAttempt?: { attemptId: string } | null;
  inventory: { ready?: boolean; operations?: string[] } & Record<string, unknown>;
};
// What the agent has, or tries to have. An error is a code: no path, no message.
const reported = (name: string) => ({
  type: 'array', maxItems: 500,
  items: object([name, 'version', 'state'], {
    [name]: { type: 'string', maxLength: 128 }, version: { type: 'string', maxLength: 64 },
    state: { type: 'string', enum: ['installing', 'installed', 'failed'] },
    error: { type: 'string', pattern: '^[A-Z0-9_]{1,64}$' },
    // How far the download got, while it lasts.
    doneBytes: { type: 'integer', minimum: 0 },
    totalBytes: { type: 'integer', minimum: 0 },
  }),
});
const readSync = body<Sync>(object(['version', 'appliedRevision', 'inventory'], {
  version: { type: 'string', maxLength: 64, pattern: '^[0-9]+\\.[0-9]+\\.[0-9]+(?:-[A-Za-z0-9.-]+)?$' },
  appliedRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
  inventory: {
    type: 'object', maxProperties: 32,
    properties: {
      ready: { type: 'boolean' },
      operations: { type: 'array', maxItems: 500, items: { type: 'string', maxLength: 200 } },
      // Whether the agent would take a job now, and why not (schedule, thresholds, pause).
      availability: object(['available'], { available: { type: 'boolean' }, reason: { type: ['string', 'null'], pattern: '^[a-z_]{1,64}$' } }),
      memoryBytes: { type: ['integer', 'null'], minimum: 0 },
      vramBytes: { type: ['integer', 'null'], minimum: 0 },
      providers: reported('providerId'),
      models: reported('modelId'),
    },
  },
  // How far the update asked of this worker got. An error is a code.
  update: object(['deploymentId', 'state'], {
    deploymentId: { type: 'string', pattern: '^[0-9a-f-]{36}$' },
    state: { type: 'string', enum: ['downloading', 'installing', 'rolled_back', 'failed'] },
    error: { type: 'string', pattern: '^[A-Z0-9_]{1,64}$' },
  }),
  localAttempt: {
    type: ['object', 'null'], additionalProperties: false, required: ['attemptId'],
    properties: { attemptId: { type: 'string', maxLength: 36 } },
  },
}));
const readRenew = body<{ leaseToken: string; phase: 'assigned' | 'running' | 'uploading'; progress?: number | null }>(
  object(['leaseToken', 'phase'], {
    leaseToken, phase: { type: 'string', enum: ['assigned', 'running', 'uploading'] },
    progress: { type: ['number', 'null'], minimum: 0, maximum: 100 },
  }));
const readFail = body<{ leaseToken: string; code: string; message: string; retryable: boolean }>(
  object(['leaseToken', 'code', 'message', 'retryable'], {
    leaseToken, code: { type: 'string', maxLength: 64 }, message: { type: 'string', maxLength: 2000 }, retryable: { type: 'boolean' },
  }));
const readOutput = body<OutputFile & { leaseToken: string }>(
  object(['leaseToken', 'outputName', 'name', 'contentType', 'sizeBytes', 'sha256'], {
    leaseToken, outputName: { type: 'string', maxLength: 128 }, name: { type: 'string', maxLength: 255 },
    contentType: { type: 'string', maxLength: 127 }, sizeBytes: { type: 'integer', minimum: 1 }, sha256: { type: 'string', maxLength: 64 },
  }));
const readProof = body<{ leaseToken: string }>(object(['leaseToken'], { leaseToken }));

const refusals = { invalid_output: 422, too_large: 413, outputs_incomplete: 409, storage_not_public: 503 } as const;

function refuse(error: unknown, request: FastifyRequest, reply: FastifyReply) {
  if (error instanceof InvalidBody) return problem(request, reply, 422, 'invalid_request', 'The request does not match the contract');
  // One answer whatever the reason: the agent drops the attempt.
  if (error instanceof AttemptRejected) return problem(request, reply, 409, 'attempt_rejected', 'This attempt is no longer yours');
  if (error instanceof OutputRejected) return problem(request, reply, refusals[error.code], error.code, error.message);
  if (error instanceof UploadRejected) return problem(request, reply, 422, error.code, error.message);
  const status = (error as { statusCode?: number }).statusCode;
  if (status && status < 500) return problem(request, reply, status, 'invalid_request', 'Invalid request');
  request.log.error({ err: error }, 'request failed');
  return problem(request, reply, 503, 'unavailable', 'Service unavailable');
}

type Attempt = { Params: { attemptId: string } };

/** Must be registered inside the worker scope, which authenticates every route. */
export const workerRoutes: FastifyPluginAsync<{ prisma: PrismaClient; storage: OutputStorage }> = async (app, { prisma, storage }) => {
  app.setErrorHandler(refuse);
  const proof = (request: FastifyRequest<Attempt>, token: string) =>
    ({ workerId: request.worker!.workerId, attemptId: request.params.attemptId, leaseToken: token });

  app.post('/sync', { bodyLimit: 256 * 1024 }, async (request) => {
    const { version, appliedRevision, inventory, localAttempt, update } = readSync(request);
    const { workerId } = request.worker!;
    // An attempt the agent does not know, and that nothing renews, is lost: the
    // answer of the claim never arrived. No need to wait for the whole grace.
    await prisma.$transaction(async (tx) => {
      await lockQueue(tx);
      const lost = await tx.attempt.findFirst({
        where: { workerId, status: 'active', leaseUntil: { lt: new Date() } }, select: { id: true },
      });
      if (lost && lost.id !== localAttempt?.attemptId) await abandonAttempts(tx, workerId);
    });
    const worker = await prisma.worker.update({
      where: { id: workerId },
      data: {
        version, appliedRevision, inventory: inventory as object, lastSeenAt: new Date(),
        ready: inventory.ready === true, readyOperations: inventory.operations ?? [],
      },
    });
    const active = await prisma.attempt.findFirst({
      where: { workerId, status: 'active' },
      select: { id: true, jobId: true, leaseUntil: true, job: { select: { cancelRequested: true } } },
    });
    const offer = await syncUpdate(prisma, storage, workerId, version, update);
    return {
      desiredRevision: worker.desiredRevision,
      desiredConfig: worker.desiredConfig,
      // The lease token is only given by the claim: the agent keeps it.
      activeAttempt: active && {
        attemptId: active.id, jobId: active.jobId, leaseUntil: active.leaseUntil.toISOString(),
        cancelRequested: active.job.cancelRequested,
      },
      requiredVersion: PRODUCT_VERSION,
      ...(offer && { update: offer }),
    };
  });

  app.get('/deployment', async (request) =>
    workerDeployment(prisma, await prisma.worker.findUniqueOrThrow({ where: { id: request.worker!.workerId } })));

  app.post('/claim', async (request, reply) => {
    const claimed = await claimJob(prisma, request.worker!.workerId);
    return claimed ?? reply.code(204).send();
  });

  app.post<Attempt>('/attempts/:attemptId/inputs', async (request) =>
    ({ items: await inputLinks(prisma, storage, proof(request, readProof(request).leaseToken)) }));

  app.post<Attempt>('/attempts/:attemptId/renew', async (request) => {
    const { leaseToken: token, ...report } = readRenew(request);
    return reportAttempt(prisma, request.worker!.workerId, request.params.attemptId, token, report);
  });

  app.post<Attempt>('/attempts/:attemptId/fail', async (request, reply) => {
    const { leaseToken: token, code, retryable } = readFail(request);
    // The message can carry local paths: it is neither stored nor logged.
    await failAttempt(prisma, request.worker!.workerId, request.params.attemptId, token, { code, retryable });
    return reply.code(204).send();
  });

  app.post<Attempt>('/attempts/:attemptId/uploads', async (request, reply) => {
    const { leaseToken: token, ...file } = readOutput(request);
    return reply.code(201).send(await prepareOutput(prisma, storage, proof(request, token), file));
  });

  app.post<{ Params: { attemptId: string; uploadId: string } }>('/attempts/:attemptId/uploads/:uploadId/complete', async (request) => {
    const { leaseToken: token } = readProof(request);
    const { uploadId } = request.params;
    if (!/^[0-9a-f-]{36}$/i.test(uploadId)) throw new OutputRejected('invalid_output', 'Unknown upload of this attempt');
    await verifyOutput(prisma, storage, proof(request, token), uploadId);
    return { uploadId, verified: true };
  });

  app.post<Attempt>('/attempts/:attemptId/complete', async (request) =>
    completeAttempt(prisma, proof(request, readProof(request).leaseToken)));
};
