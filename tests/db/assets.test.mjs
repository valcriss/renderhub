import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createApiKey } from '../../apps/server/src/api-keys.ts';
import { cleanStaging, purgeDeleted } from '../../apps/server/src/assets.ts';
import { clientApi } from '../../apps/server/src/client-api.ts';
import { clientAssets } from '../../apps/server/src/client-assets.ts';
import { submitJob } from '../../apps/server/src/jobs.ts';
import { ensureBucket } from '../../apps/server/src/storage.ts';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const { S3Client, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand } = server('@aws-sdk/client-s3');
const Fastify = server('fastify');
const Ajv = server('ajv/dist/2020.js');
const addFormats = createRequire(import.meta.url)('ajv-formats');
const prisma = new PrismaClient();
const ajv = new Ajv({ strict: false });
addFormats(ajv);
const matchesContract = ajv.compile(JSON.parse(readFileSync(new URL('../../contracts/asset.schema.json', import.meta.url))));
const s3 = new S3Client({
  endpoint: process.env.S3_ENDPOINT, region: 'us-east-1', forcePathStyle: true, requestChecksumCalculation: 'WHEN_REQUIRED',
  credentials: { accessKeyId: process.env.S3_ACCESS_KEY, secretAccessKey: process.env.S3_SECRET_KEY },
});
const storage = { s3, signer: s3, bucket: 'renderhub-test' };
let app;
let closed;
let operationId;

before(async () => {
  await ensureBucket(s3, storage.bucket);
  const build = async (options) => {
    const built = Fastify();
    await built.register(clientApi, {
      prefix: '/api', prisma,
      routes: async (scope) => { await scope.register(clientAssets, { prisma, maxBytes: 1024, ...options }); },
    });
    return built;
  };
  app = await build({ storage });
  closed = await build({ storage: { ...storage, signer: null } });
  operationId = `mock.${randomUUID()}`;
  await prisma.operation.create({ data: { id: operationId, providerId: 'mock' } });
  const definition = {
    parameterSchema: { type: 'object', additionalProperties: false, properties: {} },
    inputs: [{ name: 'source', mimeTypes: ['image/png'], required: false }], outputs: [],
  };
  await prisma.operationVersion.create({ data: { operationId, version: '1.0.0', definition, status: 'published' } });
});
after(async () => {
  await Promise.all([app.close(), closed.close()]);
  s3.destroy();
  await prisma.$disconnect();
});

