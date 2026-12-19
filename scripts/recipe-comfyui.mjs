// Manual recipe on a Windows PC with an NVIDIA GPU: the Compose stack, the release
// agent installing ComfyUI from the shipped manifests, then the image and
// video operations. It downloads gigabytes and is never run by CI.
//   RENDERHUB_RECIPE_DATA  agent data directory, kept between runs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { deflateSync, crc32 } from 'node:zlib';

const data = process.env.RENDERHUB_RECIPE_DATA;
assert.ok(data, 'RENDERHUB_RECIPE_DATA is required');
const catalog = (folder) => readdirSync(`catalog/comfyui/${folder}`).filter((name) => name.endsWith('.json'))
  .map((name) => JSON.parse(readFileSync(`catalog/comfyui/${folder}/${name}`, 'utf8')));
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const secret = () => randomBytes(24).toString('hex');
const env = { ...process.env, POSTGRES_PASSWORD: secret(), S3_ACCESS_KEY: randomBytes(12).toString('hex'), S3_SECRET_KEY: secret() };
const project = ['compose', '-p', 'renderhub-recipe', '-f', 'compose.yaml', '-f', 'prototypes/rh02/compose.local.yaml'];
const run = (command, args, options = {}) =>
  execFileSync(command, args, { env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'], ...options });
const agentExe = join('target', 'release', 'renderhub-agent.exe');
const agentArgs = (...args) => ['--data-dir', data, ...args];
const base = 'http://127.0.0.1:13000/api/v1';

let admin;
let client;
let agent;

async function send(method, path, body, headers = client) {
  const answer = await fetch(base + path, {
    method, headers: { ...headers, ...(body && { 'content-type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }),
  });
  const text = await answer.text();
  assert.ok(answer.ok, `${method} ${path}: ${answer.status} ${text}`);
  return text ? JSON.parse(text) : null;
}
const asAdmin = (method, path, body) => send(method, `/admin${path}`, body, admin);

async function until(label, check, seconds) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(2000)) {
    const found = await check();
    if (found) return found;
  }
  throw new Error(`timeout: ${label}`);
}

/** A grey 1024×1024 PNG whose red channel marks the area to repaint. */
function mask() {
  const side = 1024;
  const rows = Buffer.alloc(side * (side * 3 + 1));
  for (let y = 520; y < 940; y += 1) {
    for (let x = 620; x < 940; x += 1) rows[y * (side * 3 + 1) + 1 + x * 3] = 255;
  }
  const chunk = (type, content) => {
    const body = Buffer.concat([Buffer.from(type), content]);
    const framed = Buffer.alloc(body.length + 8);
    framed.writeUInt32BE(content.length, 0);
    body.copy(framed, 4);
    framed.writeUInt32BE(crc32(body), body.length + 4);
    return framed;
  };
  const header = Buffer.from([0, 0, 4, 0, 0, 0, 4, 0, 8, 2, 0, 0, 0]);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

async function upload(content) {
  const sha256 = createHash('sha256').update(content).digest('hex');
  const prepared = await send('POST', '/assets/uploads', { name: 'mask.png', contentType: 'image/png', sizeBytes: content.length, sha256 });
  const sent = await fetch(prepared.uploadUrl, { method: prepared.method, headers: prepared.headers, body: content });
  assert.ok(sent.ok, `upload: ${sent.status}`);
  return (await send('POST', `/assets/uploads/${prepared.uploadId}/complete`)).id;
}

async function render(operationId, parameters, inputs) {
  const started = Date.now();
  const { id } = await send('POST', '/jobs', { operationId, version: '1.0.0', parameters, ...(inputs && { inputs }) },
    { ...client, 'idempotency-key': randomUUID() });
  const job = await until(operationId, async () => {
    const found = await send('GET', `/jobs/${id}`);
    assert.notEqual(found.status, 'failed', JSON.stringify(found));
    return found.status === 'completed' && found;
  }, 3600);
  const asset = await send('GET', `/assets/${job.outputs[0].assetId}`);
  console.log(`ok  ${operationId}: ${Math.round((Date.now() - started) / 1000)} s, ${asset.sizeBytes} bytes`);
  return asset.id;
}

async function prepare() {
  run('cargo', ['build', '--release', '--locked'], { stdio: 'inherit' });
  run('docker', [...project, 'up', '-d', '--build', '--wait'], { stdio: 'inherit' });
  const password = secret();
  run('docker', [...project, 'exec', '-T', '-e', 'ADMIN_EMAIL=admin@example.invalid', 'server',
    'npm', 'run', 'seed:admin', '-w', '@renderhub/server'], { input: password });
  const login = await fetch(`${base}/admin/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@example.invalid', password }),
  });
  admin = { cookie: login.headers.get('set-cookie').split(';')[0], 'x-csrf-token': (await login.json()).csrfToken };
  const application = await asAdmin('POST', '/applications', { name: 'recipe' });
  client = { authorization: `Bearer ${(await asAdmin('POST', `/applications/${application.id}/keys`)).key}` };

  // Publishing accepts the licences named by the manifests, on this PC only.
  const [providers, models, operations] = [catalog('providers'), catalog('models'), catalog('operations')];
  for (const manifest of providers) {
    await asAdmin('POST', '/providers', manifest);
    await asAdmin('POST', `/providers/${manifest.providerId}/versions/${manifest.version}/publish`, { licenseAccepted: true });
  }
  for (const manifest of models) {
    await asAdmin('POST', '/models', manifest);
    await asAdmin('POST', `/models/${manifest.id}/versions/${manifest.version}/publish`, { licenseAccepted: true });
  }
  for (const manifest of operations) {
    await asAdmin('POST', '/operations', manifest);
    await asAdmin('POST', `/operations/${manifest.id}/versions/${manifest.version}/publish`);
  }
  const worker = await asAdmin('POST', '/workers', { label: 'recipe' });
  await asAdmin('PUT', `/workers/${worker.id}/config`, {
    providers: providers.map(({ providerId, version: wanted }) => ({ providerId, version: wanted })),
    models: models.map(({ id, version: wanted }) => ({ modelId: id, version: wanted })),
  });
  const { token } = await asAdmin('POST', `/workers/${worker.id}/enrollment`);
  run(agentExe, agentArgs('enroll', 'http://127.0.0.1:13000'), { input: token });
  return { worker, operations: operations.length, version };
}

try {
  const { worker, operations } = await prepare();
  agent = spawn(agentExe, agentArgs('run', '--no-tray'), { stdio: 'ignore' });
  const started = Date.now();
  let shown = '';
  await until('installation', async () => {
    const view = await asAdmin('GET', `/workers/${worker.id}/deployment`);
    const items = [...view.providers, ...view.models];
    const state = items.map((item) => `${item.providerId ?? item.modelId}=${item.state}${item.error ? `:${item.error}` : ''}`).join(' ');
    if (state !== shown) console.log(`    ${shown = state}`);
    assert.ok(!items.some((item) => item.state === 'failed'), state);
    return view.operations.filter((operation) => operation.ready).length === operations;
  }, 3600);
  console.log(`ok  installation and ${operations} operations ready (${Math.round((Date.now() - started) / 1000)} s)`);

  const prompt = 'a tidy desk with a glass jar of coins and a paper notebook, soft morning light';
  const source = await render('comfyui.text-to-image', { prompt, seed: 7 });
  await render('comfyui.image-to-image', { prompt: 'the same desk as a watercolour painting', strength: 0.6 }, { sourceImage: source });
  await render('comfyui.image-inpaint', { prompt: 'a small green plant in a pot' }, { sourceImage: source, maskImage: await upload(mask()) });
  await render('comfyui.image-upscale', {}, { sourceImage: source });
  const clip = await render('comfyui.text-to-video', { prompt: `${prompt}, slow camera push in`, frames: 49, seed: 7 });
  await render('comfyui.image-to-video', { prompt: 'slow camera push in, the light moves gently', frames: 49 }, { sourceImage: source });
  await render('comfyui.ltx-text-to-video', { prompt: `${prompt}, slow camera push in`, frames: 49, seed: 7 });
  await render('comfyui.video-interpolate', { multiplier: 2 }, { sourceVideo: clip });
  await render('comfyui.video-upscale', {}, { sourceVideo: clip });
  await render('comfyui.ltx-image-to-video', { prompt: 'slow camera push in, the light moves gently', frames: 49 }, { sourceImage: source });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (agent) {
    try {
      run(agentExe, agentArgs('stop'));
    } catch {
      agent.kill();
    }
  }
  run('docker', [...project, 'down', '-v', '--rmi', 'local'], { stdio: 'inherit' });
}
