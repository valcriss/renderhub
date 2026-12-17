// The files an attempt has to read, as short-lived download links.
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { PrismaClient } from '@prisma/client';
import { UPLOAD_URL_SECONDS, type AssetStorage } from './assets.js';
import { lockAttempt } from './attempts.js';
import { OutputRejected } from './outputs.js';

/** The caller must have authenticated the worker. */
export async function inputLinks(
  prisma: PrismaClient, storage: AssetStorage, proof: { workerId: string; attemptId: string; leaseToken: string },
) {
  const { signer, bucket } = storage;
  const links = await prisma.$transaction(async (tx) => {
    const { job } = await lockAttempt(tx, proof.workerId, proof.attemptId, proof.leaseToken);
    return tx.jobInput.findMany({
      where: { jobId: job.id }, include: { asset: true }, orderBy: [{ name: 'asc' }, { position: 'asc' }],
    });
  });
  if (links.length > 0 && !signer) throw new OutputRejected('storage_not_public', 'File transfer is not configured on this server');
  return Promise.all(links.map(async ({ name, position, asset }) => ({
    name, position, assetId: asset.id, contentType: asset.contentType,
    sizeBytes: Number(asset.sizeBytes), sha256: asset.sha256,
    url: await getSignedUrl(signer!, new GetObjectCommand({ Bucket: bucket, Key: asset.objectKey }), { expiresIn: UPLOAD_URL_SECONDS }),
  })));
}