async function createClient(target = () => app) {
  const application = await prisma.application.create({ data: { name: randomUUID() } });
  const { key, prefix, secretHash } = createApiKey();
  await prisma.apiKey.create({ data: { applicationId: application.id, prefix, secretHash } });
  const call = (method, url, payload) => target().inject({
    method, url: `/api${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload && { payload }),
  });
  return { id: application.id, call };
}
const png = (size = 64) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(size - 8)]);
const sha256 = (content) => createHash('sha256').update(content).digest('hex');
const description = (content, change = {}) =>
  ({ name: 'fictional.png', contentType: 'image/png', sizeBytes: content.length, sha256: sha256(content), ...change });
const put = (upload, body) => fetch(upload.uploadUrl, { method: upload.method, headers: upload.headers, body });
const exists = (key) => s3.send(new HeadObjectCommand({ Bucket: storage.bucket, Key: key })).then(() => true, () => false);
const start = async (client, content, change) => (await client.call('POST', '/assets/uploads', description(content, change))).json();
const complete = (client, upload) => client.call('POST', `/assets/uploads/${upload.uploadId}/complete`);

test('a file is imported through a signed URL, verified, then listed', async () => {
  const client = await createClient();
  const content = png();
  const answer = await client.call('POST', '/assets/uploads', description(content, { name: '../../évasion.png' }));
  assert.equal(answer.statusCode, 201);
  const upload = answer.json();
  assert.equal((await client.call('GET', `/assets/${upload.uploadId}`)).json().state, 'staging');
  assert.equal((await client.call('GET', '/assets')).json().items.length, 0);
  assert.equal((await complete(client, upload)).statusCode, 409);
  assert.equal((await put(upload, content)).status, 200);

  const done = await complete(client, upload);
  assert.equal(done.statusCode, 200);
  const asset = done.json();
  assert.ok(matchesContract(asset), ajv.errorsText(matchesContract.errors));
  assert.deepEqual([asset.state, asset.sha256, asset.sizeBytes, asset.name], ['ready', sha256(content), 64, '../../évasion.png']);
  assert.equal((await complete(client, upload)).json().id, asset.id);
  assert.deepEqual((await client.call('GET', '/assets')).json().items.map((item) => item.id), [asset.id]);
  assert.equal((await client.call('GET', '/assets?contentType=audio/wav')).json().items.length, 0);

  const { objectKey } = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
  assert.match(objectKey, new RegExp(`^assets/${asset.id}/`));
  assert.ok(await exists(objectKey));
  assert.ok(!await exists(`staging/${asset.id}`));
  // The upload URL still works, but no longer reaches the verified object.
  assert.equal((await put(upload, png())).status, 200);
  const stored = await s3.send(new GetObjectCommand({ Bucket: storage.bucket, Key: objectKey }));
  assert.equal(sha256(Buffer.from(await stored.Body.transformToByteArray())), asset.sha256);
});

test('wrong content never becomes ready and leaves no verified object', async () => {
  const client = await createClient();
  const content = png();
  const swapped = await start(client, content);
  await put(swapped, png());
  assert.deepEqual((await complete(client, swapped)).json().code, 'checksum_mismatch');
  const text = Buffer.alloc(64, 'a');
  const disguised = await start(client, text);
  await put(disguised, text);
  assert.equal((await complete(client, disguised)).json().code, 'type_mismatch');
  // The signed length binds the URL.
  const longer = await start(client, content);
  assert.notEqual((await put(longer, png(65))).status, 200);
  await s3.send(new PutObjectCommand({ Bucket: storage.bucket, Key: `staging/${longer.uploadId}`, Body: png(65) }));
  assert.equal((await complete(client, longer)).json().code, 'size_mismatch');
  assert.equal(await prisma.asset.count({ where: { applicationId: client.id, state: 'ready' } }), 0);
  for (const upload of [swapped, disguised, longer]) {
    const listed = await s3.send(new ListObjectsV2Command({ Bucket: storage.bucket, Prefix: `assets/${upload.uploadId}` }));
    assert.equal(listed.KeyCount, 0);
  }
  // The right bytes can still be sent.
  await put(swapped, content);
  assert.equal((await complete(client, swapped)).statusCode, 200);
});

test('concurrent completions give one ready asset and one object', async () => {
  const client = await createClient();
  const content = png();
  const upload = await start(client, content);
  await put(upload, content);
  const answers = await Promise.all(Array.from({ length: 5 }, () => complete(client, upload)));
  assert.ok(answers.some((answer) => answer.statusCode === 200));
  assert.equal((await client.call('GET', `/assets/${upload.uploadId}`)).json().state, 'ready');
  const listed = await s3.send(new ListObjectsV2Command({ Bucket: storage.bucket, Prefix: `assets/${upload.uploadId}` }));
  assert.equal(listed.KeyCount, 1);
});

test('descriptions are strict and another application sees nothing', async () => {
  const [client, other] = [await createClient(), await createClient()];
  const content = png();
  const refused = [
    description(content, { contentType: 'image/svg+xml' }),
    description(content, { sizeBytes: '64' }),
    description(content, { sha256: 'x' }),
    description(content, { name: 'a\u0000b' }),
    description(content, { name: '\ud800' }),
    description(content, { path: '/etc/passwd' }),
  ];
  for (const body of refused) assert.equal((await client.call('POST', '/assets/uploads', body)).statusCode, 422, JSON.stringify(body));
  assert.equal((await client.call('POST', '/assets/uploads', description(content, { sizeBytes: 1025 }))).statusCode, 413);
  assert.equal((await (await createClient(() => closed)).call('POST', '/assets/uploads', description(content))).statusCode, 503);

  const upload = await start(client, content);
  await put(upload, content);
  assert.equal((await complete(other, upload)).statusCode, 404);
  assert.equal((await complete(client, upload)).statusCode, 200);
  assert.equal((await complete(other, upload)).statusCode, 404);
  assert.equal((await other.call('GET', `/assets/${upload.uploadId}`)).statusCode, 404);
  assert.equal((await other.call('GET', '/assets')).json().items.length, 0);
  assert.equal((await other.call('GET', `/assets?cursor=${upload.uploadId}`)).statusCode, 400);
});

test('abandoned imports are cleaned, ready assets are kept', async () => {
  const client = await createClient();
  const content = png();
  const [kept, abandoned] = [await start(client, content), await start(client, content)];
  await put(kept, content);
  await complete(client, kept);
  await put(abandoned, content);
  await cleanStaging(prisma, storage);
  assert.ok(await exists(`staging/${abandoned.uploadId}`));
  // Object dates have a granularity of one second.
  await cleanStaging(prisma, storage, -5000);
  assert.ok(!await exists(`staging/${abandoned.uploadId}`));
  assert.equal((await client.call('GET', `/assets/${abandoned.uploadId}`)).statusCode, 404);
  assert.equal((await complete(client, abandoned)).statusCode, 404);
  assert.equal((await client.call('GET', `/assets/${kept.uploadId}`)).json().state, 'ready');
});

const ready = async (client, content = png(), change) => {
  const upload = await start(client, content, change);
  await put(upload, content);
  assert.equal((await complete(client, upload)).statusCode, 200);
  return upload.uploadId;
};

test('a ready asset is downloaded or previewed through a short-lived link, for its owner only', async () => {
  const [client, other] = [await createClient(), await createClient()];
  const content = png(200);
  const id = await ready(client, content, { name: 'été "x".png' });
  const attachment = await client.call('GET', `/assets/${id}/download`);
  assert.equal(attachment.statusCode, 200);
  assert.equal(attachment.headers['cache-control'], 'no-store');
  const { url, expiresAt } = attachment.json();
  assert.ok(Date.parse(expiresAt) - Date.now() <= 300_000);
  const file = await fetch(url);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), content);
  assert.equal(file.headers.get('content-type'), 'image/png');
  assert.match(file.headers.get('content-disposition'), /^attachment; filename="__?[^"]*"; filename\*=UTF-8''%C3%A9t%C3%A9/);
  assert.ok(new URL(url).searchParams.has('X-Amz-Signature'));

  const preview = await (await client.call('GET', `/assets/${id}/download?disposition=inline`)).json();
  assert.equal((await fetch(preview.url)).headers.get('content-disposition'), 'inline');
  assert.equal((await client.call('GET', `/assets/${id}/download?disposition=other`)).statusCode, 400);

  const text = Buffer.from('fictional');
  const note = await ready(client, text, { name: 'note.txt', contentType: 'text/plain' });
  assert.equal((await client.call('GET', `/assets/${note}/download?disposition=inline`)).statusCode, 422);
  assert.equal((await client.call('GET', `/assets/${note}/download`)).statusCode, 200);

  assert.equal((await other.call('GET', `/assets/${id}/download`)).statusCode, 404);
  assert.equal((await client.call('GET', `/assets/${randomUUID()}/download`)).statusCode, 404);
  assert.equal((await client.call('GET', '/assets/not-an-id/download')).statusCode, 404);
  const staged = await start(client, content);
  assert.equal((await client.call('GET', `/assets/${staged.uploadId}/download`)).statusCode, 404);
  const closedClient = await createClient(() => closed);
  const fixed = await prisma.asset.create({
    data: { applicationId: closedClient.id, objectKey: `assets/${randomUUID()}`, name: 'a.png', contentType: 'image/png', sizeBytes: 1n, sha256: 'a'.repeat(64), state: 'ready' },
  });
  assert.equal((await closedClient.call('GET', `/assets/${fixed.id}/download`)).statusCode, 503);
});

test('an unused asset becomes a tombstone then is purged, and no other application can delete it', async () => {
  const [client, other] = [await createClient(), await createClient()];
  const id = await ready(client);
  const { objectKey } = await prisma.asset.findUniqueOrThrow({ where: { id } });
  assert.equal((await other.call('DELETE', `/assets/${id}`)).statusCode, 404);
  assert.equal((await client.call('GET', `/assets/${id}`)).statusCode, 200);

  assert.equal((await client.call('DELETE', `/assets/${id}`)).statusCode, 204);
  for (const url of [`/assets/${id}`, `/assets/${id}/download`]) assert.equal((await client.call('GET', url)).statusCode, 404);
  assert.equal((await client.call('DELETE', `/assets/${id}`)).statusCode, 404);
  assert.equal((await client.call('GET', '/assets')).json().items.length, 0);
  assert.equal((await client.call('DELETE', '/assets/not-an-id')).statusCode, 404);
  assert.ok(await exists(objectKey), 'the purge has not run yet');
  assert.equal((await prisma.asset.findUniqueOrThrow({ where: { id } })).state, 'deleting');

  await purgeDeleted(prisma, storage);
  assert.ok(!await exists(objectKey));
  assert.equal((await prisma.asset.findUniqueOrThrow({ where: { id } })).state, 'deleted');
  assert.equal((await complete(client, { uploadId: id })).statusCode, 404);
  await purgeDeleted(prisma, storage);
});

test('an asset used by a job cannot be deleted, even when the job is over', async () => {
  const client = await createClient();
  const id = await ready(client);
  const job = await submitJob(prisma, client.id, { operationId, version: '1.0.0', parameters: {}, inputs: { source: id } });
  const refused = await client.call('DELETE', `/assets/${id}`);
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.json().code, 'asset_in_use');
  await prisma.job.update({ where: { id: job.id }, data: { state: 'cancelled' } });
  assert.equal((await client.call('DELETE', `/assets/${id}`)).statusCode, 409);
  assert.equal((await client.call('GET', `/assets/${id}/download`)).statusCode, 200);
  assert.equal((await client.call('GET', `/assets/${id}`)).json().state, 'ready');
});

test('a deletion and a submission racing never leave a job on a deleted asset', async () => {
  const client = await createClient();
  for (let round = 0; round < 8; round += 1) {
    const id = await ready(client);
    const [deleted, submitted] = await Promise.all([
      client.call('DELETE', `/assets/${id}`),
      submitJob(prisma, client.id, { operationId, version: '1.0.0', parameters: {}, inputs: { source: id } }).then(() => true, () => false),
    ]);
    const asset = await prisma.asset.findUniqueOrThrow({ where: { id } });
    const used = await prisma.jobInput.count({ where: { assetId: id } });
    if (deleted.statusCode === 204) assert.ok(!submitted && used === 0 && asset.state === 'deleting');
    else assert.ok(deleted.statusCode === 409 && submitted && used === 1 && asset.state === 'ready');
  }
});
