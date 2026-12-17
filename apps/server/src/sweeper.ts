import type { PrismaClient } from '@prisma/client';
import { expireLeases } from './attempts.js';
import { lockQueue, requeueDueJobs } from './queue.js';

/** What must happen without any request: lapsed leases and retries that are due. */
export async function sweep(prisma: PrismaClient) {
  await expireLeases(prisma);
  await prisma.$transaction(async (tx) => {
    await lockQueue(tx);
    await requeueDueJobs(tx);
  });
}

/** Sweeps periodically, never twice at once. The returned function stops it. */
export function startSweeper(prisma: PrismaClient, onError: (error: unknown) => void, everyMs = 15_000) {
  let running: Promise<void> | null = null;
  const timer = setInterval(() => {
    running ??= sweep(prisma).catch(onError).finally(() => { running = null; });
  }, everyMs);
  return async () => {
    clearInterval(timer);
    await running;
  };
}
