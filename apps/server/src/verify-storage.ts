// Reads every ready file back from the storage and compares it with the database.
// Run after a restoration (docs/84): `npm run verify:storage`. Exit code 1 if anything differs.
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { PrismaClient } from '@prisma/client';
import type { AssetStorage } from './assets.js';

export type StorageFault = { assetId: string; fault: 'missing' | 'size_mismatch' | 'checksum_mismatch' };

export async function verifyStorage(prisma: PrismaClient, storage: Pick<AssetStorage, 's3' | 'bucket'>) {
  const faults: StorageFault[] = [];
  let checked = 0;
  let after: string | undefined;
  for (;;) {
    const assets = await prisma.asset.findMany({
      where: { state: 'ready', ...(after && { id: { gt: after } }) }, orderBy: { id: 'asc' }, take: 200,
    });
    if (assets.length === 0) return { checked, faults };
    for (const asset of assets) {
      checked += 1;
      const hash = createHash('sha256');
      let size = 0;
      try {
        const { Body } = await storage.s3.send(new GetObjectCommand({ Bucket: storage.bucket, Key: asset.objectKey }));
        for await (const chunk of Body as AsyncIterable<Uint8Array>) {
          hash.update(chunk);
          size += chunk.length;
        }
      } catch (error) {
        if ((error as { name?: string }).name !== 'NoSuchKey') throw error;
        faults.push({ assetId: asset.id, fault: 'missing' });
        continue;
      }
      if (size !== Number(asset.sizeBytes)) faults.push({ assetId: asset.id, fault: 'size_mismatch' });
      else if (hash.digest('hex') !== asset.sha256) faults.push({ assetId: asset.id, fault: 'checksum_mismatch' });
    }
    after = assets.at(-1)!.id;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const prisma = new PrismaClient();
  const s3 = new S3Client({
    endpoint: process.env.S3_ENDPOINT_INTERNAL!, region: 'us-east-1', forcePathStyle: true,
    credentials: { accessKeyId: process.env.S3_ACCESS_KEY!, secretAccessKey: process.env.S3_SECRET_KEY! },
  });
  try {
    const result = await verifyStorage(prisma, { s3, bucket: process.env.S3_BUCKET || 'renderhub' });
    console.log(JSON.stringify(result));
    if (result.faults.length > 0) process.exitCode = 1;
  } finally {
    s3.destroy();
    await prisma.$disconnect();
  }
}
