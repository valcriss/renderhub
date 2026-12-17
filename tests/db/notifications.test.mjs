import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { submitJob } from '../../apps/server/src/jobs.ts';
import { startNotifications } from '../../apps/server/src/notifications.ts';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const { Redis } = server('ioredis');
const prisma = new PrismaClient();
const redis = new Redis(process.env.REDIS_URL);
let applicationId;
let operationId;

before(async () => {
  applicationId = (await prisma.application.create({ data: { name: randomUUID() } })).id;
  operationId = `mock.${randomUUID()}`;
  await prisma.operation.create({ data: { id: operationId, providerId: 'mock' } });
  const definition = { parameterSchema: { type: 'object', additionalProperties: false, properties: {} }, inputs: [], outputs: [] };
  await prisma.operationVersion.create({ data: { operationId, version: '1.0.0', definition, status: 'published' } });
  // Events left by the other test files are not the subject.
  await prisma.outboxEvent.updateMany({ where: { deliveredAt: null }, data: { publishedAt: new Date(), deliveredAt: new Date() } });
});
after(async () => {
  redis.disconnect();
  await prisma.$disconnect();
});

async function newEvent() {
  const job = await submitJob(prisma, applicationId, { operationId, version: '1.0.0', parameters: {} });
  return prisma.outboxEvent.findFirstOrThrow({ where: { jobId: job.id } });
}
const stored = (id) => prisma.outboxEvent.findUniqueOrThrow({ where: { id } });
async function until(check) {
  for (let tries = 0; tries < 200; tries += 1) {
    if (await check()) return;
    await sleep(50);
  }
  assert.fail('condition never met');
}
function start(seen, change = {}) {
  return startNotifications({
    prisma, redisUrl: process.env.REDIS_URL, queueName: `test-${randomUUID()}`, everyMs: 20, redeliverAfterMs: 60_000,
    notify: async (event) => { seen.push(event.id); }, onError: () => {}, ...change,
  });
}

test('a committed event reaches the consumer once and is marked delivered', async () => {
  const seen = [];
  const stop = start(seen);
  const event = await newEvent();
  await until(async () => (await stored(event.id)).deliveredAt);
  await sleep(200);
  await stop();
  assert.deepEqual(seen, [event.id]);
});

test('notifications lost with Redis are rebuilt from the database, without duplicating jobs', async () => {
  const queueName = `test-${randomUUID()}`;
  // Published, but the consumer never succeeds before Redis is emptied.
  const first = start([], { queueName, notify: async () => { throw new Error('fictional failure'); } });
  const events = [await newEvent(), await newEvent()];
  await until(async () => (await stored(events[1].id)).publishedAt);
  await first();
  const jobs = await prisma.job.count({ where: { applicationId } });
  await redis.flushall();

  const seen = [];
  const second = start(seen, { queueName, redeliverAfterMs: 200 });
  await until(async () => (await stored(events[0].id)).deliveredAt && (await stored(events[1].id)).deliveredAt);
  await second();
  assert.deepEqual([...seen].sort(), events.map((event) => event.id).sort());
  assert.equal(await prisma.job.count({ where: { applicationId } }), jobs);
});

test('a flush while running and a failing consumer only delay the delivery', async () => {
  let failures = 2;
  const seen = [];
  const stop = start(seen, {
    redeliverAfterMs: 200,
    notify: async (event) => {
      if (failures-- > 0) throw new Error('fictional failure');
      seen.push(event.id);
    },
  });
  await redis.flushall();
  const event = await newEvent();
  await until(async () => (await stored(event.id)).deliveredAt);
  await stop();
  assert.deepEqual(seen, [event.id]);
});

test('without Redis the events wait in the database', async () => {
  const stop = start([], { redisUrl: 'redis://127.0.0.1:1' });
  const event = await newEvent();
  await sleep(500);
  await stop();
  const kept = await stored(event.id);
  assert.deepEqual([kept.publishedAt, kept.deliveredAt, kept.publishAttempts], [null, null, 0]);
});
