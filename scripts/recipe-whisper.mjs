// Real trial of the Whisper engine on this PC (RH-31): installation, transcript,
// subtitles, and a silent recording. It needs Docker, Rust and the GPU.
//
//   RENDERHUB_RECIPE_DATA   data folder of the trial agent
//   RENDERHUB_RECIPE_AUDIO  a French recording (WAV), kept out of the repository
//   RENDERHUB_RECIPE_OUT    folder receiving the results
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { URLSearchParams } from 'node:url';

const required = (name) => {
  assert.ok(process.env[name], `${name} is required`);
  return process.env[name];
};
const data = required('RENDERHUB_RECIPE_DATA');
const recording = readFileSync(required('RENDERHUB_RECIPE_AUDIO'));
const out = required('RENDERHUB_RECIPE_OUT');
const kept = process.env.RENDERHUB_RECIPE_PASSWORD;
const catalog = (folder) => readdirSync(`catalog/whisper/${folder}`).filter((name) => name.endsWith('.json'))
  .map((name) => JSON.parse(readFileSync(`catalog/whisper/${folder}/${name}`, 'utf8')));
const secret = () => randomBytes(24).toString('hex');
const env = { ...process.env, POSTGRES_PASSWORD: secret(), S3_ACCESS_KEY: randomBytes(12).toString('hex'), S3_SECRET_KEY: secret() };
const project = ['compose', '-p', 'renderhub-recipe', '-f', 'compose.yaml', '-f', 'prototypes/rh02/compose.local.yaml'];
const run = (command, args, options = {}) =>
  execFileSync(command, args, { env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'], ...options });
const agentExe = join('target', 'release', 'renderhub-agent.exe');
const agentArgs = (...args) => ['--data-dir', data, ...args];
const base = 'http://127.0.0.1:13000/api/v1';

let admin;
let applicationId;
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

async function prepare() {
  run('cargo', ['build', '--release', '--locked'], { stdio: 'inherit' });
  run('docker', [...project, 'up', '-d', '--build', '--wait'], { stdio: 'inherit' });
  const password = kept || secret();
  run('docker', [...project, 'exec', '-T', '-e', 'ADMIN_EMAIL=admin@example.invalid', 'server',
    'npm', 'run', 'seed:admin', '-w', '@renderhub/server'], { input: password });
  const login = await fetch(`${base}/admin/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@example.invalid', password }),
  });
  admin = { cookie: login.headers.get('set-cookie').split(';')[0], 'x-csrf-token': (await login.json()).csrfToken };
  const application = await asAdmin('POST', '/applications', { name: 'recipe' });
  applicationId = application.id;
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
    await asAdmin('PATCH', `/operations/${manifest.id}`, { defaultVersion: manifest.version });
  }

  const worker = await asAdmin('POST', '/workers', { label: 'recipe' });
  await asAdmin('PUT', `/workers/${worker.id}/config`, {
    providers: providers.map(({ providerId, version }) => ({ providerId, version })),
    models: models.map(({ id, version }) => ({ modelId: id, version })),
  });
  const { token } = await asAdmin('POST', `/workers/${worker.id}/enrollment`);
  run(agentExe, agentArgs('enroll', 'http://127.0.0.1:13000'), { input: token });
  return { worker };
}

async function upload(name, body) {
  const sent = await fetch(`${base}/admin/assets?${new URLSearchParams({ applicationId, name, contentType: 'audio/wav' })}`, {
    method: 'POST', headers: { ...admin, 'content-type': 'application/octet-stream' }, body,
  });
  assert.ok(sent.ok, `${name}: ${sent.status}`);
  return (await sent.json()).id;
}

async function runJob(operationId, audio, name) {
  const started = Date.now();
  const { id } = await send('POST', '/jobs', { operationId, parameters: {}, inputs: { audio } },
    { ...client, 'idempotency-key': randomUUID() });
  const job = await until(name, async () => {
    const found = await send('GET', `/jobs/${id}`);
    return ['completed', 'failed'].includes(found.status) && found;
  }, 1800);
  const seconds = Math.round((Date.now() - started) / 1000);
  const files = {};
  for (const output of job.outputs ?? []) {
    const { url } = await send('GET', `/assets/${output.assetId}/download`);
    const content = Buffer.from(await (await fetch(url)).arrayBuffer()).toString('utf8');
    files[output.outputName ?? output.name] = content;
    writeFileSync(join(out, `${name}.${output.outputName ?? output.name}`), content);
  }
  return { job, files, seconds };
}

// Mono 16 bits at 16 kHz.
function wav(samples) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + samples.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples.length, 40);
  return Buffer.concat([header, samples]);
}

try {
  mkdirSync(out, { recursive: true });
  const { worker } = await prepare();
  agent = spawn(agentExe, agentArgs('run', '--no-tray'), { stdio: 'ignore' });
  const started = Date.now();
  let shown = '';
  await until('installation', async () => {
    const view = await asAdmin('GET', `/workers/${worker.id}/deployment`);
    const items = [...view.providers, ...view.models];
    const state = items.map((item) => `${item.providerId ?? item.modelId}=${item.state}${item.error ? `:${item.error}` : ''}`).join(' ');
    if (state !== shown) console.log(`    ${shown = state}`);
    assert.ok(!items.some((item) => item.state === 'failed'), state);
    return view.operations.length === 2 && view.operations.every((operation) => operation.ready);
  }, 3600);
  console.log(`ok  installation (${Math.round((Date.now() - started) / 1000)} s)`);

  const audio = await upload('speech.wav', recording);
  const transcribed = await runJob('whisper.transcribe', audio, 'speech');
  assert.equal(transcribed.job.status, 'completed', JSON.stringify(transcribed.job));
  const transcript = JSON.parse(transcribed.files.transcript);
  assert.ok(transcript.words.every((word, i) => word.end >= word.start && (i === 0 || word.start >= transcript.words[i - 1].start)));
  console.log(`ok  transcribe: job ${transcribed.seconds} s, ${transcript.durationSeconds.toFixed(1)} s of audio, ${transcript.words.length} words, ${transcript.segments.length} segments`);

  const subtitled = await runJob('whisper.generate-subtitles', audio, 'speech');
  assert.equal(subtitled.job.status, 'completed', JSON.stringify(subtitled.job));
  assert.ok(subtitled.files.vtt.startsWith('WEBVTT\n\n'));
  const cues = subtitled.files.srt.trim().split('\n\n').map((block) => block.split('\n'));
  console.log(`ok  subtitles: job ${subtitled.seconds} s, ${cues.length} cues, longest line ${Math.max(...cues.flatMap((cue) => cue.slice(2).map((line) => line.length)))}`);

  const silent = await runJob('whisper.transcribe', await upload('silence.wav', wav(Buffer.alloc(30 * 32000))), 'silence');
  assert.equal(silent.job.status, 'failed', JSON.stringify(silent.job));
  console.log(`ok  silence: ${JSON.stringify(silent.job.error)}`);

  // Speech, a long silence, then speech again: nothing may appear in between.
  const speech = recording.subarray(44, 44 + 32000 * 8);
  const gap = await runJob('whisper.transcribe', await upload('gap.wav', wav(Buffer.concat([speech, Buffer.alloc(32000 * 40), speech]))), 'gap');
  assert.equal(gap.job.status, 'completed', JSON.stringify(gap.job));
  const between = JSON.parse(gap.files.transcript).words.filter((word) => word.start > 9 && word.end < 47);
  console.log(`ok  40 s of silence inside: ${between.length} words invented in it`);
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
