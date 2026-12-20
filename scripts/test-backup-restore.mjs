/* global setTimeout */
// Backs up a Compose stack with packaging/server/backup.sh, destroys it, restores it
// into empty volumes with restore.sh and checks what survived (AC-25). Needs Docker and sh.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const secret = () => randomBytes(24).toString('hex');
// The same secrets before and after: they are kept apart from the backup.
const env = {
  ...process.env, POSTGRES_PASSWORD: secret(), S3_ACCESS_KEY: randomBytes(12).toString('hex'), S3_SECRET_KEY: secret(),
  SECRETS_ENCRYPTION_KEY: randomBytes(32).toString('base64'), ALLOW_TEST_PROVIDER: 'true',
};
const run = (command, args, options = {}) =>
  execFileSync(command, args, { cwd: root, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...options });
const stack = (project) => (...args) =>
  run('docker', ['compose', '-p', project, '-f', 'compose.yaml', '-f', 'prototypes/rh02/compose.local.yaml', ...args]);
const before = stack('renderhub-backup-a');
const after = stack('renderhub-backup-b');
const script = (name, ...args) => run('sh', [`packaging/server/${name}.sh`, ...args]);
const work = mkdtempSync(join(tmpdir(), 'renderhub-backup-'));
// Forward slashes: the path goes to a shell.
const folder = join(work, 'backup').replaceAll('\\', '/');

