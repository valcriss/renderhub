import type { PrismaClient } from '@prisma/client';
import { expireLeases } from './attempts.js';
import { lockQueue, requeueDueJobs } from './queue.js';

/** What must happen without any request: lapsed leases and retries that are due. */
type Task = () => Promise<unknown>;

export async function sweep(prisma: PrismaClient, tasks: Task[] = []) {
  await expireLeases(prisma);
  await prisma.$transaction(async (tx) => {
    await lockQueue(tx);
    await requeueDueJobs(tx);
  });
  for (const task of tasks) await task();
}

/** Sweeps periodically, never twice at once. The returned function stops it. */
export function startSweeper(prisma: PrismaClient, onError: (error: unknown) => void, everyMs = 15_000, tasks: Task[] = []) {
  let running: Promise<void> | null = null;
  const timer = setInterval(() => {
    running ??= sweep(prisma, tasks).catch(onError).finally(() => { running = null; });
  }, everyMs);
  return async () => {
    clearInterval(timer);
    await running;
  };
}
