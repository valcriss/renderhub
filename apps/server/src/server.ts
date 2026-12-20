import { fileURLToPath } from 'node:url';
import websocket from '@fastify/websocket';
import { PrismaClient } from '@prisma/client';
import { Redis } from 'ioredis';
import { S3Client } from '@aws-sdk/client-s3';
import { adminAuth } from './admin-auth.js';
import { createApp } from './app.js';
import { startCloud } from './elevenlabs.js';
import { cleanOutputs } from './outputs.js';
import { cleanStaging, DEFAULT_MAX_ASSET_BYTES, purgeDeleted } from './assets.js';
import { clientApi } from './client-api.js';
import { clientAssets } from './client-assets.js';
import { clientJobs } from './client-jobs.js';
import { clientOperations } from './client-operations.js';
import { mcpRoutes } from './mcp.js';
import { loggerOptions, purgeLogs, recordFailure, retentionDays } from './logging.js';
import { createOAuth, oauthRoutes, readPublicOrigin } from './oauth.js';
import { purgeOAuth } from './oauth-store.js';
import { startNotifications } from './notifications.js';
import { checkBucket, ensureBucket, objectReader } from './storage.js';
import { readSecretKey } from './secrets.js';
import { startSweeper } from './sweeper.js';
import { webConsole } from './web-console.js';
import { readNamedHosts } from './webhook-target.js';
import { enqueueWebhook, startWebhooks } from './webhooks.js';
import { redisThrottle } from './throttle.js';
import { workerApi, workerEnrollment } from './worker-api.js';
import { createWorkerHub, workerSocket } from './worker-link.js';
import { workerRoutes } from './worker-routes.js';

const required = ['DATABASE_URL', 'REDIS_URL', 'S3_ENDPOINT_INTERNAL', 'S3_ACCESS_KEY', 'S3_SECRET_KEY'] as const;
for (const name of required) {
  if (!process.env[name]) throw new Error(`Missing ${name}`);
}

const bucket = process.env.S3_BUCKET || 'renderhub';

const prisma = new PrismaClient();
const redis = new Redis(process.env.REDIS_URL!, { lazyConnect: true, maxRetriesPerRequest: 1 });
const s3Client = (endpoint: string) => new S3Client({
  endpoint,
  region: 'us-east-1',
  credentials: { accessKeyId: process.env.S3_ACCESS_KEY!, secretAccessKey: process.env.S3_SECRET_KEY! },
  forcePathStyle: true,
  requestChecksumCalculation: 'WHEN_REQUIRED',
});
const s3 = s3Client(process.env.S3_ENDPOINT_INTERNAL!);
// Signed URLs carry the address that clients can reach, never the internal one.
const signer = process.env.S3_ENDPOINT_PUBLIC ? s3Client(process.env.S3_ENDPOINT_PUBLIC) : null;
const storage = { s3, signer, bucket };
const maxBytes = Number(process.env.MAX_ASSET_BYTES || DEFAULT_MAX_ASSET_BYTES);
// A single PUT and a single copy are limited to 5 GiB by S3.
if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 5 * 1024 ** 3) throw new Error('Invalid MAX_ASSET_BYTES');

const logDays = retentionDays(process.env.LOG_RETENTION_DAYS);

// Webhooks need a key to keep their secrets; without it they are off.
const webhooks = {
  key: readSecretKey(process.env.SECRETS_ENCRYPTION_KEY),
  named: readNamedHosts(process.env.WEBHOOK_ALLOWED_PRIVATE_HOSTS),
};

const app = createApp(async () => {
  await Promise.all([
      prisma.$queryRaw`SELECT 1`,
      redis.ping(),
      checkBucket(s3, bucket),
  ]);
}, loggerOptions(), (process.env.TRUST_PROXY ?? '').split(',').map((entry) => entry.trim()).filter(Boolean));

await webConsole(app, fileURLToPath(new URL('../../web/dist', import.meta.url)),
  process.env.S3_ENDPOINT_PUBLIC ? [new URL(process.env.S3_ENDPOINT_PUBLIC).origin] : []);

// OAuth needs the public address, as issuer, and the key of the secrets; without them it is off.
const publicOrigin = readPublicOrigin(process.env.PUBLIC_BASE_URL);
const oauth = publicOrigin && webhooks.key ? createOAuth({ prisma, origin: publicOrigin, key: webhooks.key }) : null;
if (oauth) await app.register(oauthRoutes, { oauth, throttle: redisThrottle(redis) });
else app.log.warn('OAuth is off: it needs PUBLIC_BASE_URL and SECRETS_ENCRYPTION_KEY');

await app.register(adminAuth, {
  prefix: '/api/v1/admin',
  prisma,
  throttle: redisThrottle(redis),
  secureCookie: process.env.COOKIE_SECURE !== 'false',
  webhooks,
  oauth,
  files: { storage, read: objectReader(storage) },
});

await app.register(clientApi, {
  prefix: '/api/v1',
  prisma,
  oauth,
  routes: async (scope) => {
    await scope.register(clientOperations, { prisma });
    await scope.register(clientJobs, { prisma, read: objectReader(storage) });
    await scope.register(clientAssets, { prisma, storage, maxBytes });
  },
});

await app.register(mcpRoutes, { prisma, oauth, storage, maxBytes, read: objectReader(storage) });

await app.register(workerEnrollment, { prefix: '/api/v1/worker', prisma, throttle: redisThrottle(redis) });

await app.register(websocket, { options: { maxPayload: 64 * 1024 } });
const hub = createWorkerHub(prisma);
await app.register(workerApi, {
  prefix: '/api/v1/worker', prisma,
  routes: async (scope) => { await scope.register(workerRoutes, { prisma, storage: { ...storage, maxBytes } }); },
});
await app.register(workerApi, {
  prefix: '/ws', prisma, routes: async (scope) => { await scope.register(workerSocket, { prisma, hub }); },
});

const stopSweeper = startSweeper(
  prisma, (error) => recordFailure(prisma, app.log, 'sweep.failed', error), 15_000,
  [() => cleanStaging(prisma, storage), () => cleanOutputs(prisma, storage), () => purgeDeleted(prisma, storage), () => purgeLogs(prisma, logDays), () => purgeOAuth(prisma)],
);

// An absent Redis raises errors many times a second: one line is enough.
let lastNotificationError = 0;
const stopNotifications = startNotifications({
  prisma,
  redisUrl: process.env.REDIS_URL!,
  notify: async (event) => {
    await enqueueWebhook(prisma, event);
    await hub.notify(event);
  },
  onError: (error) => {
    if (Date.now() - lastNotificationError < 30_000) return;
    lastNotificationError = Date.now();
    void recordFailure(prisma, app.log, 'notification.failed', error);
  },
});

const stopWebhooks = webhooks.key ? startWebhooks({
  prisma, key: webhooks.key, named: webhooks.named,
  onError: (error) => recordFailure(prisma, app.log, 'webhook.failed', error),
}) : null;

await ensureBucket(s3, bucket);
const stopCloud = await startCloud(prisma, { ...storage, maxBytes }, () => app.log.error('elevenlabs.executor.failed'));

async function shutdown() {
  await stopCloud();
  await stopSweeper();
  await stopWebhooks?.();
  await stopNotifications();
  await app.close();
  await Promise.all([prisma.$disconnect(), redis.quit()]);
  s3.destroy();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? '3000') });
