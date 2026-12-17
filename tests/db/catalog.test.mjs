import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { adminAuth } from '../../apps/server/src/admin-auth.ts';
import { safeRelativePath } from '../../apps/server/src/catalog-contract.ts';
import { hashPassword } from '../../apps/server/src/password.ts';
import { PRODUCT_VERSION } from '../../apps/server/src/version.ts';
import { workerApi, workerEnrollment } from '../../apps/server/src/worker-api.ts';
import { workerRoutes } from '../../apps/server/src/worker-routes.ts';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const Fastify = server('fastify');
const prisma = new PrismaClient();
const password = 'fictional passphrase for tests';
let app;
let admin;

before(async () => {
  const data = { email: 'admin@example.invalid', passwordHash: await hashPassword(password) };
  await prisma.adminAccount.upsert({ where: { id: 1 }, create: data, update: data });
  app = Fastify();
  const throttle = { hit: async () => 1, reset: async () => {} };
  await app.register(adminAuth, { prefix: '/admin', prisma, secureCookie: true, throttle });
  await app.register(workerEnrollment, { prefix: '/worker', prisma, throttle });
  await app.register(workerApi, {
    prefix: '/worker', prisma,
    routes: async (scope) => { await scope.register(workerRoutes, { prisma, storage: {} }); },
  });
  const opened = await app.inject({ method: 'POST', url: '/admin/auth/login', payload: { email: data.email, password } });
  admin = { cookie: opened.headers['set-cookie'].split(';')[0], 'x-csrf-token': opened.json().csrfToken };
});
after(async () => {
  await app.close();
  await prisma.$disconnect();
});

const call = (method, url, payload, headers = admin) => app.inject({ method, url, headers, ...(payload && { payload }) });
const status = async (...args) => (await call(...args)).statusCode;

const file = (relativePath = 'weights/model.safetensors') => ({
  url: 'https://huggingface.co/fictional/model/resolve/main/model.safetensors', relativePath, sha256: 'a'.repeat(64), sizeBytes: 10,
});
const provider = (providerId, change = {}) => ({
  providerId, version: '1.0.0', adapter: 'mock', platform: 'windows-x64', files: [], dependencies: [],
  license: 'Apache-2.0', source: 'https://github.com/fictional/engine', approved: false, ...change,
});
const model = (id, providerId, change = {}) => ({
  id, providerId, version: '1.0.0', files: [file()], license: 'Apache-2.0', licenseEvidence: 'Fictional model card',
  status: 'draft', ...change,
});
const item = (kind, id, version = '1.0.0') => `/admin/${kind}s/${id}/versions/${version}`;
const publish = (kind, id, version) => status('POST', `${item(kind, id, version)}/publish`, { licenseAccepted: true });
async function approved(kind, manifest) {
  assert.equal(await status('POST', `/admin/${kind}s`, manifest), 201);
  assert.equal(await publish(kind, manifest.id ?? manifest.providerId, manifest.version), 204);
}
const name = () => `fictional-${randomUUID()}`;

async function createAgent() {
  const worker = (await call('POST', '/admin/workers', { label: 'PC fictif' })).json();
  const { token } = (await call('POST', `/admin/workers/${worker.id}/enrollment`)).json();
  const { credential } = (await call('POST', '/worker/enroll', {
    enrollmentToken: token, version: PRODUCT_VERSION, installationId: 'install-1', os: 'Windows 11 x64',
  }, {})).json();
  return { id: worker.id, headers: { authorization: `Bearer ${credential}` } };
}
const configure = (worker, providers, models) => call('PUT', `/admin/workers/${worker.id}/config`, { providers, models });
const sync = (worker, inventory, appliedRevision = 0) =>
  call('POST', '/worker/sync', { version: PRODUCT_VERSION, appliedRevision, inventory }, worker.headers);

test('a path cannot leave its directory', () => {
  for (const path of ['model.safetensors', 'vae/wan2.2_vae.safetensors', 'a b/c+d (1).bin']) assert.ok(safeRelativePath(path), path);
  for (const path of ['', '/etc', '..', 'a/../b', 'a\\b', 'c:/x', 'a//b', 'con', 'NUL.txt', 'dir./x', 'file ', 'a:stream']) {
    assert.ok(!safeRelativePath(path), path);
  }
});

