// End to end: a disposable Compose server and the real agent with its test engine,
// through cuts of the server, the storage and the agent. Windows and Docker only.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const secret = () => randomBytes(24).toString('hex');
const env = {
  ...process.env, POSTGRES_PASSWORD: secret(), S3_ACCESS_KEY: randomBytes(12).toString('hex'), S3_SECRET_KEY: secret(),
  // A reserved name that never resolves: downloads fail without leaving this computer.
  CATALOG_SOURCE_HOSTS: 'example.invalid',
  ALLOW_TEST_PROVIDER: 'true',
};
const project = ['compose', '-p', 'renderhub-agent-e2e', '-f', 'compose.yaml', '-f', 'prototypes/rh02/compose.local.yaml'];
const run = (command, args, options = {}) =>
  execFileSync(command, args, { cwd: root, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...options });
const compose = (...args) => run('docker', [...project, ...args]);

// A separate target directory: the test engine never replaces the normal build.
const target = resolve(root, 'target/e2e');
// A debug build: the test engine cannot be compiled in release.
const agentExe = join(target, 'debug', 'renderhub-agent.exe');
const data = mkdtempSync(join(tmpdir(), 'renderhub-e2e-'));
const agentArgs = (...args) => ['--data-dir', data, ...args];
const agentLog = () => (existsSync(join(data, 'logs', 'agent.log')) ? readFileSync(join(data, 'logs', 'agent.log'), 'utf8') : '');

const base = 'http://127.0.0.1:13000/api/v1';
let admin;
let client;
let agent = null;

