// Carries the outbox through BullMQ. PostgreSQL stays the truth: Redis only
// holds copies that can be lost and sent again.
import { setTimeout as sleep } from 'node:timers/promises';
import { Queue, Worker } from 'bullmq';
import type { OutboxEvent, PrismaClient } from '@prisma/client';
import { Redis } from 'ioredis';
import { dispatchOutbox } from './outbox.js';

/**
 * Called at least once per event, and again after a failure or a loss: it must
 * be idempotent on the event id. The workers (RH-18) and webhooks plug in here.
 */
export type Notify = (event: OutboxEvent) => Promise<void>;

export type NotificationOptions = {
  prisma: PrismaClient;
  redisUrl: string;
  notify: Notify;
  onError: (error: unknown) => void;
  queueName?: string;
  everyMs?: number;
  /** A published event still not handled after this delay is sent again. */
  redeliverAfterMs?: number;
};

const BATCH = 100;
const PUBLISH_TIMEOUT_MS = 2000;

/** Makes the events published long ago and never handled due again. */
export async function reconcileNotifications(prisma: PrismaClient, redeliverAfterMs: number) {
  const { count } = await prisma.outboxEvent.updateMany({
    where: { deliveredAt: null, publishedAt: { lt: new Date(Date.now() - redeliverAfterMs) } },
    data: { publishedAt: null, availableAt: new Date() },
  });
  return count;
}

export function startNotifications(options: NotificationOptions) {
  const { prisma, redisUrl, notify, onError, queueName = 'notifications' } = options;
  const { everyMs = 1000, redeliverAfterMs = 60_000 } = options;
  // Publishing fails fast when Redis is away; the consumer waits for it.
  const producer = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
  const consumer = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const queue = new Queue(queueName, { connection: producer });
  const worker = new Worker<{ id: string }>(queueName, async (job) => {
    const event = await prisma.outboxEvent.findUnique({ where: { id: job.data.id } });
    if (!event || event.deliveredAt) return;
    await notify(event);
    await prisma.outboxEvent.updateMany({ where: { id: event.id, deliveredAt: null }, data: { deliveredAt: new Date() } });
  }, { connection: consumer });
  producer.on('error', onError);
  consumer.on('error', onError);
  queue.on('error', onError);
  worker.on('error', onError);
  worker.on('failed', (_job, error) => onError(error));

  // The event id is the job id: a copy still waiting is not queued twice.
  // Nothing is retained: the database remembers, and sends again what failed.
  const publish = async (event: OutboxEvent) => {
    // The library waits for Redis without limit: never inside the outbox transaction.
    const expired = new AbortController();
    try {
      await Promise.race([
        queue.add(event.type, { id: event.id }, { jobId: event.id, removeOnComplete: true, removeOnFail: true }),
        sleep(PUBLISH_TIMEOUT_MS, undefined, { signal: expired.signal }).then(() => { throw new Error('publish timeout'); }),
      ]);
    } finally {
      expired.abort();
    }
  };

  let running: Promise<void> | null = null;
  let lastReconciliation = 0;
  const cycle = async () => {
    if (Date.now() - lastReconciliation >= redeliverAfterMs) {
      await reconcileNotifications(prisma, redeliverAfterMs);
      lastReconciliation = Date.now();
    }
    // While Redis is away the events stay due, and leave as soon as it is back.
    while (producer.status === 'ready' && await dispatchOutbox(prisma, publish, BATCH) === BATCH);
  };
  const timer = setInterval(() => {
    running ??= cycle().catch(onError).finally(() => { running = null; });
  }, everyMs);

  return async () => {
    clearInterval(timer);
    await running;
    // Forced when Redis is away: a clean close would wait for it.
    const connected = consumer.status === 'ready';
    await worker.close(!connected);
    if (producer.status === 'ready') await queue.close();
    producer.disconnect();
    consumer.disconnect();
  };
}
