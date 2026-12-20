// End to end of the server stack built by Compose: a client submits a job and a
// simulated worker runs it through the published protocol. Runs on Linux too,
// unlike test-agent-e2e.mjs which drives the real Windows agent.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { verifyWebhook } from '../examples/verify-webhook.mjs';
import { consoleScenario } from './e2e-console.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const secret = () => randomBytes(24).toString('hex');
const env = {
  ...process.env, POSTGRES_PASSWORD: secret(), S3_ACCESS_KEY: randomBytes(12).toString('hex'), S3_SECRET_KEY: secret(),
  ALLOW_TEST_PROVIDER: 'true',
  // OAuth on the loopback interface, so that an assistant can be connected.
  PUBLIC_BASE_URL: 'http://127.0.0.1:13000',
  SECRETS_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  // The receiver of this test is a container of the same network, on a private address.
  WEBHOOK_ALLOWED_PRIVATE_HOSTS: 'renderhub-compose-e2e-sink',
};
const project = ['compose', '-p', 'renderhub-compose-e2e', '-f', 'compose.yaml', '-f', 'prototypes/rh02/compose.local.yaml'];
const compose = (args, options = {}) =>
  execFileSync('docker', [...project, ...args], { cwd: root, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...options });

const base = 'http://127.0.0.1:13000';
const SINK = 'renderhub-compose-e2e-sink';
// Prints every request it receives, one JSON line each.
const sink = "require('node:http').createServer((q,s)=>{let b='';q.on('data',c=>b+=c);q.on('end',()=>{console.log(JSON.stringify({headers:q.headers,body:b}));s.writeHead(204).end()})}).listen(8080)";
const startSink = () => compose(['run', '-d', '--no-deps', '--name', SINK, '--entrypoint', 'node', 'server', '-e', sink]);
const sinkRequests = () => execFileSync('docker', ['logs', SINK], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
  .split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line));

