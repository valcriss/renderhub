// Import of client files: signed upload to a staging object, verified copy, READY.
import { createHash, randomUUID } from 'node:crypto';
import {
  CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command,
  PutObjectCommand, type S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Prisma, Asset, PrismaClient } from '@prisma/client';
import { looksLike } from './media-types.js';
import { findOwnedAsset } from './ownership.js';

/** `signer` carries the endpoint reachable by clients and only signs; null if not configured. */
export type AssetStorage = { s3: S3Client; signer: S3Client | null; bucket: string };

export const DEFAULT_MAX_ASSET_BYTES = 1024 ** 3;
export const UPLOAD_URL_SECONDS = 900;
export const DOWNLOAD_URL_SECONDS = 300;
export const STAGING_LIFETIME_MS = 24 * 3600_000;

export class UploadRejected extends Error {
  constructor(readonly code: 'upload_missing' | 'size_mismatch' | 'checksum_mismatch' | 'type_mismatch', title: string) {
    super(title);
  }
}

export const stagingKey = (assetId: string) => `staging/${assetId}`;
export const remove = (storage: AssetStorage, key: string) =>
  storage.s3.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: key }));

export function assetView(asset: Asset) {
  return {
    id: asset.id, name: asset.name, contentType: asset.contentType, sizeBytes: Number(asset.sizeBytes),
    sha256: asset.sha256, state: asset.state, originJobId: asset.originJobId,
    createdAt: asset.createdAt.toISOString(), metadata: asset.metadata,
  };
}

/** The caller authenticates the application and bounds the in-memory file before admission. */
export async function storeBuffer(
  prisma: PrismaClient, storage: AssetStorage, applicationId: string, name: string, contentType: string, content: Buffer,
) {
  const id = randomUUID();
  const asset = await prisma.asset.create({
    data: {
      id, applicationId, objectKey: `assets/${id}`, name, contentType,
      sizeBytes: BigInt(content.length), sha256: createHash('sha256').update(content).digest('hex'),
    },
  });
  await storage.s3.send(new PutObjectCommand({ Bucket: storage.bucket, Key: stagingKey(id), Body: content, ContentType: contentType }));
  return completeUpload(prisma, storage, asset);
}

export async function startUpload(
  prisma: PrismaClient, storage: AssetStorage & { signer: S3Client }, applicationId: string,
  file: { name: string; contentType: string; sizeBytes: number; sha256: string },
) {
  const id = randomUUID();
  const asset = await prisma.asset.create({
    // The name is a label only: keys are made of identifiers.
    data: { id, applicationId, objectKey: `assets/${id}`, ...file, sizeBytes: BigInt(file.sizeBytes) },
  });
  // Signing the length and type binds the URL to the declared file.
  const uploadUrl = await getSignedUrl(storage.signer, new PutObjectCommand({
    Bucket: storage.bucket, Key: stagingKey(id), ContentType: file.contentType, ContentLength: file.sizeBytes,
  }), { expiresIn: UPLOAD_URL_SECONDS, signableHeaders: new Set(['content-type', 'content-length']) });
  return {
    uploadId: asset.id, method: 'PUT' as const, uploadUrl, headers: { 'content-type': file.contentType },
    expiresAt: new Date(Date.now() + UPLOAD_URL_SECONDS * 1000).toISOString(), multipart: false,
  };
}

async function inspect(storage: AssetStorage, key: string) {
  const { Body } = await storage.s3.send(new GetObjectCommand({ Bucket: storage.bucket, Key: key }));
  const hash = createHash('sha256');
  let size = 0;
  let head = Buffer.alloc(0);
  for await (const chunk of Body as AsyncIterable<Uint8Array>) {
    hash.update(chunk);
    size += chunk.length;
    if (head.length < 4096) head = Buffer.concat([head, chunk.subarray(0, 4096 - head.length)]);
  }
  return { size, head, sha256: hash.digest('hex') };
}

/**
 * Copies the staging object to a key no signed URL can reach, then checks that
 * copy against the declaration. Returns its key; the caller decides to keep it.
 */
export async function verifiedCopy(storage: AssetStorage, asset: Asset): Promise<string> {
  // One key per completion: two of them never overwrite each other.
  const objectKey = `assets/${asset.id}/${randomUUID()}`;
  await storage.s3.send(new CopyObjectCommand({
    Bucket: storage.bucket, Key: objectKey, CopySource: `${storage.bucket}/${stagingKey(asset.id)}`,
  }));
  let valid = false;
  try {
    const found = await inspect(storage, objectKey);
    if (BigInt(found.size) !== asset.sizeBytes || found.sha256 !== asset.sha256) {
      throw new UploadRejected('checksum_mismatch', 'The content differs from the declared SHA-256');
    }
    if (!looksLike(asset.contentType, found.head)) {
      throw new UploadRejected('type_mismatch', 'The content does not match the declared type');
    }
    valid = true;
    return objectKey;
  } finally {
    if (!valid) await remove(storage, objectKey);
  }
}

/**
 * Verifies the uploaded bytes and makes the asset READY. The verified object is
 * a copy that no signed URL can reach: the client cannot change it afterwards.
 * Null if the asset is gone.
 */
