// Manual recipe on a Windows PC: the Compose stack, the release agent installing
// Remotion from the shipped manifests, then render jobs. It downloads hundreds of
// megabytes and is never run by CI.
//   RENDERHUB_RECIPE_DATA   agent data directory, kept between runs
//   RENDERHUB_RECIPE_MEDIA  folder of image.png, and of clip.mp4, clicks.wav,
//                           music.wav and voice.wav as prototypes/sp09/render.mjs writes them
//   RENDERHUB_RECIPE_OUT    folder receiving the videos
//   RENDERHUB_RECIPE_ONLY   "cancel" skips the renders and only tries the cancellation
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { URLSearchParams } from 'node:url';

const required = (name) => {
  assert.ok(process.env[name], `${name} is required`);
  return path.resolve(process.env[name]);
};
const data = required('RENDERHUB_RECIPE_DATA');
const mediaFolder = required('RENDERHUB_RECIPE_MEDIA');
const out = required('RENDERHUB_RECIPE_OUT');
const catalog = (folder) => readdirSync(`catalog/remotion/${folder}`)
  .map((name) => JSON.parse(readFileSync(`catalog/remotion/${folder}/${name}`, 'utf8')));
const secret = () => randomBytes(24).toString('hex');
const env = { ...process.env, POSTGRES_PASSWORD: secret(), S3_ACCESS_KEY: randomBytes(12).toString('hex'), S3_SECRET_KEY: secret() };
const project = ['compose', '-p', 'renderhub-recipe', '-f', 'compose.yaml', '-f', 'prototypes/rh02/compose.local.yaml'];
const run = (command, args, options = {}) =>
  execFileSync(command, args, { env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'], ...options });
const agentExe = path.join('target', 'release', 'renderhub-agent.exe');
const agentArgs = (...args) => ['--data-dir', data, ...args];
const base = 'http://127.0.0.1:13000/api/v1';

let admin;
let client;
let agent;
let applicationId;

async function send(method, url, body, headers = client) {
  const answer = await fetch(base + url, {
    method, headers: { ...headers, ...(body && { 'content-type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }),
  });
  const text = await answer.text();
  assert.ok(answer.ok, `${method} ${url}: ${answer.status} ${text}`);
  return text ? JSON.parse(text) : null;
}
const asAdmin = (method, url, body) => send(method, `/admin${url}`, body, admin);

async function until(label, check, seconds) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(1000)) {
    const found = await check();
    if (found) return found;
  }
  throw new Error(`timeout: ${label}`);
}

async function upload(name, contentType, content) {
  const sent = await fetch(`${base}/admin/assets?${new URLSearchParams({ applicationId, name, contentType })}`, {
    method: 'POST', headers: { ...admin, 'content-type': 'application/octet-stream' }, body: content,
  });
  assert.ok(sent.ok, `${name}: ${sent.status} ${await sent.clone().text()}`);
  return (await sent.json()).id;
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
  applicationId = (await asAdmin('POST', '/applications', { name: 'recipe' })).id;
  client = { authorization: `Bearer ${(await asAdmin('POST', `/applications/${applicationId}/keys`)).key}` };

  // Publishing accepts the licences named by the manifests, on this PC only.
  const [providers, operations] = [catalog('providers'), catalog('operations')];
  for (const manifest of providers) {
    await asAdmin('POST', '/providers', manifest);
    await asAdmin('POST', `/providers/${manifest.providerId}/versions/${manifest.version}/publish`, { licenseAccepted: true });
  }
  for (const manifest of operations) {
    await asAdmin('POST', '/operations', manifest);
    await asAdmin('POST', `/operations/${manifest.id}/versions/${manifest.version}/publish`);
    await asAdmin('PATCH', `/operations/${manifest.id}`, { defaultVersion: manifest.version });
  }
  const worker = await asAdmin('POST', '/workers', { label: 'recipe' });
  await asAdmin('PUT', `/workers/${worker.id}/config`, {
    providers: providers.map(({ providerId, version }) => ({ providerId, version })), models: [],
  });
  const { token } = await asAdmin('POST', `/workers/${worker.id}/enrollment`);
  run(agentExe, agentArgs('enroll', 'http://127.0.0.1:13000'), { input: token });
  return { worker, installed: path.join(data, 'providers', 'remotion', providers[0].version) };
}

async function submit(composition, parameters = {}) {
  const id = await upload('composition.json', 'application/json', JSON.stringify(composition));
  return send('POST', '/jobs', { operationId: 'remotion.video', parameters, inputs: { composition: id } },
    { ...client, 'idempotency-key': randomUUID() });
}

const ended = (id, seconds) => until(id, async () => {
  const found = await send('GET', `/jobs/${id}`);
  return ['completed', 'failed', 'cancelled'].includes(found.status) && found;
}, seconds);

// The frame of each white square against the time of each click, read back from the file.
function measure(installed, file) {
  const tools = path.join(installed, 'node_modules/@remotion/compositor-win32-x64-msvc');
  const tool = (name, args) => execFileSync(path.join(tools, `${name}.exe`), args, { cwd: tools, maxBuffer: 1 << 29 });
  const { streams, format } = JSON.parse(tool('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]));
  const video = streams.find((stream) => stream.codec_type === 'video');
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  const probed = `${video.codec_name} ${video.width}x${video.height} ${video.nb_frames} frames, ${audio?.codec_name ?? 'no audio'}, ${Number(format.duration).toFixed(2)} s`;

  // A composition without sound gives a video without an audio track.
  if (!audio) return probed;
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'renderhub-recipe-'));
  tool('ffmpeg', ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le', path.join(scratch, 'audio.wav')]);
  const whole = readFileSync(path.join(scratch, 'audio.wav'));
  const pcm = whole.subarray(whole.indexOf('data') + 8);
  const clicks = [];
  for (let i = 0; i < pcm.length / 2; i += 1) {
    if (Math.abs(pcm.readInt16LE(i * 2)) > 0.75 * 32767) { clicks.push(i / 48000); i += 48000; }
  }
  tool('ffmpeg', ['-v', 'error', '-i', file, '-an', '-vf', 'crop=16:16:4:4', '-pix_fmt', 'gray', '-c:v', 'rawvideo', '-f', 'image2', path.join(scratch, '%05d.raw')]);
  const flashes = readdirSync(scratch).filter((name) => name.endsWith('.raw')).sort()
    .flatMap((name, frame) => (readFileSync(path.join(scratch, name))[136] > 200 ? [frame] : []));
  rmSync(scratch, { recursive: true });
  const offsets = flashes.map((frame) => Math.min(...clicks.map((click) => Math.abs(click - frame / 30))) * 1000);
  return `${probed}; ${flashes.length} flashes, ${clicks.length} clicks, worst offset ${offsets.length ? Math.max(...offsets).toFixed(1) : '-'} ms`;
}

// Memory of the processes of the agent, memory and temperature of the card.
function sample() {
  const [ram] = run('powershell', ['-NoProfile', '-Command',
    "[int](((Get-Process node,chrome-headless-shell,ffmpeg,remotion -ErrorAction SilentlyContinue | Where-Object { $_.Path -like \"$env:RECIPE_DATA*\" } | Measure-Object WorkingSet64 -Sum).Sum) / 1MB)"],
  { env: { ...env, RECIPE_DATA: data } }).trim().split('\n');
  const [vram, heat] = run('nvidia-smi', ['--query-gpu=memory.used,temperature.gpu', '--format=csv,noheader,nounits']).split(',').map(Number);
  return { ram: Number(ram), vram, heat };
}

async function render(installed, name, composition, parameters = {}) {
  const started = Date.now();
  const { id } = await submit(composition, parameters);
  const peak = { ram: 0, vram: 0, heat: 0 };
  const job = await until(id, async () => {
    const found = await send('GET', `/jobs/${id}`);
    if (['completed', 'failed', 'cancelled'].includes(found.status)) return found;
    const now = sample();
    for (const key of Object.keys(peak)) peak[key] = Math.max(peak[key], now[key]);
    return false;
  }, 3600);
  assert.equal(job.status, 'completed', JSON.stringify(job));
  const seconds = Math.round((Date.now() - started) / 1000);
  const { url } = await send('GET', `/assets/${job.outputs[0].assetId}/download`);
  const file = path.join(out, `${name}.mp4`);
  writeFileSync(file, Buffer.from(await (await fetch(url)).arrayBuffer()));
  const size = (statSync(file).size / 1e6).toFixed(1);
  console.log(`ok  ${name}: job ${seconds} s, ${size} MB; ${measure(installed, file)}; peak ${peak.ram} MB of RAM, ${peak.vram} MiB of VRAM, ${peak.heat} °C`);
}

// What the sample composition does not reach: a portrait canvas, the other ends
// of a short clip, values below zero and a line.
function edges(assets) {
  const cut = { type: 'cut', durationFrames: 0 };
  const box = { startFrame: 0, endFrame: 180 };
  const clip = { ...box, type: 'video', left: 20, width: 320, height: 180, assetId: assets['clip.mp4'] };
  const data = [{ label: 'Janv.', value: 120 }, { label: 'Févr.', value: -80 }, { label: 'Mars', value: 40 }];
  return {
    schemaVersion: '1.0.0', width: 360, height: 640, fps: 30, audioTracks: [],
    scenes: [{ id: 'edges', durationFrames: 180, backgroundColor: '#101828', transition: cut, layers: [
      { ...clip, top: 10, shortClip: 'freeze' },
      { ...clip, top: 200, shortClip: 'stop' },
      { ...box, type: 'chart', chartType: 'bar', left: 0, top: 390, width: 180, height: 200, data },
      { ...box, type: 'chart', chartType: 'line', left: 180, top: 390, width: 180, height: 200, data },
      { ...box, type: 'shape', shape: 'line', color: '#ffffff', left: 20, top: 610, width: 320, height: 4 },
    ] }],
  };
}

const browsers = () => Number(run('powershell', ['-NoProfile', '-Command',
  "@(Get-Process chrome-headless-shell -ErrorAction SilentlyContinue | Where-Object { $_.Path -like \"$env:RECIPE_DATA*\" }).Count"],
{ env: { ...env, RECIPE_DATA: data } }).trim());

async function renders(installed, worker, assets, example) {
  await render(installed, '30s-standard', example(30));
  await render(installed, '30s-preview', example(30), { profile: 'preview' });
  await render(installed, '30s-standard-card', example(30), { encoder: 'auto' });
  await render(installed, '30s-high', example(30), { profile: 'high' });
  await asAdmin('PUT', `/workers/${worker.id}/resources`, { renderConcurrency: 1 });
  await sleep(5000);
  await render(installed, '30s-one-page', example(30));
  await asAdmin('PUT', `/workers/${worker.id}/resources`, {});
  await sleep(5000);
  const large = { ...edges(assets), width: 2160, height: 3840 };
  await render(installed, 'high-4k', large, { profile: 'high', encoder: 'auto' });
  await render(installed, 'edges', edges(assets));
  await render(installed, '5min-preview', example(300), { profile: 'preview' });
  await render(installed, '5min-standard', example(300));

  const broken = await upload('broken.mp4', 'video/mp4', readFileSync(path.join(mediaFolder, 'clip.mp4')).subarray(0, 400));
  const composition = edges({ 'clip.mp4': broken });
  const refused = await ended((await submit(composition)).id, 600);
  assert.equal(refused.status, 'failed', JSON.stringify(refused));
  console.log(`ok  broken media: ${JSON.stringify(refused.error ?? refused)}`);
}

try {
  mkdirSync(out, { recursive: true });
  execFileSync(process.execPath, ['--import', 'tsx', 'prototypes/sp09/composition.mjs', out]);
  const { worker, installed } = await prepare();
  agent = spawn(agentExe, agentArgs('run', '--no-tray'), { stdio: 'ignore' });
  const started = Date.now();
  let shown = '';
  await until('installation', async () => {
    const view = await asAdmin('GET', `/workers/${worker.id}/deployment`);
    const state = view.providers.map((item) => `${item.providerId}=${item.state}${item.error ? `:${item.error}` : ''}`).join(' ');
    if (state !== shown) console.log(`    ${shown = state}`);
    assert.ok(!view.providers.some((item) => item.state === 'failed'), state);
    return view.operations.some((operation) => operation.ready);
  }, 3600);
  console.log(`ok  installation (${Math.round((Date.now() - started) / 1000)} s)`);

  const assets = {};
  for (const [name, type] of [['image.png', 'image/png'], ['clip.mp4', 'video/mp4'], ['clicks.wav', 'audio/wav'],
    ['music.wav', 'audio/wav'], ['voice.wav', 'audio/wav']]) {
    assets[name] = await upload(name, type, readFileSync(path.join(mediaFolder, name)));
  }
  const example = (seconds) => JSON.parse(readFileSync(path.join(out, `composition-${seconds}.json`), 'utf8'),
    // The console takes no SVG: the picture of the sample is a PNG here.
    (key, value) => (key === 'assetId' ? assets[value === 'image.svg' ? 'image.png' : value] : value));

  if (process.env.RENDERHUB_RECIPE_ONLY !== 'cancel') await renders(installed, worker, assets, example);

  const { id } = await submit(example(300));
  await until('rendering', async () => (await send('GET', `/jobs/${id}`)).progress > 2 && browsers() > 0, 600);
  await send('POST', `/jobs/${id}/cancel`);
  assert.equal((await ended(id, 120)).status, 'cancelled');
  await until('browser closed', () => browsers() === 0, 30);
  await until('temporary files removed', () => readdirSync(path.join(data, 'workspace')).length === 0, 60);
  console.log('ok  cancelled, no browser left running and no temporary file');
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
