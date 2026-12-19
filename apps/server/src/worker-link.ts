// The persistent connection of each agent. It carries hints only: every message
// may be lost or repeated, REST and the database decide.
import { randomUUID } from 'node:crypto';
import type { OutboxEvent, PrismaClient } from '@prisma/client';
import type { WebSocket } from '@fastify/websocket';
import type { FastifyPluginAsync } from 'fastify';
import { metricsPayload } from './resources.js';

export const CHECK_EVERY_MS = 15_000;
export const SILENT_AFTER_MS = 60_000;
const MESSAGES_PER_WINDOW = 120;

const send = (socket: WebSocket, type: string, payload: object) => {
  if (socket.readyState === socket.OPEN) {
    socket.send(JSON.stringify({ type, eventId: randomUUID(), timestamp: new Date().toISOString(), payload }));
  }
};

export function createWorkerHub(prisma: PrismaClient) {
  const connected = new Map<string, WebSocket>();
  return {
    connected,
    send,
    /** Wakes the agents for a waiting job, and tells the holder of a cancelled one to stop. */
    async notify(event: OutboxEvent) {
      const job = await prisma.job.findUnique({
        where: { id: event.jobId },
        select: { state: true, cancelRequested: true, attempts: { where: { status: 'active' }, select: { id: true, workerId: true } } },
      });
      if (job?.state === 'queued') {
        for (const socket of connected.values()) send(socket, 'job.available', { notificationId: event.id });
      }
      if (job?.cancelRequested) {
        for (const attempt of job.attempts) {
          const socket = connected.get(attempt.workerId);
          if (socket) send(socket, 'job.cancel', { jobId: event.jobId, attemptId: attempt.id });
        }
      }
    },
  };
}
export type WorkerHub = ReturnType<typeof createWorkerHub>;

type Options = { prisma: PrismaClient; hub: WorkerHub; checkEveryMs?: number; silentAfterMs?: number };

/** Must be registered inside the worker scope, after the websocket plugin. */
export const workerSocket: FastifyPluginAsync<Options> = async (app, options) => {
  const { prisma, hub, checkEveryMs = CHECK_EVERY_MS, silentAfterMs = SILENT_AFTER_MS } = options;

  app.get('/workers', { websocket: true }, (socket, request) => {
    const { workerId } = request.worker!;
    const prefix = request.workerCredential!;
    hub.connected.get(workerId)?.close(4000, 'replaced');
    hub.connected.set(workerId, socket);

    let heard = Date.now();
    let messages = 0;
    let revision: number | null = null;

    // A revocation or a new enrollment cuts the connection made with the old credential.
    const state = async () => {
      const credential = await prisma.workerCredential.findUnique({
        where: { prefix }, select: { revokedAt: true, worker: { select: { desiredRevision: true } } },
      });
      if (credential && !credential.revokedAt) return credential.worker;
      socket.close(4401, 'revoked');
      return null;
    };
    const check = async () => {
      messages = 0;
      if (Date.now() - heard > silentAfterMs) return socket.terminate();
      const worker = await state();
      if (!worker) return;
      if (revision !== null && worker.desiredRevision > revision) {
        send(socket, 'config.changed', { desiredRevision: worker.desiredRevision });
      }
      revision = worker.desiredRevision;
    };
    const failed = (error: unknown) => request.log.error({ err: error }, 'worker connection failed');
    const timer = setInterval(() => { check().catch(failed); }, checkEveryMs);

    socket.on('message', (data: Buffer) => {
      if (++messages > MESSAGES_PER_WINDOW) return socket.close(4429, 'too many messages');
      let message: { type?: unknown; payload?: unknown };
      try {
        message = JSON.parse(data.toString()) as { type?: unknown; payload?: unknown };
      } catch {
        return socket.close(4400, 'invalid message');
      }
      heard = Date.now();
      if (message.type === 'worker.metrics') {
        // Indicative: a sample that does not match the contract is dropped, not a reason to close.
        if (!metricsPayload(message.payload)) return;
        const metrics = message.payload as object;
        state()
          .then((worker) => worker && prisma.worker.update({ where: { id: workerId }, data: { metrics, metricsAt: new Date() } }))
          .catch(failed);
        return;
      }
      // Other messages (progress) are indicative and not used yet.
      if (message.type !== 'worker.heartbeat') return;
      state()
        .then((worker) => worker && prisma.worker.update({ where: { id: workerId }, data: { lastSeenAt: new Date() } }))
        .catch(failed);
    });
    socket.on('close', () => {
      clearInterval(timer);
      if (hub.connected.get(workerId) === socket) hub.connected.delete(workerId);
    });
    check().catch(failed);
  });
};