test('a manifest is imported as a draft, from approved sources only', async () => {
  const id = name();
  const refused = async (kind, manifest) => assert.equal(await status('POST', `/admin/${kind}s`, manifest), 422, JSON.stringify(manifest));
  await refused('provider', provider(id, { approved: true }));
  await refused('provider', provider(id, { source: 'https://downloads.example.invalid/engine' }));
  await refused('model', model(id, 'mock', { status: 'approved' }));
  await refused('provider', provider(id, { files: [{ ...file('engine.exe'), extract: true }] }));
  await refused('provider', provider(id, { python: { interpreter: '../python.exe' } }));
  await refused('provider', provider(id, { python: { interpreter: 'python.exe', requirements: 'requirements.lock' } }));
  await refused('model', model(id, 'mock', { license: ' ' }));
  await refused('model', model(id, 'mock', { files: [{ ...file(), sha256: 'short' }] }));
  await refused('model', model(id, 'mock', { files: [file('../outside')] }));
  await refused('model', model(id, 'mock', { files: [file('a.bin'), file('A.bin')] }));
  for (const url of ['http://huggingface.co/x', 'https://huggingface.co/x?token=fictional', 'https://user@huggingface.co/x',
    'https://huggingface.co.example.invalid/x']) {
    await refused('model', model(id, 'mock', { files: [{ ...file(), url }] }));
  }
  assert.equal(await status('POST', '/admin/models', model(id, 'mock'), {}), 401);
  assert.equal(await status('POST', '/admin/models', model(id, 'mock')), 201);
  assert.equal(await status('POST', '/admin/models', model(id, 'mock')), 409);
});

test('publication needs the licence and the dependencies, then nothing changes', async () => {
  const [engine, weights, extra] = [name(), name(), name()];
  assert.equal(await status('POST', '/admin/providers', provider(engine)), 201);
  const dependent = model(weights, engine, { dependencies: [{ modelId: extra, version: '1.0.0' }] });
  assert.equal(await status('POST', '/admin/models', dependent), 201);
  assert.equal(await status('POST', `${item('provider', engine)}/publish`, { licenseAccepted: false }), 422);
  const missing = await call('POST', `${item('model', weights)}/publish`, { licenseAccepted: true });
  assert.equal(missing.statusCode, 422);
  assert.deepEqual(missing.json().fieldErrors.map((error) => error.path), ['/providerId', '/dependencies/0']);

  assert.equal(await publish('provider', engine), 204);
  await approved('model', model(extra, engine));
  assert.equal(await publish('model', weights), 204);
  assert.equal((await call('GET', item('provider', engine))).json().approved, true);
  assert.equal((await call('GET', item('model', weights))).json().status, 'approved');
  assert.equal(await status('PUT', item('model', weights), dependent), 409);
  await assert.rejects(prisma.catalogManifest.update({
    where: { kind_id_version: { kind: 'model', id: weights, version: '1.0.0' } }, data: { definition: {} },
  }), /catalog_manifest_immutable/);
  await assert.rejects(prisma.catalogManifest.delete({
    where: { kind_id_version: { kind: 'model', id: weights, version: '1.0.0' } },
  }), /catalog_manifest_immutable/);
  const accepted = await prisma.auditEvent.count({
    where: { type: 'catalog.published_license_accepted', targetId: `model:${weights}@1.0.0` },
  });
  assert.equal(accepted, 1);
});

test('a configuration holds approved and complete choices only', async () => {
  const [engine, weights, vae, linux, draft] = [name(), name(), name(), name(), name()];
  await approved('provider', provider(engine));
  await approved('provider', provider(linux, { platform: 'server-linux' }));
  await approved('model', model(vae, engine));
  await approved('model', model(weights, engine, { dependencies: [{ modelId: vae, version: '1.0.0' }] }));
  assert.equal(await status('POST', '/admin/models', model(draft, engine)), 201);
  const worker = await createAgent();
  const chosen = { providerId: engine, version: '1.0.0' };
  const both = [{ modelId: weights, version: '1.0.0' }, { modelId: vae, version: '1.0.0' }];

  for (const [providers, models] of [
    [[chosen], [{ modelId: draft, version: '1.0.0' }]],
    [[chosen], [both[0]]],
    [[], [both[1]]],
    [[{ providerId: linux, version: '1.0.0' }], []],
    [[chosen, chosen], []],
    [[{ providerId: name(), version: '1.0.0' }], []],
  ]) {
    assert.equal((await configure(worker, providers, models)).statusCode, 422, JSON.stringify([providers, models]));
  }
  assert.equal(await status('PUT', `/admin/workers/${worker.id}/config`, { anything: true }), 400);
  assert.deepEqual((await configure(worker, [chosen], both)).json(), { desiredRevision: 1 });

  // A deprecated version stays where it is, and cannot be chosen elsewhere.
  assert.equal(await status('POST', `${item('model', vae)}/deprecate`), 204);
  assert.deepEqual((await configure(worker, [chosen], both)).json(), { desiredRevision: 2 });
  assert.equal((await configure(await createAgent(), [chosen], both)).statusCode, 422);
});

