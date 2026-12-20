// Results of a worker: resumable upload scoped to its attempt, then one atomic commit.
// The caller must have authenticated the worker.
import { randomUUID } from 'node:crypto';
import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, ListPartsCommand,
  PutObjectCommand, UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Prisma, PrismaClient } from '@prisma/client';
import {
  DEFAULT_MAX_ASSET_BYTES, remove, stagingKey, UPLOAD_URL_SECONDS, UploadRejected, verifiedCopy, type AssetStorage,
} from './assets.js';
import { lockAttempt } from './attempts.js';
import { ACCEPTED_TYPES } from './media-types.js';
import type { OperationDefinition } from './operation-contract.js';
import { addOutboxEvent } from './outbox.js';

export const DEFAULT_PART_BYTES = 64 * 1024 ** 2;
const MAX_OUTPUTS = 100;

export type OutputStorage = AssetStorage & { partBytes?: number; maxBytes?: number };
export type OutputFile = { outputName: string; name: string; contentType: string; sizeBytes: number; sha256: string };

export class OutputRejected extends Error {
  constructor(readonly code: 'invalid_output' | 'too_large' | 'outputs_incomplete' | 'storage_not_public', title: string) {
    super(title);
  }
}

type Db = Prisma.TransactionClient;
type Proof = { workerId: string; attemptId: string; leaseToken: string };
const fenced = (tx: Db, proof: Proof, allowSucceeded = false) =>
  lockAttempt(tx, proof.workerId, proof.attemptId, proof.leaseToken, allowSucceeded);

async function declaredOutputs(tx: Db, job: { operationId: string; operationVersion: string }) {
  const version = await tx.operationVersion.findUniqueOrThrow({
    where: { operationId_version: { operationId: job.operationId, version: job.operationVersion } },
  });
  return (version.definition as unknown as OperationDefinition).outputs;
}

/** The upload of this file in this attempt, created on the first call. */
function register(prisma: PrismaClient, proof: Proof, file: OutputFile, maxBytes: number) {
  return prisma.$transaction(async (tx) => {
    const { job } = await fenced(tx, proof);
    const declared = (await declaredOutputs(tx, job)).find((output) => output.name === file.outputName);
    if (!declared || !declared.mimeTypes.includes(file.contentType) || !ACCEPTED_TYPES.includes(file.contentType)
        || !/^[a-f0-9]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 1
        || file.name.length < 1 || file.name.length > 255 || /\p{Cc}|\p{Surrogate}/u.test(file.name)) {
      throw new OutputRejected('invalid_output', 'The file is not an output of this operation');
    }
    if (file.sizeBytes > maxBytes) throw new OutputRejected('too_large', 'The file exceeds the size limit');

    const existing = await tx.workerUpload.findMany({
      where: { attemptId: proof.attemptId, asset: { state: 'staging' } }, include: { asset: true },
    });
    const same = existing.find((upload) => upload.outputName === file.outputName && upload.asset.sha256 === file.sha256
      && upload.asset.sizeBytes === BigInt(file.sizeBytes) && upload.asset.contentType === file.contentType);
    if (same) return same;
    const siblings = existing.filter((upload) => upload.outputName === file.outputName);
    // A single output declared again replaces the previous file.
    if (!declared.multiple && siblings.length > 0) {
      await tx.asset.updateMany({ where: { id: { in: siblings.map((upload) => upload.assetId) } }, data: { state: 'deleting' } });
    } else if (existing.length >= MAX_OUTPUTS) {
      throw new OutputRejected('invalid_output', `An attempt has at most ${MAX_OUTPUTS} files`);
    }
    const id = randomUUID();
    await tx.asset.create({
      data: {
        id, applicationId: job.applicationId, originJobId: job.id, objectKey: `assets/${id}`,
        name: file.name, contentType: file.contentType, sizeBytes: BigInt(file.sizeBytes), sha256: file.sha256,
      },
    });
    return tx.workerUpload.create({
      data: { assetId: id, attemptId: proof.attemptId, outputName: file.outputName }, include: { asset: true },
    });
  });
}

/** A server executor writes directly to staging. Verification and publication are shared with agents. */
export async function serverOutput(prisma: PrismaClient, storage: OutputStorage, proof: Proof, file: OutputFile, body: Buffer) {
  const upload = await register(prisma, proof, file, storage.maxBytes ?? DEFAULT_MAX_ASSET_BYTES);
  await storage.s3.send(new PutObjectCommand({
    Bucket: storage.bucket, Key: stagingKey(upload.assetId), ContentType: file.contentType, Body: body,
  }));
  await verifyOutput(prisma, storage, proof, upload.assetId);
  return completeAttempt(prisma, proof);
}