async function send(method, path, { body, headers, expect = [200, 201, 202, 204] } = {}) {
  const answer = await fetch(`${base}${path}`, {
    method, headers: { ...headers, ...(body && { 'content-type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }),
  });
  const text = await answer.text();
  assert.ok(expect.includes(answer.status), `${method} ${path}: ${answer.status} ${text}`);
  return { status: answer.status, body: text ? JSON.parse(text) : null, headers: answer.headers };
}

async function scenario() {
  await send('GET', '/health');
  await send('GET', '/ready');
  // The console is built into the image and served by the same server.
  const page = await fetch(`${base}/`);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  const script = (await page.text()).match(/src="(\/assets\/[^"]+\.js)"/)[1];
  assert.ok((await fetch(`${base}${script}`)).ok, 'the script of the console');

  const password = secret();
  compose(['exec', '-T', '-e', 'ADMIN_EMAIL=admin@example.invalid', 'server', 'npm', 'run', 'seed:admin', '-w', '@renderhub/server'],
    { input: password });
  const login = await send('POST', '/api/v1/admin/auth/login', { body: { email: 'admin@example.invalid', password } });
  const admin = { cookie: login.headers.get('set-cookie').split(';')[0], 'x-csrf-token': login.body.csrfToken };
  const asAdmin = async (method, path, body) => (await send(method, `/api/v1/admin${path}`, { body, headers: admin })).body;

  const application = await asAdmin('POST', '/applications', { name: 'compose-e2e' });
  const client = { authorization: `Bearer ${(await asAdmin('POST', `/applications/${application.id}/keys`)).key}` };
  await asAdmin('POST', '/operations', {
    id: 'mock.render', providerId: 'mock', version: '1.0.0', displayName: 'Fictional render', status: 'draft',
    parameterSchema: { type: 'object', additionalProperties: false, properties: {} }, inputs: [],
    outputs: [{ name: 'image', mimeTypes: ['image/png'], required: true }],
    dependencies: [{ modelId: 'mock-model', version: '1.0.0' }], requirements: { gpuRequired: false },
    timeoutSeconds: 60, workflow: { 1: { class_type: 'Fictional', inputs: {} } },
  });
  await asAdmin('POST', '/operations/mock.render/versions/1.0.0/publish');

  startSink();
  const webhook = await asAdmin('PUT', `/applications/${application.id}/webhook`, { url: `http://${SINK}:8080/hooks` });

  const key = randomUUID();
  const submit = async () => (await send('POST', '/api/v1/jobs', {
    body: { operationId: 'mock.render', version: '1.0.0', parameters: {} }, headers: { ...client, 'idempotency-key': key },
  })).body;
  const job = await submit();
  assert.equal((await submit()).id, job.id, 'a replay must not create a job');

  const worker = await asAdmin('POST', '/workers', { label: 'simulated' });
  const { token } = await asAdmin('POST', `/workers/${worker.id}/enrollment`);
  const enrolled = (await send('POST', '/api/v1/worker/enroll', {
    body: { enrollmentToken: token, version, installationId: 'compose-e2e', os: 'simulated' },
  })).body;
  const agent = { authorization: `Bearer ${enrolled.credential}` };
  const asWorker = async (path, body, expect) => send('POST', `/api/v1/worker${path}`, { body, headers: agent, expect });

  await asWorker('/sync', { version, appliedRevision: 0, inventory: { ready: true, operations: ['mock.render@1.0.0'] } });
  const claim = (await asWorker('/claim')).body;
  assert.equal(claim.jobId, job.id);
  assert.deepEqual([claim.execution.output, claim.execution.workflow[1].class_type], ['image', 'Fictional']);
  const proof = { leaseToken: claim.leaseToken };
  const attempt = `/attempts/${claim.attemptId}`;
  await asWorker(`${attempt}/renew`, { ...proof, phase: 'running', progress: 50 });

  const content = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), randomBytes(56)]);
  const sha256 = createHash('sha256').update(content).digest('hex');
  const upload = (await asWorker(`${attempt}/uploads`,
    { ...proof, outputName: 'image', name: 'result.png', contentType: 'image/png', sizeBytes: content.length, sha256 })).body;
  for (const part of upload.parts) {
    const sent = await fetch(part.url, {
      method: 'PUT', headers: part.headers, body: content.subarray(part.offset, part.offset + part.length),
    });
    assert.ok(sent.ok, `upload: ${sent.status}`);
  }
  await asWorker(`${attempt}/uploads/${upload.uploadId}/complete`, proof);
  await asWorker(`${attempt}/complete`, { leaseToken: 'fictional-old-token' }, [409]);
  await asWorker(`${attempt}/complete`, proof);

  const done = (await send('GET', `/api/v1/jobs/${job.id}`, { headers: client })).body;
  assert.equal(done.status, 'completed');
  const asset = (await send('GET', `/api/v1/assets/${done.outputs[0].assetId}`, { headers: client })).body;
  assert.equal(asset.sha256, sha256);

  let requests = [];
  for (let tries = 0; tries < 60 && requests.length === 0; tries += 1) {
    await sleep(500);
    requests = sinkRequests();
  }
  assert.equal(requests.length, 1, 'the completion is notified once');
  const event = verifyWebhook(webhook.secret, requests[0].headers, requests[0].body, new Set());
  assert.deepEqual([event.type, event.jobId, event.status], ['job.completed', job.id, 'completed']);
  const [delivery] = await asAdmin('GET', `/applications/${application.id}/webhook/deliveries`).then((found) => found.items);
  assert.equal(delivery.status, 'delivered');

  await consoleScenario({
    base, password, asAdmin, client, send, asWorker,
    sync: (operations = ['mock.render@1.0.0', 'mock.echo@1.0.0']) =>
      asWorker('/sync', { version, appliedRevision: 0, inventory: { ready: true, operations } }),
  });

  assert.doesNotMatch(compose(['logs', 'server']), /rh[weak]_[A-Za-z0-9]|whsec_/);
}

try {
  compose(['up', '-d', '--build', '--wait'], { stdio: 'inherit' });
  await scenario();
  console.log('ok  compose end to end');
} catch (error) {
  console.error(error.message);
  try {
    console.error(compose(['logs', '--tail', '40', 'server']));
  } catch { /* nothing was started */ }
  process.exitCode = 1;
} finally {
  try {
    execFileSync('docker', ['rm', '-f', SINK], { stdio: 'ignore' });
  } catch { /* never started */ }
  compose(['down', '-v', '--rmi', 'local'], { stdio: 'inherit' });
}