export async function completeUpload(prisma: PrismaClient, storage: AssetStorage, asset: Asset): Promise<Asset | null> {
  if (asset.state === 'ready') return asset;
  if (asset.state !== 'staging') return null;
  const source = stagingKey(asset.id);
  const head = await storage.s3.send(new HeadObjectCommand({ Bucket: storage.bucket, Key: source })).catch((error) => {
    if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode !== 404) throw error;
    return null;
  });
  if (!head) {
    // A concurrent completion may have just removed the staging object.
    const current = await prisma.asset.findUnique({ where: { id: asset.id } });
    if (current?.state === 'ready') return current;
    throw new UploadRejected('upload_missing', 'Nothing was uploaded');
  }
  if (BigInt(head.ContentLength ?? -1) !== asset.sizeBytes) {
    throw new UploadRejected('size_mismatch', 'The size differs from the declared one');
  }
  const objectKey = await verifiedCopy(storage, asset);
  let kept = false;
  try {
    const promoted = await prisma.asset.updateMany({ where: { id: asset.id, state: 'staging' }, data: { state: 'ready', objectKey } });
    kept = promoted.count === 1;
  } finally {
    if (!kept) await remove(storage, objectKey);
  }
  const current = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
  if (current.state !== 'ready') return null;
  await remove(storage, source);
  return current;
}

/** Forgets the imports never completed, and whatever still sits in staging. */
export async function cleanStaging(prisma: PrismaClient, storage: AssetStorage, lifetimeMs = STAGING_LIFETIME_MS) {
  const limit = new Date(Date.now() - lifetimeMs);
  const abandoned = { state: 'staging' as const, originJobId: null, createdAt: { lt: limit } };
  const ids = (await prisma.asset.findMany({ where: abandoned, select: { id: true }, take: 100 })).map((asset) => asset.id);
  await prisma.asset.updateMany({ where: { id: { in: ids }, state: 'staging' }, data: { state: 'deleting' } });
  await prisma.asset.updateMany({ where: { id: { in: ids }, state: 'deleting' }, data: { state: 'deleted' } });
  const listed = await storage.s3.send(new ListObjectsV2Command({ Bucket: storage.bucket, Prefix: 'staging/' }));
  for (const object of listed.Contents ?? []) {
    if (object.Key && object.LastModified && object.LastModified < limit) await remove(storage, object.Key);
  }
}

/** Only media a browser plays or shows may be opened in the page. */
export const isPreviewable = (contentType: string) => /^(image|audio|video)\//.test(contentType);

const attachmentName = (name: string) => {
  const plain = name.replace(/[^\x20-\x7e]|["\\;]/g, '_');
  return `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
};

/** A short-lived read link on the verified object. The link is a secret: it is never stored. */
export async function downloadLink(storage: AssetStorage & { signer: S3Client }, asset: Asset, inline: boolean) {
  const url = await getSignedUrl(storage.signer, new GetObjectCommand({
    Bucket: storage.bucket, Key: asset.objectKey, ResponseContentType: asset.contentType,
    ResponseContentDisposition: inline ? 'inline' : attachmentName(asset.name),
  }), { expiresIn: DOWNLOAD_URL_SECONDS });
  return { url, expiresAt: new Date(Date.now() + DOWNLOAD_URL_SECONDS * 1000).toISOString() };
}

export class AssetInUse extends Error {}

/**
 * Turns a ready asset into a tombstone to purge. A job that names the asset, even
 * a finished one, protects it: the history of jobs stays reproducible.
 * Null if the asset is not ready; the row stays so that its id is never reused.
 */
export async function deleteAsset(
  prisma: PrismaClient, applicationId: string, id: string, record?: (tx: Prisma.TransactionClient) => Promise<unknown>,
) {
  // Also rejects a malformed id before it reaches the raw query.
  if (!await findOwnedAsset(prisma, applicationId, id)) return null;
  return prisma.$transaction(async (tx) => {
    // Takes the lock that a job submission waits on, then reads again.
    await tx.$queryRaw`SELECT 1 FROM "assets" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const asset = await tx.asset.findFirst({ where: { id, applicationId } });
    if (asset?.state !== 'ready') return null;
    if (await tx.jobInput.count({ where: { assetId: id } }) > 0) throw new AssetInUse();
    // The recording of a voice that can still be used.
    if (await tx.voiceProfile.count({ where: { referenceAssetId: id, disabledAt: null } }) > 0) throw new AssetInUse();
    await record?.(tx);
    return tx.asset.update({ where: { id }, data: { state: 'deleting' } });
  });
}

/** Removes the objects of deleted assets, then marks the tombstone. A failure is retried at the next sweep. */
export async function purgeDeleted(prisma: PrismaClient, storage: AssetStorage) {
  // Outputs of workers also own staging parts: cleanOutputs purges them.
  const left = await prisma.asset.findMany({ where: { state: 'deleting', upload: null }, take: 100 });
  for (const asset of left) {
    await remove(storage, asset.objectKey);
    await remove(storage, stagingKey(asset.id));
    await prisma.asset.updateMany({ where: { id: asset.id, state: 'deleting' }, data: { state: 'deleted' } });
  }
}
