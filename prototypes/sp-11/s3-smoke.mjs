import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  S3Client, CreateBucketCommand, PutObjectCommand, GetObjectCommand,
  CreateMultipartUploadCommand, UploadPartCommand, CompleteMultipartUploadCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const credentialsPath = process.env.SP11_CREDENTIALS_FILE;
assert.ok(credentialsPath, 'SP11_CREDENTIALS_FILE is required');
const storedCredentials = JSON.parse(readFileSync(credentialsPath, 'utf8'));
const credentials = { accessKeyId: storedCredentials.accessKey, secretAccessKey: storedCredentials.secretKey };
const endpoint = process.env.SP11_ENDPOINT ?? 'http://127.0.0.1:18333';
const client = new S3Client({ endpoint, region: 'us-east-1', credentials, forcePathStyle: true, requestChecksumCalculation: 'WHEN_REQUIRED' });
const bucket = 'renderhub-sp11';
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const asBytes = async (body) => Buffer.from(await body.transformToByteArray());

if (process.env.SP11_EXPECTED_SHA256) {
  const persisted = await client.send(new GetObjectCommand({ Bucket: bucket, Key: 'multipart.bin' }));
  assert.equal(sha256(await asBytes(persisted.Body)), process.env.SP11_EXPECTED_SHA256);
  console.log(JSON.stringify({ persistence: 'PASS' }));
  process.exit(0);
}

if (process.env.SP11_REPORT_SHA256) {
  const persisted = await client.send(new GetObjectCommand({ Bucket: bucket, Key: 'multipart.bin' }));
  console.log(sha256(await asBytes(persisted.Body)));
  process.exit(0);
}

try {
  await client.send(new CreateBucketCommand({ Bucket: bucket }));
} catch (error) {
  if (error.name !== 'BucketAlreadyOwnedByYou') throw error;
}

const single = randomBytes(1024 * 1024);
const putUrl = await getSignedUrl(client, new PutObjectCommand({ Bucket: bucket, Key: 'single.bin' }), { expiresIn: 60 });
let response = await fetch(putUrl, { method: 'PUT', body: single });
if (response.status !== 200) throw new Error(`presigned PUT: ${response.status} ${await response.text()}`);
const getUrl = await getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: 'single.bin' }), { expiresIn: 60 });
response = await fetch(getUrl);
if (response.status !== 200) throw new Error(`presigned GET: ${response.status} ${await response.text()}`);
assert.equal(sha256(Buffer.from(await response.arrayBuffer())), sha256(single));

let rejectedBadChecksum = false;
try {
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: 'bad-checksum.bin', Body: single, ChecksumSHA256: Buffer.alloc(32).toString('base64') }));
} catch (error) {
  rejectedBadChecksum = error.name === 'BadDigest' || error.name === 'InvalidRequest';
}
assert.ok(rejectedBadChecksum, 'storage must reject an incorrect SHA-256 checksum');

const multipart = randomBytes(11 * 1024 * 1024);
const started = await client.send(new CreateMultipartUploadCommand({ Bucket: bucket, Key: 'multipart.bin' }));
assert.ok(started.UploadId);
const parts = [];
for (let index = 0; index < 3; index++) {
  const body = multipart.subarray(index * 5 * 1024 * 1024, (index + 1) * 5 * 1024 * 1024);
  const uploaded = await client.send(new UploadPartCommand({ Bucket: bucket, Key: 'multipart.bin', UploadId: started.UploadId, PartNumber: index + 1, Body: body }));
  assert.ok(uploaded.ETag);
  parts.push({ ETag: uploaded.ETag, PartNumber: index + 1 });
}
await client.send(new CompleteMultipartUploadCommand({ Bucket: bucket, Key: 'multipart.bin', UploadId: started.UploadId, MultipartUpload: { Parts: parts } }));
const downloaded = await client.send(new GetObjectCommand({ Bucket: bucket, Key: 'multipart.bin' }));
assert.equal(sha256(await asBytes(downloaded.Body)), sha256(multipart));
const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: 'multipart.bin', ChecksumMode: 'ENABLED' }));
console.log(JSON.stringify({ presignedPutGet: 'PASS', badChecksumRejected: 'PASS', multipart: 'PASS', bytes: multipart.length, multipartSha256: sha256(multipart), headChecksumSHA256: head.ChecksumSHA256 ?? null }));
