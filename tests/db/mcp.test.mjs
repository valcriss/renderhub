import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createApiKey } from '../../apps/server/src/api-keys.ts';
import { mcpRoutes } from '../../apps/server/src/mcp.ts';
import { createOAuth, oauthRoutes, SCOPE } from '../../apps/server/src/oauth.ts';
import { ensureBucket } from '../../apps/server/src/storage.ts';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const load = (name) => import(pathToFileURL(server.resolve(name)).href);
const { PrismaClient } = server('@prisma/client');
const { S3Client } = server('@aws-sdk/client-s3');
const Fastify = server('fastify');
const { Client } = await load('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await load('@modelcontextprotocol/sdk/client/streamableHttp.js');
const prisma = new PrismaClient();
const s3 = new S3Client({
  endpoint: process.env.S3_ENDPOINT, region: 'us-east-1', forcePathStyle: true, requestChecksumCalculation: 'WHEN_REQUIRED',
  credentials: { accessKeyId: process.env.S3_ACCESS_KEY, secretAccessKey: process.env.S3_SECRET_KEY },
});
const storage = { s3, signer: s3, bucket: 'renderhub-mcp' };
const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), randomBytes(64)]);
const providerId = `mock-${randomUUID()}`;
const operationId = `${providerId}.make`;
let app;
let oauth;
let origin;
let first;
let second;

const freePort = () => new Promise((resolve) => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

async function application() {
  const { id } = await prisma.application.create({ data: { name: randomUUID() } });
  const { key, prefix, secretHash } = createApiKey();
  await prisma.apiKey.create({ data: { applicationId: id, prefix, secretHash } });
  return { id, key };
}

async function connect(token) {
  const client = new Client({ name: 'fictional', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  }));
  const call = async (name, args = {}) => {
    const answer = await client.callTool({ name, arguments: args });
    const { text } = answer.content[0];
    return { failed: answer.isError === true, body: text.startsWith('{') ? JSON.parse(text) : text };
  };
  return { client, call };
}

const post = (headers) => fetch(`${origin}/mcp`, {
  method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
});

before(async () => {
  await ensureBucket(s3, storage.bucket);
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  oauth = createOAuth({ prisma, origin, key: randomBytes(32) });
  app = Fastify();
  await app.register(oauthRoutes, { oauth, throttle: { hit: async () => 1, reset: async () => {} } });
  await app.register(mcpRoutes, { prisma, oauth, storage, maxBytes: 1024 ** 2 });
  await app.listen({ host: '127.0.0.1', port });
  await prisma.operation.create({ data: { id: operationId, providerId } });
  await prisma.operationVersion.create({ data: { operationId, version: '1.0.0', status: 'published', definition: {
    displayName: 'Fictional', parameterSchema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } } },
    inputs: [{ name: 'source', mimeTypes: ['image/png'], required: false }],
    outputs: [{ name: 'image', mimeTypes: ['image/png'], required: true }], requirements: {}, timeoutSeconds: 60,
  } } });
  await prisma.operation.update({ where: { id: operationId }, data: { defaultVersion: '1.0.0' } });
  [first, second] = [await application(), await application()];
});
after(async () => {
  await app.close();
  s3.destroy();
  await prisma.$disconnect();
});

