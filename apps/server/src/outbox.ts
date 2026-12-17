import type { OutboxEvent, Prisma, PrismaClient } from '@prisma/client';

export type NewOutboxEvent = {
  type: 'job.queued' | 'job.status_changed' | 'job.completed' | 'job.failed' | 'job.cancelled';
  jobId: string;
  applicationId: string;
  payload: Prisma.InputJsonObject;
};

export type Publish = (event: OutboxEvent) => Promise<void>;

/** Must be called in the transaction that changes the job, so that both commit or neither does. */
export async function addOutboxEvent(tx: Prisma.TransactionClient, event: NewOutboxEvent): Promise<OutboxEvent> {
  return tx.outboxEvent.create({ data: event });
}

const MAX_DELAY_SECONDS = 300;

/**
 * Publishes due events, at least once: a crash between publish and commit sends
 * an event again, so consumers deduplicate on its id. Rows are locked with
 * SKIP LOCKED, which lets several dispatchers run without sharing work.
 */
export async function dispatchOutbox(prisma: PrismaClient, publish: Publish, limit = 20): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const due = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id"::text AS "id" FROM "outbox_events"
      WHERE "published_at" IS NULL AND "available_at" <= clock_timestamp()
      ORDER BY "occurred_at", "id"
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED`;
    let published = 0;
    for (const { id } of due) {
      const event = await tx.outboxEvent.findUniqueOrThrow({ where: { id } });
      try {
        await publish(event);
        await tx.outboxEvent.update({
          where: { id },
          data: { publishedAt: new Date(), publishAttempts: { increment: 1 }, lastError: null },
        });
        published += 1;
      } catch (error) {
        const delaySeconds = Math.min(MAX_DELAY_SECONDS, 2 ** Math.min(event.publishAttempts, 16));
        await tx.outboxEvent.update({
          where: { id },
          data: {
            availableAt: new Date(Date.now() + delaySeconds * 1000),
            publishAttempts: { increment: 1 },
            // Only the error name: messages can carry URLs or credentials.
            lastError: (error instanceof Error ? error.name : 'UnknownError').slice(0, 128),
          },
        });
      }
    }
    return published;
  }, { timeout: 30_000 });
}
