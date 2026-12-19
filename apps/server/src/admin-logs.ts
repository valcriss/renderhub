// The journal of jobs and the audit of administrator actions, read only.
import type { LogEntry, PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync } from 'fastify';
import { auditAdmin } from './audit.js';
import { problem } from './problem.js';

export const EXPORT_LIMIT = 10_000;
const uuid = { type: 'string', format: 'uuid' } as const;
const limit = { type: 'integer', minimum: 1, maximum: 200, default: 100 } as const;
const filters = {
  level: { type: 'string', enum: ['info', 'warn', 'error'] },
  source: { type: 'string', enum: ['job', 'attempt', 'webhook', 'server'] },
  jobId: uuid, attemptId: uuid, workerId: uuid,
} as const;

type Filters = { level?: string; source?: string; jobId?: string; attemptId?: string; workerId?: string };

const view = ({ id, at, ...entry }: LogEntry) => ({ id: String(id), at: at.toISOString(), ...entry });

/** Must be registered inside the administration scope, which authenticates every route. */
export const adminLogs: FastifyPluginAsync<{ prisma: PrismaClient }> = async (app, { prisma }) => {
  // Newest first; the cursor is the last id already received.
  app.get<{ Querystring: Filters & { cursor?: string; limit?: number } }>('/logs', {
    schema: { querystring: { type: 'object', properties: { ...filters, limit, cursor: { type: 'string', pattern: '^[0-9]{1,18}$' } } } },
  }, async (request) => {
    const { cursor, limit: size = 100, ...where } = request.query;
    const found = await prisma.logEntry.findMany({
      where: { ...where, ...(cursor && { id: { lt: BigInt(cursor) } }) }, orderBy: { id: 'desc' }, take: size + 1,
    });
    const page = found.slice(0, size);
    return { items: page.map(view), nextCursor: found.length > size ? String(page.at(-1)!.id) : null };
  });

  // One JSON object per line, oldest first. Entries hold no secret by construction.
  app.get<{ Querystring: Filters }>('/logs/export', {
    schema: { querystring: { type: 'object', properties: filters } },
  }, async (request, reply) => {
    const found = await prisma.logEntry.findMany({ where: request.query, orderBy: { id: 'desc' }, take: EXPORT_LIMIT });
    await auditAdmin(prisma, 'logs.exported', request, String(found.length));
    return reply
      .header('content-disposition', 'attachment; filename="renderhub-journal.ndjson"')
      .header('cache-control', 'no-store')
      .type('application/x-ndjson')
      .send(found.reverse().map((entry) => `${JSON.stringify(view(entry))}\n`).join(''));
  });

  app.get<{ Querystring: { cursor?: string; limit?: number } }>('/audit', {
    schema: { querystring: { type: 'object', properties: { limit, cursor: uuid } } },
  }, async (request, reply) => {
    const { cursor, limit: size = 100 } = request.query;
    if (cursor && !await prisma.auditEvent.findUnique({ where: { id: cursor }, select: { id: true } })) {
      return problem(request, reply, 400, 'invalid_cursor', 'Unknown cursor');
    }
    const found = await prisma.auditEvent.findMany({
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], take: size + 1, ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      include: { admin: { select: { email: true } } },
    });
    const page = found.slice(0, size);
    return {
      items: page.map(({ id, type, targetId, ip, occurredAt, admin }) =>
        ({ id, type, targetId, ip, at: occurredAt.toISOString(), admin: admin?.email ?? null })),
      nextCursor: found.length > size ? page.at(-1)!.id : null,
    };
  });
};
