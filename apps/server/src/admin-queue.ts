import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync } from 'fastify';
import { auditAdmin } from './audit.js';
import { setQueuePaused } from './queue.js';

/** Must be registered inside the administration scope, which authenticates every route. */
export const adminQueue: FastifyPluginAsync<{ prisma: PrismaClient }> = async (app, { prisma }) => {
  for (const [path, paused, type] of [['pause', true, 'queue.paused'], ['resume', false, 'queue.resumed']] as const) {
    app.post(`/queue/${path}`, async (request, reply) => {
      await setQueuePaused(prisma, paused, (tx) => auditAdmin(tx, type, request, 'queue'));
      return reply.code(204).send();
    });
  }
};