test('the worker receives the manifests and its real state is shown', async () => {
  const [engine, small, large] = [name(), name(), name()];
  // An operation id starts with its provider id.
  const operation = `${engine}.render`;
  await approved('provider', provider(engine));
  await approved('model', model(small, engine, { ramMiB: 1 }));
  await approved('model', model(large, engine, { ramMiB: 64_000, vramMiB: 8000 }));
  const imported = await call('POST', '/admin/operations', {
    id: operation, providerId: engine, version: '1.0.0', displayName: 'Fictional', status: 'draft',
    parameterSchema: { type: 'object', additionalProperties: false, properties: {} }, inputs: [],
    outputs: [{ name: 'image', mimeTypes: ['image/png'], required: true }],
    dependencies: [{ modelId: small, version: '1.0.0' }], requirements: { gpuRequired: false },
    timeoutSeconds: 60, workflow: { 1: { class_type: 'Fictional', inputs: {} } },
  });
  assert.equal(imported.statusCode, 201, imported.body);
  assert.equal(await status('POST', `/admin/operations/${operation}/versions/1.0.0/publish`), 204);

  const worker = await createAgent();
  await configure(worker, [{ providerId: engine, version: '1.0.0' }],
    [{ modelId: small, version: '1.0.0' }, { modelId: large, version: '1.0.0' }]);
  const wanted = (await call('GET', '/worker/deployment', undefined, worker.headers)).json();
  assert.equal(wanted.revision, 1);
  assert.deepEqual(wanted.providers.map((entry) => entry.providerId), [engine]);
  assert.deepEqual(wanted.models.map((entry) => [entry.id, entry.files.length]), [[small, 1], [large, 1]]);
  // What the agent may offer once these models are installed.
  assert.deepEqual(wanted.operations,
    [{ operation: `${operation}@1.0.0`, providerId: engine, models: [{ modelId: small, version: '1.0.0' }] }]);
  assert.equal(await status('GET', '/worker/deployment', undefined, {}), 401);

  const view = async () => (await call('GET', `/admin/workers/${worker.id}/deployment`)).json();
  let shown = await view();
  assert.deepEqual(shown.providers.map((entry) => entry.state), ['pending']);
  assert.deepEqual(shown.models.map((entry) => entry.compatibility.status), ['unknown', 'unknown']);
  assert.deepEqual(shown.operations, [{ operation: `${operation}@1.0.0`, ready: false, missingModels: [] }]);

  // An error is a code, never a message that could carry a local path.
  const failed = { modelId: large, version: '1.0.0', state: 'failed', error: 'C:\\Users\\fictional' };
  assert.equal((await sync(worker, { models: [failed] })).statusCode, 422);
  assert.equal((await sync(worker, {
    ready: true, operations: [`${operation}@1.0.0`], memoryBytes: 16 * 1024 ** 3,
    providers: [{ providerId: engine, version: '1.0.0', state: 'installed' }],
    models: [{ ...failed, error: 'CHECKSUM_MISMATCH' }, { modelId: name(), version: '1.0.0', state: 'installed' }],
  }, 1)).statusCode, 200);
  shown = await view();
  assert.equal(shown.appliedRevision, 1);
  assert.equal(shown.providers[0].state, 'installed');
  assert.deepEqual(shown.models.map((entry) => [entry.state, entry.error]), [['pending', undefined], ['failed', 'CHECKSUM_MISMATCH']]);
  assert.deepEqual(shown.models.map((entry) => entry.compatibility),
    [{ status: 'compatible', reasons: [] }, { status: 'incompatible', reasons: ['ram'] }]);
  assert.equal(shown.operations[0].ready, true);
  assert.equal(shown.unexpected.models.length, 1);
});

test('the test provider is refused unless the server allows it', async () => {
  const id = name();
  assert.equal(await status('POST', '/admin/providers', provider(id, { adapter: 'mock' })), 201);
  delete process.env.ALLOW_TEST_PROVIDER;
  try {
    assert.equal(await status('POST', '/admin/providers', provider(name(), { adapter: 'mock' })), 422);
    assert.equal(await status('POST', '/admin/models', model(name(), 'mock')), 422);
    // Imported while it was allowed: publication is refused too.
    assert.equal(await publish('provider', id), 422);
    const operation = await call('POST', '/admin/operations', {
      id: 'mock.fictional', providerId: 'mock', version: '1.0.0', displayName: 'Fictional', status: 'draft',
      parameterSchema: { type: 'object', additionalProperties: false, properties: {} }, inputs: [],
      outputs: [{ name: 'image', mimeTypes: ['image/png'], required: true }],
      dependencies: [], requirements: { gpuRequired: false }, timeoutSeconds: 60, workflowAssetId: 'workflow-mock',
    });
    assert.equal(operation.statusCode, 422, operation.body);
    assert.deepEqual(operation.json().fieldErrors.map((error) => error.path), ['/providerId']);
  } finally {
    process.env.ALLOW_TEST_PROVIDER = 'true';
  }
});