async function uploadedParts(storage: AssetStorage, key: string, uploadId: string) {
  const parts: { PartNumber: number; ETag: string; Size: number }[] = [];
  let marker: string | undefined;
  do {
    const page = await storage.s3.send(new ListPartsCommand({
      Bucket: storage.bucket, Key: key, UploadId: uploadId, ...(marker && { PartNumberMarker: marker }),
    }));
    for (const part of page.Parts ?? []) parts.push({ PartNumber: part.PartNumber!, ETag: part.ETag!, Size: part.Size! });
    marker = page.IsTruncated ? page.NextPartNumberMarker : undefined;
  } while (marker);
  return parts;
}

/**
 * Gives the signed URLs of what is still missing. Calling it again resumes an
 * interrupted transfer and renews the URLs, without computing anything again.
 */
export async function prepareOutput(prisma: PrismaClient, storage: OutputStorage, proof: Proof, file: OutputFile) {
  const { signer, bucket } = storage;
  if (!signer) throw new OutputRejected('storage_not_public', 'File transfer is not configured on this server');
  let upload = await register(prisma, proof, file, storage.maxBytes ?? DEFAULT_MAX_ASSET_BYTES);
  const uploadId = upload.assetId;
  if (upload.verifiedAt) return { uploadId, verified: true as const, parts: [] };

  const key = stagingKey(uploadId);
  const partBytes = storage.partBytes ?? DEFAULT_PART_BYTES;
  const size = file.sizeBytes;
  const expiresAt = new Date(Date.now() + UPLOAD_URL_SECONDS * 1000).toISOString();
  // The signed length binds each URL to the size of what it receives.
  const signing = (...headers: string[]) => ({ expiresIn: UPLOAD_URL_SECONDS, signableHeaders: new Set(headers) });

  if (size <= partBytes) {
    const url = await getSignedUrl(signer, new PutObjectCommand({
      Bucket: bucket, Key: key, ContentType: file.contentType, ContentLength: size,
    }), signing('content-type', 'content-length'));
    return {
      uploadId, verified: false as const, multipart: false, expiresAt,
      parts: [{ partNumber: 1, offset: 0, length: size, url, headers: { 'content-type': file.contentType } }],
    };
  }

  if (!upload.multipartId) {
    const created = await storage.s3.send(new CreateMultipartUploadCommand({ Bucket: bucket, Key: key, ContentType: file.contentType }));
    const taken = await prisma.workerUpload.updateMany({
      where: { assetId: uploadId, multipartId: null }, data: { multipartId: created.UploadId! },
    });
    // A concurrent call was first: its multipart upload is the one to fill.
    if (taken.count === 0) {
      await storage.s3.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: created.UploadId! }));
    }
    upload = await prisma.workerUpload.findUniqueOrThrow({ where: { assetId: uploadId }, include: { asset: true } });
  }
  const multipartId = upload.multipartId!;
  const present = await uploadedParts(storage, key, multipartId);
  const parts = [];
  for (let partNumber = 1, offset = 0; offset < size; partNumber += 1, offset += partBytes) {
    const length = Math.min(partBytes, size - offset);
    if (present.some((part) => part.PartNumber === partNumber && part.Size === length)) continue;
    const url = await getSignedUrl(signer, new UploadPartCommand({
      Bucket: bucket, Key: key, UploadId: multipartId, PartNumber: partNumber, ContentLength: length,
    }), signing('content-length'));
    parts.push({ partNumber, offset, length, url, headers: {} });
  }
  return { uploadId, verified: false as const, multipart: true, expiresAt, parts };
}