test('refuses the unknown, foreign pages, other methods and tokens of another audience', async () => {
  const unknown = await post({});
  assert.equal(unknown.status, 401);
  assert.match(unknown.headers.get('www-authenticate'), /oauth-protected-resource\/mcp/);
  assert.equal((await post({ authorization: 'Bearer nonsense' })).status, 401);
  const authorization = `Bearer ${first.key}`;
  assert.equal((await post({ authorization, origin: 'https://other.example.invalid' })).status, 403);
  assert.equal((await fetch(`${origin}/mcp`, { headers: { authorization } })).status, 405);

  const registered = await (await fetch(`${origin}/oauth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ redirect_uris: ['https://client.example.invalid/cb'], token_endpoint_auth_method: 'none' }),
  })).json();
  const client = await oauth.provider.Client.find(registered.client_id);
  const issue = async (audience) => {
    const grant = new oauth.provider.Grant({ accountId: first.id, clientId: client.clientId });
    grant.addResourceScope(audience, SCOPE);
    const grantId = await grant.save();
    await prisma.oAuthGrant.create({ data: {
      id: grantId, applicationId: first.id, clientId: client.clientId, clientName: 'fictional', redirectHost: 'client.example.invalid',
    } });
    const token = new oauth.provider.AccessToken({ accountId: first.id, client, grantId, scope: SCOPE, gty: 'authorization_code' });
    token.aud = audience;
    return token.save();
  };
  assert.equal((await post({ authorization: `Bearer ${await issue(oauth.resources.api)}` })).status, 401);
  const delegated = await connect(await issue(oauth.resources.mcp));
  assert.deepEqual((await delegated.call('list_jobs')).body, { items: [], nextCursor: null });
  const file = { name: 'pixel.png', contentType: 'image/png', dataBase64: png.toString('base64') };
  const imported = await delegated.call('import_asset_inline', file);
  assert.equal(imported.body.state, 'ready');
  assert.equal(imported.body.sha256, createHash('sha256').update(png).digest('hex'));
  const assetId = imported.body.id;
  const other = await connect(second.key);
  assert.equal((await other.call('get_asset', { assetId })).body.code, 'not_found');
  const { download } = (await delegated.call('get_asset', { assetId })).body;
  assert.deepEqual(Buffer.from(await (await fetch(download.url)).arrayBuffer()), png);
  assert.equal((await delegated.call('delete_asset', { assetId })).failed, false);
});

test('offers the tools of production, and no administration', async () => {
  const { client, call } = await connect(first.key);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    'cancel_job', 'complete_asset_import', 'delete_asset', 'get_asset', 'get_job', 'get_operation', 'get_queue_status',
    'import_asset', 'import_asset_inline', 'list_assets', 'list_jobs', 'list_operations', 'list_providers', 'list_workers', 'retry_job', 'submit_job',
  ]);
  const annotations = Object.fromEntries(tools.map((tool) => [tool.name, tool.annotations]));
  assert.equal(annotations.get_job.readOnlyHint, true);
  assert.equal(annotations.delete_asset.destructiveHint, true);
  assert.equal(annotations.submit_job.destructiveHint, false);
  assert.ok((await call('list_providers')).body.items.includes(providerId));
  const listed = (await call('list_operations', { providerId })).body.items;
  assert.deepEqual(listed.map((operation) => operation.id), [operationId]);
  assert.deepEqual((await call('get_operation', { operationId })).body.inputs[0].name, 'source');
  assert.equal((await call('get_operation', { operationId: 'none' })).failed, true);
});

test('a revoked key, a workflow of a client and a path as a name give nothing', async () => {
  const revoked = await application();
  const { call } = await connect(revoked.key);
  const workflow = { 1: { class_type: 'Fictional', inputs: {} } };
  const request = { operationId, parameters: {}, idempotencyKey: randomUUID(), workflow };
  assert.equal((await call('submit_job', request)).failed, false, 'an unknown argument is dropped');
  assert.equal((await prisma.job.findFirst({ where: { applicationId: revoked.id } })).parameters.workflow, undefined);
  assert.equal((await call('submit_job', { ...request, parameters: { workflow }, idempotencyKey: randomUUID() })).body.code, 'invalid_job');

  const name = '../../etc/<script>.png';
  const upload = (await call('import_asset', {
    name, contentType: 'image/png', sizeBytes: png.length, sha256: createHash('sha256').update(png).digest('hex'),
  })).body;
  // The name is only a label: the object is kept under identifiers.
  if (upload.uploadUrl) assert.ok(!decodeURIComponent(new URL(upload.uploadUrl).pathname).includes('..'));

  await prisma.apiKey.updateMany({ where: { applicationId: revoked.id }, data: { revokedAt: new Date() } });
  assert.equal((await post({ authorization: `Bearer ${revoked.key}` })).status, 401);
});

test('says whether a computer can work, without naming it', async () => {
  const { call } = await connect(first.key);
  const worker = await prisma.worker.create({
    data: { label: 'secret name', ready: true, readyOperations: [`${operationId}@1.0.0`, 'hidden@1.0.0'], lastSeenAt: new Date() },
  });
  const { body } = await call('list_workers');
  assert.ok(body.ready >= 1);
  assert.ok(body.operations.includes(`${operationId}@1.0.0`));
  assert.ok(!body.operations.includes('hidden@1.0.0'));
  assert.ok(!JSON.stringify(body).includes('secret name') && !JSON.stringify(body).includes(worker.id));
  await prisma.worker.update({ where: { id: worker.id }, data: { ready: false, lastSeenAt: new Date(0) } });
});

test('inline import rejects invalid bytes and enforces the decoded size before storage', async () => {
  const { call } = await connect(first.key);
  const file = { name: 'tiny.txt', contentType: 'text/plain', dataBase64: 'QQ==' };
  const before = await prisma.asset.count({ where: { applicationId: first.id } });
  const encoded = (size) => Buffer.alloc(size, 65).toString('base64');
  for (const change of [
    { dataBase64: 'QQ=!' }, { dataBase64: 'QR==' }, { name: 'bad\nname' }, { contentType: 'image/png' },
    { contentType: 'text/html' }, { dataBase64: encoded(131073) }, { dataBase64: encoded(131074) },
  ]) assert.equal((await call('import_asset_inline', { ...file, ...change })).failed, true);
  assert.equal(await prisma.asset.count({ where: { applicationId: first.id } }), before);
  const accepted = await call('import_asset_inline', { ...file, dataBase64: encoded(131072) });
  assert.equal(accepted.body.sizeBytes, 131072);
  assert.equal((await call('delete_asset', { assetId: accepted.body.id })).failed, false);
});

test('imports a file, runs the life of jobs, and keeps applications apart', async () => {
  const mine = await connect(first.key);
  const other = await connect(second.key);
  const file = { name: 'source.png', contentType: 'image/png', sizeBytes: png.length, sha256: createHash('sha256').update(png).digest('hex') };
  const upload = (await mine.call('import_asset', file)).body;
  assert.equal((await mine.call('complete_asset_import', { uploadId: upload.uploadId })).body.code, 'upload_missing');
  assert.equal((await fetch(upload.uploadUrl, { method: upload.method, headers: upload.headers, body: png })).status, 200);
  assert.equal((await other.call('complete_asset_import', { uploadId: upload.uploadId })).body.code, 'not_found');
  assert.equal((await mine.call('complete_asset_import', { uploadId: upload.uploadId })).body.state, 'ready');
  const assetId = upload.uploadId;
  const asset = (await mine.call('get_asset', { assetId })).body;
  assert.deepEqual(Buffer.from(await (await fetch(asset.download.url)).arrayBuffer()), png);
  assert.equal((await other.call('get_asset', { assetId })).body.code, 'not_found');
  assert.deepEqual((await other.call('list_assets')).body.items, []);
  assert.equal((await mine.call('list_assets', { contentType: 'image/png' })).body.items[0].id, assetId);

  const request = { operationId, parameters: { text: 'fictional' }, inputs: { source: assetId }, idempotencyKey: randomUUID() };
  const job = (await mine.call('submit_job', request)).body;
  const jobId = job.jobId ?? job.id;
  assert.ok(jobId, JSON.stringify(job));
  assert.deepEqual((await mine.call('submit_job', request)).body, job);
  assert.equal((await mine.call('submit_job', { ...request, parameters: {} })).body.code, 'idempotency_conflict');
  assert.equal((await mine.call('submit_job', { ...request, parameters: { nope: 1 }, idempotencyKey: randomUUID() })).body.code, 'invalid_job');
  assert.equal((await other.call('submit_job', { ...request, idempotencyKey: randomUUID() })).body.code, 'invalid_job');
  for (const tool of ['get_job', 'cancel_job', 'retry_job']) assert.equal((await other.call(tool, { jobId })).body.code, 'not_found', tool);
  assert.equal((await mine.call('get_job', { jobId })).body.status, job.status);
  assert.equal((await mine.call('list_jobs', { status: 'queued' })).body.items.length, 1);
  assert.equal((await mine.call('get_queue_status')).body.ownQueued, 1);
  assert.equal((await other.call('get_queue_status')).body.jobs.length, 0);
  assert.equal((await mine.call('delete_asset', { assetId })).body.code, 'asset_in_use');
  assert.equal((await mine.call('cancel_job', { jobId })).failed, false);
  const retried = (await mine.call('retry_job', { jobId, idempotencyKey: randomUUID() })).body;
  assert.equal(retried.status, 'queued', JSON.stringify(retried));
  assert.equal((await mine.call('get_job', { jobId: 'not-a-uuid' })).failed, true);

  const spare = (await mine.call('import_asset', file)).body;
  // A file that was never completed is not an asset yet: it expires by itself.
  assert.equal((await mine.call('delete_asset', { assetId: spare.uploadId })).body.code, 'not_found');
  assert.equal((await fetch(spare.uploadUrl, { method: spare.method, headers: spare.headers, body: png })).status, 200);
  assert.equal((await mine.call('complete_asset_import', { uploadId: spare.uploadId })).body.state, 'ready');
  assert.deepEqual((await mine.call('delete_asset', { assetId: spare.uploadId })).body, { deleted: spare.uploadId });
  assert.equal((await mine.call('get_asset', { assetId: spare.uploadId })).body.code, 'not_found');
});
