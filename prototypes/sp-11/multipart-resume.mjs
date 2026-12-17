import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  S3Client, CreateBucketCommand, CreateMultipartUploadCommand, UploadPartCommand,
  ListPartsCommand, CompleteMultipartUploadCommand, GetObjectCommand,
  AbortMultipartUploadCommand, ListMultipartUploadsCommand,
} from '@aws-sdk/client-s3';

const [mode, statePath] = process.argv.slice(2);
assert.ok(['start', 'resume'].includes(mode) && statePath, 'usage: node multipart-resume.mjs start|resume state.json');
const credentialsPath = process.env.SP11_CREDENTIALS_FILE;
assert.ok(credentialsPath, 'SP11_CREDENTIALS_FILE is required');
const storedCredentials = JSON.parse(readFileSync(credentialsPath, 'utf8'));
const client = new S3Client({
  endpoint: process.env.SP11_ENDPOINT ?? 'http://127.0.0.1:18333',
  region: 'us-east-1',
  credentials: { accessKeyId: storedCredentials.accessKey, secretAccessKey: storedCredentials.secretKey },
  forcePathStyle: true,
  requestChecksumCalculation: 'WHEN_REQUIRED',
});
const bucket = 'renderhub-sp11';
const key = 'resumed.bin';
const size = 11 * 1024 * 1024;
const partSize = 5 * 1024 * 1024;
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

if (mode === 'start') {
  try {
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
  } catch (error) {
    if (error.name !== 'BucketAlreadyOwnedByYou') throw error;
  }
  const data = randomBytes(size);
  const started = await client.send(new CreateMultipartUploadCommand({ Bucket: bucket, Key: key }));
  assert.ok(started.UploadId);
  const uploaded = await client.send(new UploadPartCommand({ Bucket: bucket, Key: key, UploadId: started.UploadId, PartNumber: 1, Body: data.subarray(0, partSize) }));
  assert.ok(uploaded.ETag);
  writeFileSync(`${statePath}.data`, data, { flag: 'wx' });
  writeFileSync(statePath, JSON.stringify({ uploadId: started.UploadId, firstPartETag: uploaded.ETag, sha256: sha256(data), key }), { flag: 'wx' });
  console.log(JSON.stringify({ mode, firstPart: 'PASS', bytes: data.length }));
  process.exit(0);
}

const state = JSON.parse(readFileSync(statePath, 'utf8'));
const data = readFileSync(`${statePath}.data`);
assert.equal(sha256(data), state.sha256);
const listed = await client.send(new ListPartsCommand({ Bucket: bucket, Key: state.key, UploadId: state.uploadId }));
assert.equal(listed.Parts?.length, 1);
assert.equal(listed.Parts[0].ETag, state.firstPartETag);
const parts = [{ ETag: state.firstPartETag, PartNumber: 1 }];
for (let index = 1; index < 3; index++) {
  const uploaded = await client.send(new UploadPartCommand({ Bucket: bucket, Key: state.key, UploadId: state.uploadId, PartNumber: index + 1, Body: data.subarray(index * partSize, (index + 1) * partSize) }));
  assert.ok(uploaded.ETag);
  parts.push({ ETag: uploaded.ETag, PartNumber: index + 1 });
}
await client.send(new CompleteMultipartUploadCommand({ Bucket: bucket, Key: state.key, UploadId: state.uploadId, MultipartUpload: { Parts: parts } }));
const downloaded = await client.send(new GetObjectCommand({ Bucket: bucket, Key: state.key }));
assert.equal(sha256(Buffer.from(await downloaded.Body.transformToByteArray())), state.sha256);
console.log(JSON.stringify({ resumeAcrossProcesses: 'PASS', sha256: state.sha256 }));

const abandoned = await client.send(new CreateMultipartUploadCommand({ Bucket: bucket, Key: 'abandoned.bin' }));
assert.ok(abandoned.UploadId);
await client.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: 'abandoned.bin', UploadId: abandoned.UploadId }));
const remaining = await client.send(new ListMultipartUploadsCommand({ Bucket: bucket }));
assert.ok(!(remaining.Uploads ?? []).some((upload) => upload.UploadId === abandoned.UploadId));
console.log(JSON.stringify({ abortAbandonedUpload: 'PASS' }));
