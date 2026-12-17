import { PrismaClient } from '@prisma/client';
import { Redis } from 'ioredis';
import { ListBucketsCommand, S3Client } from '@aws-sdk/client-s3';
import { createApp } from './app.js';

const required = ['DATABASE_URL', 'REDIS_URL', 'S3_ENDPOINT_INTERNAL', 'S3_ACCESS_KEY', 'S3_SECRET_KEY'] as const;
for (const name of required) {
  if (!process.env[name]) throw new Error(`Missing ${name}`);
}

const prisma = new PrismaClient();
const redis = new Redis(process.env.REDIS_URL!, { lazyConnect: true, maxRetriesPerRequest: 1 });
const s3 = new S3Client({
  endpoint: process.env.S3_ENDPOINT_INTERNAL!,
  region: 'us-east-1',
  credentials: { accessKeyId: process.env.S3_ACCESS_KEY!, secretAccessKey: process.env.S3_SECRET_KEY! },
  forcePathStyle: true,
  requestChecksumCalculation: 'WHEN_REQUIRED',
});

const app = createApp(async () => {
  await Promise.all([
      prisma.$queryRaw`SELECT 1`,
      redis.ping(),
      s3.send(new ListBucketsCommand({})),
  ]);
}, true);

async function shutdown() {
  await app.close();
  await Promise.all([prisma.$disconnect(), redis.quit()]);
  s3.destroy();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? '3000') });
