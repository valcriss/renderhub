import type { PrismaClient } from '@prisma/client';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { FastifyPluginAsync } from 'fastify';
import { parseWorkerCredential } from './api-keys.js';
import { problem, problemErrorHandler } from './problem.js';
import type { Throttle } from './throttle.js';
import { enrollWorker } from './worker-identity.js';

declare module 'fastify' {
  interface FastifyRequest { worker: { workerId: string } | null; workerCredential: string | null }
}

type Enrollment = { enrollmentToken: string; version: string; installationId: string; os: string; inventory?: object };

const WINDOW_SECONDS = 900;
const MAX_PER_ADDRESS = 10;

// Compiled here: Fastify's own validation would drop unknown fields and convert types.
const validEnrollment = new Ajv2020().compile<Enrollment>({
  type: 'object', additionalProperties: false, required: ['enrollmentToken', 'version', 'installationId', 'os'],
  properties: {
    enrollmentToken: { type: 'string', maxLength: 128 },
    version: { type: 'string', maxLength: 64, pattern: '^[0-9]+\\.[0-9]+\\.[0-9]+(?:-[A-Za-z0-9.-]+)?$' },
    installationId: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,128}$' },
    os: { type: 'string', pattern: '^[A-Za-z0-9 ._()-]{1,128}$' },
    inventory: { type: 'object' },
  },
});

/** The only worker route without a credential: the token is the proof. */
export const workerEnrollment: FastifyPluginAsync<{ prisma: PrismaClient; throttle: Throttle }> =
  async (app, { prisma, throttle }) => {
    app.setErrorHandler(problemErrorHandler);
    app.post('/enroll', { bodyLimit: 65_536 }, async (request, reply) => {
      reply.header('cache-control', 'no-store');
      if (await throttle.hit(`enroll:ip:${request.ip}`, WINDOW_SECONDS) > MAX_PER_ADDRESS) {
        reply.header('retry-after', WINDOW_SECONDS);
        return problem(request, reply, 429, 'too_many_attempts', 'Too many enrollment attempts');
      }
      const body = request.body;
      if (!validEnrollment(body)) return problem(request, reply, 422, 'invalid_enrollment', 'The request does not match the contract');
      const enrolled = await enrollWorker(prisma, body, request.ip);
      // One answer for unknown, used, expired and replaced.
      return enrolled ? reply.code(201).send(enrolled) : problem(request, reply, 401, 'enrollment_refused', 'Enrollment refused');
    });
  };

export type WorkerApiOptions = { prisma: PrismaClient; routes: FastifyPluginAsync };

/** Scope of enrolled workers: every route in `routes` requires a valid worker credential. */
export const workerApi: FastifyPluginAsync<WorkerApiOptions> = async (app, { prisma, routes }) => {
  app.decorateRequest('worker', null);
  app.decorateRequest('workerCredential', null);
  app.setErrorHandler(problemErrorHandler);
  app.addHook('onRequest', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const [scheme, credential, ...rest] = (request.headers.authorization ?? '').split(' ');
    const parsed = scheme?.toLowerCase() === 'bearer' && credential && rest.length === 0 ? parseWorkerCredential(credential) : null;
    const found = parsed ? await prisma.workerCredential.findUnique({ where: { prefix: parsed.prefix } }) : null;
    if (!parsed || !found || !parsed.matches(found.secretHash) || found.revokedAt) {
      reply.header('www-authenticate', 'Bearer');
      return problem(request, reply, 401, 'unauthenticated', 'Authentication required');
    }
    request.worker = { workerId: found.workerId };
    request.workerCredential = found.prefix;
  });
  await app.register(routes);
};
