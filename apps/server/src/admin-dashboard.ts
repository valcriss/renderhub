import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync } from 'fastify';
import { OFFLINE_AFTER_MS, queueState } from './queue.js';
import { readAvailability, readResources } from './resources.js';
import { PRODUCT_VERSION } from './version.js';

export type WorkerStatus = 'offline' | 'mismatch' | 'busy' | 'paused' | 'unavailable' | 'not_ready' | 'ready';

type Sample = {
  version: string | null; ready: boolean; lastSeenAt: Date | null;
  desiredConfig: unknown; inventory: unknown; attempts: unknown[];
};

/** One word for what the worker is doing. Online is not the same as ready. */
export function workerStatus(worker: Sample, now = Date.now()): WorkerStatus {
  if (!worker.lastSeenAt || now - worker.lastSeenAt.getTime() >= OFFLINE_AFTER_MS) return 'offline';
  if (worker.version !== PRODUCT_VERSION) return 'mismatch';
  if (worker.attempts.length > 0) return 'busy';
  if (readResources(worker.desiredConfig)?.paused === true) return 'paused';
  if (readAvailability(worker.inventory)?.available === false) return 'unavailable';
  return worker.ready ? 'ready' : 'not_ready';
}

type LastUpdate = { version: string; status: string; errorCode: string | null; updatedAt: Date };

/** The last update of a worker, if it left it behind the server: the administrator has to know. */
function updateAlert(worker: { version: string | null; updates: LastUpdate[] }) {
  const [last] = worker.updates;
  if (!last || worker.version === PRODUCT_VERSION || last.version !== PRODUCT_VERSION) return null;
  return last.status === 'rolled_back' || last.status === 'failed'
    ? { status: last.status, errorCode: last.errorCode, at: last.updatedAt.toISOString() } : null;
}

/** Must be registered inside the administration scope, which authenticates every route. */
export const adminDashboard: FastifyPluginAsync<{ prisma: PrismaClient }> = async (app, { prisma }) => {
  app.get('/dashboard', async () => {
    const [queue, workers, states, recent, assets] = await Promise.all([
      queueState(prisma),
      prisma.worker.findMany({
        orderBy: { createdAt: 'asc' },
        include: {
          attempts: { where: { status: 'active' }, select: { id: true } },
          updates: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 },
        },
      }),
      prisma.job.groupBy({ by: ['state'], _count: { _all: true } }),
      // No parameters nor inputs: a dashboard has no use for a prompt.
      prisma.job.findMany({
        orderBy: [{ updatedAt: 'desc' }, { sequence: 'desc' }], take: 10,
        select: {
          id: true, operationId: true, operationVersion: true, state: true, errorCode: true, updatedAt: true,
          application: { select: { name: true } },
        },
      }),
      prisma.asset.groupBy({ by: ['state'], _count: { _all: true }, _sum: { sizeBytes: true } }),
    ]);
    const stored = assets.find((group) => group.state === 'ready');
    return {
      version: PRODUCT_VERSION,
      generatedAt: new Date().toISOString(),
      queue,
      workers: workers.map((worker) => ({
        id: worker.id, label: worker.label, kind: worker.kind, version: worker.version,
        status: workerStatus(worker), reason: readAvailability(worker.inventory)?.reason ?? null,
        lastSeenAt: worker.lastSeenAt, metrics: worker.metrics, metricsAt: worker.metricsAt,
        updateAlert: updateAlert(worker),
      })),
      jobs: Object.fromEntries(states.map((group) => [group.state, group._count._all])),
      recent: recent.map(({ application, ...job }) => ({ ...job, application: application.name })),
      storage: { assets: stored?._count._all ?? 0, bytes: Number(stored?._sum.sizeBytes ?? 0) },
    };
  });
};