async function send(method, path, body, headers = client) {
  const answer = await fetch(base + path, {
    method, headers: { ...headers, ...(body && { 'content-type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }),
  });
  const text = await answer.text();
  assert.ok(answer.ok, `${method} ${path}: ${answer.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

async function until(label, check, seconds = 90) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(500)) {
    const found = await check().catch(() => null);
    if (found) return found;
  }
  throw new Error(`timeout: ${label}`);
}

const startAgent = () => { agent = spawn(agentExe, agentArgs('run', '--no-tray'), { stdio: 'ignore' }); };
async function killAgent() {
  const gone = new Promise((done) => agent.once('exit', done));
  agent.kill('SIGKILL');
  await gone;
  agent = null;
}

const submit = (parameters, inputs, operationId = 'mock.render', key = randomUUID()) => send('POST', '/jobs',
  { operationId, version: '1.0.0', parameters, ...(inputs && { inputs }) }, { ...client, 'idempotency-key': key });
const job = (id) => send('GET', `/jobs/${id}`);
const reaches = (id, status, seconds) => until(`job ${status}`, async () => {
  const found = await job(id);
  return found.status === status && found;
}, seconds);
const computations = () => agentLog().split('\n').filter((line) => line.endsWith(': executing')).length;

async function step(name, body) {
  const started = Date.now();
  await body();
  console.log(`ok  ${name} (${Math.round((Date.now() - started) / 1000)} s)`);
}

async function prepare() {
  run('cargo', ['build', '--features', 'renderhub-agent/mock-provider', '--target-dir', target], { stdio: 'ignore' });
  compose('up', '-d', '--build', '--wait');
  const password = secret();
  run('docker', [...project, 'exec', '-T', '-e', 'ADMIN_EMAIL=admin@example.invalid', 'server',
    'npm', 'run', 'seed:admin', '-w', '@renderhub/server'], { input: password });
  const login = await fetch(`${base}/admin/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@example.invalid', password }),
  });
  admin = { cookie: login.headers.get('set-cookie').split(';')[0], 'x-csrf-token': (await login.json()).csrfToken };

  const application = await send('POST', '/admin/applications', { name: 'e2e' }, admin);
  client = { authorization: `Bearer ${(await send('POST', `/admin/applications/${application.id}/keys`, undefined, admin)).key}` };
  const operation = async (id, output, mimeType) => {
    await send('POST', '/admin/operations', {
      id, providerId: 'mock', version: '1.0.0', displayName: 'Fictional render', status: 'draft',
      parameterSchema: {
        type: 'object', additionalProperties: false,
        properties: {
          durationMs: { type: 'integer', minimum: 0, maximum: 600000 },
          sizeBytes: { type: 'integer', minimum: 8, maximum: 134217728 },
          fault: { type: 'string', enum: ['crash', 'oom', 'invalid', 'unavailable', 'hang'] },
        },
      },
      inputs: [{ name: 'source', mimeTypes: ['image/png'], required: false }],
      outputs: [{ name: output, mimeTypes: [mimeType], required: true }],
      dependencies: [{ modelId: 'mock-model', version: '1.0.0' }], requirements: { gpuRequired: false },
      timeoutSeconds: 600, workflowAssetId: 'workflow-mock',
    }, admin);
    await send('POST', `/admin/operations/${id}/versions/1.0.0/publish`, undefined, admin);
  };
  await operation('mock.render', 'image', 'image/png');
  await operation('mock.audio', 'audio', 'audio/wav');
  await operation('mock.video', 'video', 'video/mp4');

  const worker = await send('POST', '/admin/workers', { label: 'PC fictif' }, admin);
  const { token } = await send('POST', `/admin/workers/${worker.id}/enrollment`, undefined, admin);
  run(agentExe, agentArgs('enroll', 'http://127.0.0.1:13000'), { input: token });
  startAgent();
}

async function scenarios() {
  const sha256 = (content) => createHash('sha256').update(content).digest('hex');
  const output = async (done) => send('GET', `/assets/${done.outputs[0].assetId}`);

  await step('the wanted configuration is installed, or its failure shown', async () => {
    const publish = async (kind, manifest) => {
      await send('POST', `/admin/${kind}s`, manifest, admin);
      await send('POST', `/admin/${kind}s/${manifest.id ?? manifest.providerId}/versions/1.0.0/publish`, { licenseAccepted: true }, admin);
    };
    await publish('provider', {
      providerId: 'fictional', version: '1.0.0', adapter: 'mock', platform: 'windows-x64', files: [], dependencies: [],
      license: 'Apache-2.0', source: 'https://example.invalid/engine', approved: false,
    });
    await publish('model', {
      id: 'unreachable', providerId: 'fictional', version: '1.0.0', license: 'Apache-2.0', licenseEvidence: 'Fictional',
      status: 'draft',
      files: [{ url: 'https://example.invalid/w.bin', relativePath: 'w.bin', sha256: 'a'.repeat(64), sizeBytes: 10 }],
    });
    const [worker] = (await send('GET', '/admin/workers', undefined, admin)).items;
    const configure = (models) => send('PUT', `/admin/workers/${worker.id}/config`,
      { providers: [{ providerId: 'fictional', version: '1.0.0' }], models }, admin);
    const view = () => send('GET', `/admin/workers/${worker.id}/deployment`, undefined, admin);

    await configure([{ modelId: 'unreachable', version: '1.0.0' }]);
    const failed = await until('failure shown', async () => {
      const shown = await view();
      return shown.models[0].state === 'failed' && shown;
    });
    assert.equal(failed.models[0].error, 'DOWNLOAD_FAILED');
    assert.equal(failed.providers[0].state, 'installed');
    assert.equal(failed.appliedRevision, 0);

    await configure([]);
    await until('revision applied', async () => (await view()).appliedRevision === 2);
  });

  await step('an input is downloaded and the output published', async () => {
    const content = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), randomBytes(56)]);
    const upload = await send('POST', '/assets/uploads',
      { name: 'source.png', contentType: 'image/png', sizeBytes: content.length, sha256: sha256(content) });
    assert.ok((await fetch(upload.uploadUrl, { method: 'PUT', headers: upload.headers, body: content })).ok);
    await send('POST', `/assets/uploads/${upload.uploadId}/complete`);
    const render = async (inputs) => output(await reaches((await submit({ sizeBytes: 200 }, inputs)).id, 'completed'));
    const [first, again, without] = [await render({ source: upload.uploadId }), await render({ source: upload.uploadId }), await render()];
    assert.equal(first.sizeBytes, 200);
    assert.equal(again.sha256, first.sha256);
    assert.notEqual(without.sha256, first.sha256);
  });

  await step('audio and video outputs are accepted', async () => {
    for (const operationId of ['mock.audio', 'mock.video']) {
      const done = await reaches((await submit({ sizeBytes: 300 }, undefined, operationId)).id, 'completed');
      assert.equal((await output(done)).sizeBytes, 300);
    }
  });

  await step('a large output is sent in parts', async () => {
    const done = await reaches((await submit({ sizeBytes: 70 * 1024 ** 2 })).id, 'completed', 180);
    assert.equal((await output(done)).sizeBytes, 70 * 1024 ** 2);
  });

  await step('a running job is cancelled', async () => {
    const before = computations();
    const { id } = await submit({ durationMs: 120_000 });
    await until('computing', async () => computations() > before);
    await send('POST', `/jobs/${id}/cancel`);
    await reaches(id, 'cancelled', 40);
    await until('agent stopped it', async () => agentLog().includes(': cancelled'), 20);
  });

  await step('engine failures are classified, retried or final', async () => {
    for (const [fault, code] of [['crash', 'PROVIDER_CRASH'], ['oom', 'RESOURCE_EXHAUSTED'], ['unavailable', 'PROVIDER_UNAVAILABLE']]) {
      const { id } = await submit({ fault });
      await reaches(id, 'retrying');
      await until(code, async () => agentLog().includes(`failed: ${code}`), 10);
      await send('POST', `/jobs/${id}/cancel`);
    }
    const { id } = await submit({ fault: 'invalid' });
    const failed = await reaches(id, 'failed');
    assert.equal(failed.error.code, 'VALIDATION_ERROR');
  });

  await step('a job waits for an absent worker and is accepted once', async () => {
    await killAgent();
    const key = randomUUID();
    const first = await submit({ sizeBytes: 100 }, undefined, 'mock.render', key);
    assert.equal((await submit({ sizeBytes: 100 }, undefined, 'mock.render', key)).id, first.id);
    assert.equal((await job(first.id)).status, 'queued');
    startAgent();
    await reaches(first.id, 'completed');
  });

  await step('a result computed while the server is away is delivered afterwards', async () => {
    const before = computations();
    const { id } = await submit({ durationMs: 6000 });
    await until('computing', async () => computations() > before);
    compose('stop', 'server');
    await sleep(12_000);
    compose('start', 'server');
    await reaches(id, 'completed');
    assert.equal(computations(), before + 1);
  });

  await step('an interrupted transfer resumes after a restart, without computing again', async () => {
    const before = computations();
    const uploads = () => agentLog().split(': uploading').length;
    const sent = uploads();
    const { id } = await submit({ durationMs: 4000, sizeBytes: 4096 });
    await until('computing', async () => computations() > before);
    compose('stop', 'rustfs');
    await until('uploading', async () => uploads() > sent);
    await killAgent();
    compose('start', 'rustfs');
    startAgent();
    await reaches(id, 'completed');
    assert.equal(computations(), before + 1);
  });

  await step('a computation cut by the end of the agent is given back', async () => {
    const before = computations();
    const { id } = await submit({ durationMs: 120_000 });
    await until('computing', async () => computations() > before);
    await killAgent();
    startAgent();
    await reaches(id, 'retrying', 60);
    await send('POST', `/jobs/${id}/cancel`);
  });

  const [{ id: workerId }] = (await send('GET', '/admin/workers', undefined, admin)).items;
  const policy = (body) => send('PUT', `/admin/workers/${workerId}/resources`, body, admin);
  const worker = async () => (await send('GET', '/admin/workers', undefined, admin)).items[0];
  const hour = (offset) => new Date(Date.now() + offset * 3_600_000).toISOString().slice(11, 16);
  const everyDay = [1, 2, 3, 4, 5, 6, 7];
  const waiting = async (id, reason) => until(`blocked: ${reason}`, async () => (await job(id)).blockedReason === reason);

  await step('the measures of the computer reach the server', async () => {
    const seen = await until('metrics', async () => (await worker()).metrics);
    assert.ok(seen.ramTotalBytes > 0 && seen.diskFreeBytes > 0, JSON.stringify(seen));
    assert.ok(Date.now() - Date.parse((await worker()).metricsAt) < 60_000);
  });

  await step('a pause by the administrator lets the job finish and blocks the next one', async () => {
    const before = computations();
    const running = await submit({ durationMs: 8000 });
    await until('computing', async () => computations() > before);
    await policy({ paused: true });
    await reaches(running.id, 'completed', 60);
    const next = await submit({ sizeBytes: 100 });
    await waiting(next.id, 'worker_paused');
    await sleep(7000);
    assert.equal((await job(next.id)).status, 'queued');
    assert.equal(computations(), before + 1);
    await policy({});
    await reaches(next.id, 'completed', 60);
  });

  await step('out of its schedule the agent says why and takes nothing', async () => {
    await policy({ timezone: 'UTC', windows: [{ days: everyDay, start: hour(2), end: hour(3) }] });
    const found = await until('out of schedule', async () => (await worker()).availability?.reason === 'out_of_schedule' && (await worker()));
    assert.equal(found.availability.available, false);
    const { id } = await submit({ sizeBytes: 100 });
    await waiting(id, 'worker_unavailable');
    await policy({ timezone: 'UTC', windows: [{ days: everyDay, start: hour(-1), end: hour(1) }] });
    await reaches(id, 'completed', 60);
    await until('available again', async () => (await worker()).availability?.available === true);
  });

  await step('at the end of a window the cancel policy stops the job, which goes back to the queue', async () => {
    const before = computations();
    await policy({ timezone: 'UTC', endPolicy: 'cancel', windows: [{ days: everyDay, start: hour(-1), end: hour(1) }] });
    const { id } = await submit({ durationMs: 120_000 });
    await until('computing', async () => computations() > before);
    await policy({ timezone: 'UTC', endPolicy: 'cancel', windows: [{ days: everyDay, start: hour(2), end: hour(3) }] });
    await reaches(id, 'retrying', 60);
    assert.match(agentLog(), /stopped: end of the schedule window/);
    await send('POST', `/jobs/${id}/cancel`);
    await policy({});
  });

  await step('a local pause and an emergency stop work from the console', async () => {
    run(agentExe, agentArgs('pause'));
    await until('local pause', async () => (await worker()).availability?.reason === 'local_pause');
    const { id } = await submit({ sizeBytes: 100 });
    await waiting(id, 'worker_unavailable');
    run(agentExe, agentArgs('resume'));
    await reaches(id, 'completed', 60);

    const before = computations();
    const long = await submit({ durationMs: 120_000 });
    await until('computing', async () => computations() > before);
    run(agentExe, agentArgs('emergency-stop'));
    await reaches(long.id, 'retrying', 60);
    assert.match(agentLog(), /stopped: emergency stop/);
    await until('paused after the stop', async () => (await worker()).availability?.reason === 'local_pause');
    await send('POST', `/jobs/${long.id}/cancel`);
    run(agentExe, agentArgs('resume'));
    await until('available', async () => (await worker()).availability?.available === true);
  });

  await step('nothing is left behind, and no secret is written in clear', async () => {
    await until('workspace empty', async () => readdirSync(join(data, 'workspace')).length === 0, 30);
    // The running agent holds its lock file.
    await killAgent();
    for (const entry of readdirSync(data, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) assert.doesNotMatch(readFileSync(join(entry.parentPath, entry.name), 'latin1'), /rh[we]_/);
    }
    assert.doesNotMatch(compose('logs', 'server'), /rh[we]_[A-Za-z0-9]/);
  });
}

try {
  await prepare();
  await scenarios();
} catch (error) {
  console.error(error.message);
  console.error(agentLog().split('\n').slice(-30).join('\n'));
  process.exitCode = 1;
} finally {
  if (agent) await killAgent();
  compose('down', '-v', '--rmi', 'local');
  rmSync(data, { recursive: true, force: true });
}