/** Assembles and verifies one file. It stays in staging until the attempt commits. */
export async function verifyOutput(prisma: PrismaClient, storage: OutputStorage, proof: Proof, uploadId: string) {
  const upload = await prisma.$transaction(async (tx) => {
    await fenced(tx, proof);
    return tx.workerUpload.findFirst({
      where: { assetId: uploadId, attemptId: proof.attemptId, asset: { state: 'staging' } }, include: { asset: true },
    });
  });
  if (!upload) throw new OutputRejected('invalid_output', 'Unknown upload of this attempt');
  if (upload.verifiedAt) return;

  const key = stagingKey(uploadId);
  if (upload.multipartId) {
    const parts = await uploadedParts(storage, key, upload.multipartId).catch((error) => {
      // Already assembled by an earlier call whose answer was lost.
      if ((error as { name?: string }).name !== 'NoSuchUpload') throw error;
      return null;
    });
    if (parts) {
      if (BigInt(parts.reduce((total, part) => total + part.Size, 0)) !== upload.asset.sizeBytes) {
        throw new UploadRejected('size_mismatch', 'Some parts are missing');
      }
      await storage.s3.send(new CompleteMultipartUploadCommand({
        Bucket: storage.bucket, Key: key, UploadId: upload.multipartId,
        MultipartUpload: { Parts: parts.map(({ PartNumber, ETag }) => ({ PartNumber, ETag })) },
      }));
    }
  }
  let objectKey: string;
  try {
    objectKey = await verifiedCopy(storage, upload.asset);
  } catch (error) {
    // Wrong bytes: the next call starts the transfer again.
    if (error instanceof UploadRejected) {
      await remove(storage, key);
      await prisma.workerUpload.update({ where: { assetId: uploadId }, data: { multipartId: null } });
    }
    throw error;
  }
  let kept = false;
  try {
    // Fenced again: the lease may have been lost while the file was read.
    kept = await prisma.$transaction(async (tx) => {
      await fenced(tx, proof);
      const first = await tx.workerUpload.updateMany({
        where: { assetId: uploadId, verifiedAt: null }, data: { verifiedAt: new Date() },
      });
      if (first.count === 0) return false;
      await tx.asset.update({ where: { id: uploadId }, data: { objectKey } });
      return true;
    });
  } finally {
    if (!kept) await remove(storage, objectKey);
  }
  await remove(storage, key);
}

/**
 * Publishes every verified output at once and completes the job. Repeating it
 * after a lost answer succeeds. A requested cancellation refuses the result.
 */
export function completeAttempt(prisma: PrismaClient, proof: Proof) {
  return prisma.$transaction(async (tx) => {
    const attempt = await fenced(tx, proof, true);
    const { job } = attempt;
    if (attempt.status === 'succeeded') return { completed: true, cancelRequested: false };
    if (job.cancelRequested) return { completed: false, cancelRequested: true };

    const uploads = await tx.workerUpload.findMany({
      where: { attemptId: attempt.id, verifiedAt: { not: null }, asset: { state: 'staging' } },
      orderBy: [{ outputName: 'asc' }, { verifiedAt: 'asc' }, { assetId: 'asc' }],
    });
    const missing = (await declaredOutputs(tx, job))
      .filter((output) => output.required && !uploads.some((upload) => upload.outputName === output.name));
    if (missing.length > 0 || uploads.length === 0) {
      throw new OutputRejected('outputs_incomplete', 'A required output has not been verified');
    }

    const move = (state: 'running' | 'uploading') => tx.job.update({ where: { id: job.id }, data: { state } });
    if (job.state === 'assigned') await move('running');
    if (job.state !== 'uploading') await move('uploading');
    await tx.asset.updateMany({ where: { id: { in: uploads.map((upload) => upload.assetId) } }, data: { state: 'ready' } });
    const now = new Date();
    await tx.attempt.update({ where: { id: attempt.id }, data: { status: 'succeeded', endedAt: now } });
    await tx.job.update({
      where: { id: job.id },
      data: { state: 'completed', progress: 100, completedAt: now, errorCode: null, errorMessage: null },
    });
    await tx.jobOutput.createMany({
      data: uploads.map((upload, index) => ({
        jobId: job.id, applicationId: job.applicationId, attemptId: attempt.id, assetId: upload.assetId,
        name: upload.outputName,
        position: index - uploads.findIndex((other) => other.outputName === upload.outputName),
      })),
    });
    await addOutboxEvent(tx, { type: 'job.completed', jobId: job.id, applicationId: job.applicationId, payload: {} });
    return { completed: true, cancelRequested: false };
  });
}

/** Removes what ended attempts and replaced files left behind. */
export async function cleanOutputs(prisma: PrismaClient, storage: AssetStorage) {
  const left = await prisma.workerUpload.findMany({
    where: { OR: [{ asset: { state: 'deleting' } }, { asset: { state: 'staging' }, attempt: { status: { not: 'active' } } }] },
    include: { asset: true }, take: 100,
  });
  for (const { assetId, multipartId, verifiedAt, asset } of left) {
    const key = stagingKey(assetId);
    if (multipartId) {
      await storage.s3.send(new AbortMultipartUploadCommand({ Bucket: storage.bucket, Key: key, UploadId: multipartId }))
        .catch((error) => { if ((error as { name?: string }).name !== 'NoSuchUpload') throw error; });
    }
    await remove(storage, key);
    if (verifiedAt) await remove(storage, asset.objectKey);
    if (asset.state === 'staging') await prisma.asset.update({ where: { id: assetId }, data: { state: 'deleting' } });
    await prisma.asset.update({ where: { id: assetId }, data: { state: 'deleted' } });
  }
}
