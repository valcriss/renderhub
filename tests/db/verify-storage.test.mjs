import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { ensureBucket } from '../../apps/server/src/storage.ts';
import { verifyStorage } from '../../apps/server/src/verify-storage.ts';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const { S3Client, PutObjectCommand } = server('@aws-sdk/client-s3');

test('a ready file that is missing, shortened or altered is reported; an intact one is not', async () => {
  const prisma = new PrismaClient();
  const s3 = new S3Client({
    endpoint: process.env.S3_ENDPOINT, region: 'us-east-1', forcePathStyle: true, requestChecksumCalculation: 'WHEN_REQUIRED',
    credentials: { accessKeyId: process.env.S3_ACCESS_KEY, secretAccessKey: process.env.S3_SECRET_KEY },
  });
  const storage = { s3, bucket: 'renderhub-verify' };
  try {
    await ensureBucket(s3, storage.bucket);
    const { id: applicationId } = await prisma.application.create({ data: { name: randomUUID() } });
    const content = Buffer.from('fictional content');
    const add = async (stored) => {
      const id = randomUUID();
      const objectKey = `assets/${id}`;
      await prisma.asset.create({ data: {
        id, applicationId, objectKey, name: 'file.png', contentType: 'image/png', state: 'ready',
        sizeBytes: BigInt(content.length), sha256: createHash('sha256').update(content).digest('hex'),
      } });
      if (stored) await s3.send(new PutObjectCommand({ Bucket: storage.bucket, Key: objectKey, Body: stored }));
      return id;
    };
    const intact = await add(content);
    const missing = await add(null);
    const shortened = await add(content.subarray(1));
    const altered = await add(Buffer.from('fictional contenT'));
    const { checked, faults } = await verifyStorage(prisma, storage);
    assert.ok(checked >= 4);
    const found = Object.fromEntries(faults.map(({ assetId, fault }) => [assetId, fault]));
    assert.deepEqual(
      [found[intact], found[missing], found[shortened], found[altered]],
      [undefined, 'missing', 'size_mismatch', 'checksum_mismatch'],
    );
  } finally {
    s3.destroy();
    await prisma.$disconnect();
  }
});