const base = 'http://127.0.0.1:13000';
async function send(method, path, { body, headers, expect = [200, 201, 202, 204] } = {}) {
  const answer = await fetch(`${base}${path}`, {
    method, headers: { ...headers, ...(body && { 'content-type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }),
  }).catch((error) => { throw new Error(`${method} ${path}: ${error.cause?.message ?? error.message}`); });
  const text = await answer.text();
  assert.ok(expect.includes(answer.status), `${method} ${path}: ${answer.status} ${text}`);
  return { status: answer.status, body: text ? JSON.parse(text) : null, headers: answer.headers };
}
const sha256 = (content) => createHash('sha256').update(content).digest('hex');
const step = (name) => console.log(`ok  ${name}`);

/** The published port answers a little after the container says it is healthy. */
async function ready() {
  for (let tries = 0; ; tries += 1) {
    try {
      return await send('GET', '/ready');
    } catch (error) {
      if (tries === 60) throw error;
      await new Promise((done) => setTimeout(done, 500));
    }
  }
}

async function scenario() {
  before('up', '-d', '--build', '--wait');
  const password = secret();
  before('exec', '-T', '-e', 'ADMIN_EMAIL=admin@example.invalid', 'server', 'sh', '-c',
    `printf %s ${password} | npm run seed:admin -w @renderhub/server`);
  const login = await send('POST', '/api/v1/admin/auth/login', { body: { email: 'admin@example.invalid', password } });
  const admin = { cookie: login.headers.get('set-cookie').split(';')[0], 'x-csrf-token': login.body.csrfToken };
  const asAdmin = async (method, path, body) => (await send(method, `/api/v1/admin${path}`, { body, headers: admin })).body;
  const application = await asAdmin('POST', '/applications', { name: 'backup' });
  const issued = await asAdmin('POST', `/applications/${application.id}/keys`);
  const client = { authorization: `Bearer ${issued.key}` };
  await asAdmin('POST', '/operations', {
    id: 'mock.render', providerId: 'mock', version: '1.0.0', displayName: 'Fictional render', status: 'draft',
    parameterSchema: { type: 'object', additionalProperties: false, properties: {} }, inputs: [],
    outputs: [{ name: 'image', mimeTypes: ['image/png'], required: true }],
    dependencies: [], requirements: { gpuRequired: false }, timeoutSeconds: 600,
  });
  await asAdmin('POST', '/operations/mock.render/versions/1.0.0/publish');

  const content = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), randomBytes(4096)]);
  const upload = (await send('POST', '/api/v1/assets/uploads', {
    body: { name: 'source.png', contentType: 'image/png', sizeBytes: content.length, sha256: sha256(content) }, headers: client,
  })).body;
  assert.ok((await fetch(upload.uploadUrl, { method: 'PUT', headers: upload.headers, body: content })).ok);
  await send('POST', `/api/v1/assets/uploads/${upload.uploadId}/complete`, { headers: client });

  const submit = async (key = randomUUID()) => (await send('POST', '/api/v1/jobs', {
    body: { operationId: 'mock.render', version: '1.0.0', parameters: {} }, headers: { ...client, 'idempotency-key': key },
  })).body;
  const enroll = async (label) => {
    const { id } = await asAdmin('POST', '/workers', { label });
    const { token } = await asAdmin('POST', `/workers/${id}/enrollment`);
    const { credential } = (await send('POST', '/api/v1/worker/enroll', {
      body: { enrollmentToken: token, version, installationId: label, os: 'simulated' },
    })).body;
    const call = (path, body, expect) =>
      send('POST', `/api/v1/worker${path}`, { body, headers: { authorization: `Bearer ${credential}` }, expect });
    const sync = () => call('/sync', { version, appliedRevision: 0, inventory: { ready: true, operations: ['mock.render@1.0.0'] } });
    return { call, sync, claim: async () => { await sync(); return (await call('/claim')).body; } };
  };
  const [first, second] = [await enroll('first'), await enroll('second')];
  const publish = async (worker, claim) => {
    const proof = { leaseToken: claim.leaseToken };
    const attempt = `/attempts/${claim.attemptId}`;
    await worker.call(`${attempt}/renew`, { ...proof, phase: 'running', progress: 10 });
    const output = (await worker.call(`${attempt}/uploads`,
      { ...proof, outputName: 'image', name: 'result.png', contentType: 'image/png', sizeBytes: content.length, sha256: sha256(content) })).body;
    for (const part of output.parts) assert.ok((await fetch(part.url, { method: 'PUT', headers: part.headers, body: content })).ok);
    await worker.call(`${attempt}/uploads/${output.uploadId}/complete`, proof);
    await worker.call(`${attempt}/complete`, proof);
  };

  // At the time of the backup: one job done, one being computed, one waiting.
  const done = await submit();
  await publish(first, await first.claim());
  const key = randomUUID();
  const running = await submit(key);
  const held = await first.claim();
  assert.equal(held.jobId, running.id);
  const waiting = await submit();

  script('backup', 'renderhub-backup-a', folder);
  await ready();
  step('the stack is backed up and serves again');

  // After the backup: an attempt that the restored server will never have heard of.
  const unknown = await second.claim();
  assert.equal(unknown.jobId, waiting.id);
  before('down', '-v');

  after('up', '--no-start');
  const damaged = `${folder}-damaged`;
  run('sh', ['-c', `cp -r '${folder}' '${damaged}'`]);
  truncateSync(join(work, 'backup-damaged', 'objects.tar'), 512);
  assert.throws(() => script('restore', 'renderhub-backup-b', damaged), /the backup is damaged/);
  script('restore', 'renderhub-backup-b', folder);
  step('restored into empty volumes, every file read back and checked');
  assert.throws(() => script('restore', 'renderhub-backup-b', folder), /stop the server and the storage first/);
  after('stop', 'server', 'rustfs');
  assert.throws(() => script('restore', 'renderhub-backup-b', folder), /the storage is not empty/);
  after('start', 'rustfs', 'server');
  after('up', '-d', '--wait');
  await ready();
  step('a stack that holds something is never overwritten');

  const read = async (id) => (await send('GET', `/api/v1/jobs/${id}`, { headers: client })).body;
  const completed = await read(done.id);
  assert.equal(completed.status, 'completed');
  for (const assetId of [upload.uploadId, completed.outputs[0].assetId]) {
    const link = (await send('GET', `/api/v1/assets/${assetId}/download`, { headers: client })).body;
    assert.equal(sha256(Buffer.from(await (await fetch(link.url)).arrayBuffer())), sha256(content));
  }
  step('finished jobs and their files are there');

  assert.equal((await submit(key)).id, running.id);
  assert.equal((await read(waiting.id)).status, 'queued');
  await send('GET', '/api/v1/admin/applications', { headers: admin, expect: [401] });
  step('replays create nothing, the queue is kept, console sessions are closed');

  await second.sync();
  await second.call(`/attempts/${unknown.attemptId}/renew`, { leaseToken: unknown.leaseToken, phase: 'running' }, [409]);
  await first.sync();
  await publish(first, held);
  assert.equal((await read(running.id)).status, 'completed');
  const again = await second.claim();
  assert.equal(again.jobId, waiting.id);
  await publish(second, again);
  assert.equal((await read(waiting.id)).status, 'completed');
  step('the attempt of the backup finishes, the unknown one is refused, the queue moves on');
}

try {
  await scenario();
  console.log('ok  backup and restoration');
} catch (error) {
  console.error(error.message, error.cause?.message ?? '', (error.stack.match(/test-backup-restore.mjs:\d+/g) ?? []).join(" "));
  if (error.stderr) appendFileSync(process.stderr.fd, String(error.stderr).slice(-4000));
  process.exitCode = 1;
} finally {
  before('down', '-v', '--rmi', 'local');
  after('down', '-v', '--rmi', 'local');
  rmSync(work, { recursive: true, force: true });
}
