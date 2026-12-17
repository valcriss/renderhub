import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createApiKey } from '../../apps/server/src/api-keys.ts';
import { cleanStaging } from '../../apps/server/src/assets.ts';
import { clientApi } from '../../apps/server/src/client-api.ts';
import { clientAssets } from '../../apps/server/src/client-assets.ts';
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
