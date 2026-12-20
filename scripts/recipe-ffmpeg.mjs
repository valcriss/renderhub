// Manual recipe on a Windows PC: the Compose stack, the release agent installing
// FFmpeg from the shipped manifest, then one job per operation. It downloads about
// 200 MB (unless the archive is already in the data directory) and is never run by CI.
//   RENDERHUB_RECIPE_DATA   agent data directory, kept between runs
//   RENDERHUB_RECIPE_OUT    folder receiving the sources and the results
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { URLSearchParams } from 'node:url';

const required = (name) => {
  assert.ok(process.env[name], `${name} is required`);
  return path.resolve(process.env[name]);
};
const data = required('RENDERHUB_RECIPE_DATA');
const out = required('RENDERHUB_RECIPE_OUT');
const catalog = (folder) => readdirSync(`catalog/ffmpeg/${folder}`)
  .map((name) => JSON.parse(readFileSync(`catalog/ffmpeg/${folder}/${name}`, 'utf8')));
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
  return { worker, installed: path.join(data, 'providers', 'ffmpeg', providers[0].version) };
}

const submit = (operationId, parameters, inputs) =>
  send('POST', '/jobs', { operationId, parameters, inputs }, { ...client, 'idempotency-key': randomUUID() });

const ended = (id, seconds) => until(id, async () => {
  const found = await send('GET', `/jobs/${id}`);
  return ['completed', 'failed', 'cancelled'].includes(found.status) && found;
}, seconds);

const binaries = (installed) => {
  const root = path.join(installed, 'ffmpeg');
  return path.join(root, readdirSync(root, { withFileTypes: true }).find((entry) => entry.isDirectory()).name, 'bin');
};

function probe(bin, file) {
  const { streams, format } = JSON.parse(run(path.join(bin, 'ffprobe.exe'),
    ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', file]));
  const described = streams.map((stream) => (stream.codec_type === 'video'
    ? `${stream.codec_name} ${stream.width}x${stream.height} ${stream.nb_read_frames} frames`
    : `${stream.codec_name} ${stream.channels} ch`));
  return `${described.join(', ')}, ${Number(format.duration ?? 0).toFixed(2)} s`;
}

async function operate(bin, label, operationId, parameters, inputs) {
  const started = Date.now();
  const { id } = await submit(operationId, parameters, inputs);
  const job = await ended(id, 1800);
  assert.equal(job.status, 'completed', JSON.stringify(job));
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const results = [];
  for (const [index, output] of job.outputs.entries()) {
    const { url } = await send('GET', `/assets/${output.assetId}/download`);
    const file = path.join(out, `${label}-${index}`);
    writeFileSync(file, Buffer.from(await (await fetch(url)).arrayBuffer()));
    results.push(probe(bin, file));
  }
  console.log(`ok  ${label}: ${seconds} s, ${results.length} file(s); ${results[0]}`);
  return job.outputs;
}

const running = () => Number(run('powershell', ['-NoProfile', '-Command',
  "@(Get-Process ffmpeg -ErrorAction SilentlyContinue | Where-Object { $_.Path -like \"$env:RECIPE_DATA*\" }).Count"],
{ env: { ...env, RECIPE_DATA: data } }).trim());

try {
  mkdirSync(out, { recursive: true });
  const { worker, installed } = await prepare();
  agent = spawn(agentExe, agentArgs('run', '--no-tray'), { stdio: 'ignore' });
  const started = Date.now();
  let shown = '';
  await until('installation', async () => {
    const view = await asAdmin('GET', `/workers/${worker.id}/deployment`);
    const state = view.providers.map((item) => `${item.providerId}=${item.state}${item.error ? `:${item.error}` : ''}`).join(' ');
    if (state !== shown) console.log(`    ${shown = state}`);
    assert.ok(!view.providers.some((item) => item.state === 'failed'), state);
    return view.operations.length === 6 && view.operations.every((operation) => operation.ready);
  }, 3600);
  console.log(`ok  installation (${Math.round((Date.now() - started) / 1000)} s), six operations ready`);

  const bin = binaries(installed);
  const make = (name, args) => {
    run(path.join(bin, 'ffmpeg.exe'), ['-v', 'error', '-y', ...args.split(' '), path.join(out, name)]);
    return path.join(out, name);
  };
  const source = async (name, type, args) => upload(name, type, readFileSync(make(name, args)));
  const picture = (size, rate, seconds) => `-f lavfi -i testsrc2=size=${size}:rate=${rate}:duration=${seconds}`;
  const tone = (seconds) => `-f lavfi -i sine=frequency=440:sample_rate=48000:duration=${seconds}`;
  const h264 = '-c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac';
  const one = await source('one.mp4', 'video/mp4', `${picture('1920x1080', 30, 5)} ${tone(5)} ${h264}`);
  const two = await source('two.webm', 'video/webm', `${picture('640x480', 25, 4)} -c:v libvpx-vp9 -deadline realtime -cpu-used 8`);
  const sound = await source('sound.flac', 'audio/flac', `${tone(6)} -c:a flac`);

  await operate(bin, 'convert', 'ffmpeg.video-convert', {}, { video: two });
  await operate(bin, 'convert-cpu', 'ffmpeg.video-convert', { encoder: 'cpu', quality: 'high' }, { video: one });
  await operate(bin, 'portrait', 'ffmpeg.video-resize', { width: 1080, height: 1920 }, { video: one });
  await operate(bin, 'concat', 'ffmpeg.video-concat', {}, { videos: [one, two] });
  await operate(bin, 'extract-audio', 'ffmpeg.extract-audio', { format: 'mp3' }, { video: one });
  await operate(bin, 'audio-ogg', 'ffmpeg.audio-convert', { format: 'ogg' }, { audio: sound });
  const frames = await operate(bin, 'frames', 'ffmpeg.extract-frames', { everySeconds: 1.5, format: 'jpeg' }, { video: one });
  assert.equal(frames.length, 4);

  const broken = await upload('broken.mp4', 'video/mp4', readFileSync(path.join(out, 'one.mp4')).subarray(0, 4000));
  const refused = await ended((await submit('ffmpeg.video-convert', {}, { video: broken })).id, 600);
  assert.equal(refused.status, 'failed', JSON.stringify(refused));
  console.log(`ok  broken media: ${JSON.stringify(refused.error)}`);

  const long = await source('long.mp4', 'video/mp4', `${picture('640x360', 30, 900)} ${tone(900)} ${h264} -crf 36`);
  const { id } = await submit('ffmpeg.video-convert', { encoder: 'cpu', quality: 'high' }, { video: long });
  await until('encoding', async () => (await send('GET', `/jobs/${id}`)).progress > 2 && running() > 0, 600);
  await send('POST', `/jobs/${id}/cancel`);
  assert.equal((await ended(id, 120)).status, 'cancelled');
  await until('encoder stopped', () => running() === 0, 30);
  console.log('ok  cancelled, and no FFmpeg left running');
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
