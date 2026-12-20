// Manual recipe on a Windows PC with an NVIDIA GPU: the Compose stack, the release
// agent installing Qwen3-TTS or Chatterbox from the shipped manifests, then speech jobs in the
// voice of a recording. It downloads gigabytes and is never run by CI.
// Pass --chatterbox for two identical requests and a byte-for-byte WAV comparison.
//   RENDERHUB_RECIPE_DATA      agent data directory, kept between runs
//   RENDERHUB_RECIPE_VOICE     WAV recording of a person who agreed to it
//   RENDERHUB_RECIPE_TEXT      transcript of that recording
//   RENDERHUB_RECIPE_OUT       folder receiving the generated audio
//   RENDERHUB_RECIPE_PASSWORD  optional: leaves the stack up, with this admin password
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { URLSearchParams } from 'node:url';

const required = (name) => {
  assert.ok(process.env[name], `${name} is required`);
  return process.env[name];
};
const data = required('RENDERHUB_RECIPE_DATA');
const recording = readFileSync(required('RENDERHUB_RECIPE_VOICE'));
const transcript = required('RENDERHUB_RECIPE_TEXT');
const out = required('RENDERHUB_RECIPE_OUT');
const chatterbox = process.argv.includes('--chatterbox');
const engine = chatterbox ? 'chatterbox' : 'qwen3tts';
const kept = process.env.RENDERHUB_RECIPE_PASSWORD;
const catalog = (folder) => readdirSync(`catalog/${engine}/${folder}`).filter((name) => name.endsWith('.json'))
  .map((name) => JSON.parse(readFileSync(`catalog/${engine}/${folder}/${name}`, 'utf8')));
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

  const sent = await fetch(`${base}/admin/assets?${new URLSearchParams({ applicationId: application.id, name: 'voice.wav', contentType: 'audio/wav' })}`, {
    method: 'POST', headers: { ...admin, 'content-type': 'application/octet-stream' }, body: recording,
  });
  assert.ok(sent.ok, `recording: ${sent.status}`);
  const voice = await asAdmin('POST', '/voice-profiles', {
    applicationId: application.id, name: 'recipe voice', language: 'fr', referenceAssetId: (await sent.json()).id,
    referenceText: transcript, consentBy: 'the operator, in person', consent: true,
  });

  const worker = await asAdmin('POST', '/workers', { label: 'recipe' });
  await asAdmin('PUT', `/workers/${worker.id}/config`, {
    providers: providers.map(({ providerId, version }) => ({ providerId, version })),
    models: models.map(({ id, version }) => ({ modelId: id, version })),
  });
  const { token } = await asAdmin('POST', `/workers/${worker.id}/enrollment`);
  run(agentExe, agentArgs('enroll', 'http://127.0.0.1:13000'), { input: token });
  return { worker, voice };
}

async function speak(voiceProfileId, name, text) {
  const started = Date.now();
  const { id } = await send('POST', '/jobs', { operationId: `${engine}.text-to-speech`, parameters: { text, voiceProfileId, seed: 1234 } },
    { ...client, 'idempotency-key': randomUUID() });
  const job = await until(name, async () => {
    const found = await send('GET', `/jobs/${id}`);
    assert.notEqual(found.status, 'failed', JSON.stringify(found));
    return found.status === 'completed' && found;
  }, 1800);
  const seconds = Math.round((Date.now() - started) / 1000);
  const { url } = await send('GET', `/assets/${job.outputs[0].assetId}/download`);
  const audio = Buffer.from(await (await fetch(url)).arrayBuffer());
  assert.equal(audio.toString('ascii', 0, 4), 'RIFF');
  assert.equal(audio.toString('ascii', 8, 12), 'WAVE');
  assert.equal(audio.readUInt16LE(22), 1);
  assert.equal(audio.readUInt16LE(34), 16);
  assert.ok(audio.subarray(44).some((byte) => byte !== 0));
  writeFileSync(join(out, `${name}.wav`), audio);
  // Mono 16 bits: the duration follows from the size and the rate of the header.
  const duration = (audio.length - 44) / (2 * audio.readUInt32LE(24));
  console.log(`ok  ${name}: job ${seconds} s, audio ${duration.toFixed(1)} s, sha256 ${createHash('sha256').update(audio).digest('hex').slice(0, 12)}`);
}

try {
  mkdirSync(out, { recursive: true });
  const { worker, voice } = await prepare();
  agent = spawn(agentExe, agentArgs('run', '--no-tray'), { stdio: 'ignore' });
  const started = Date.now();
  let shown = '';
  await until('installation', async () => {
    const view = await asAdmin('GET', `/workers/${worker.id}/deployment`);
    const items = [...view.providers, ...view.models];
    const state = items.map((item) => `${item.providerId ?? item.modelId}=${item.state}${item.error ? `:${item.error}` : ''}`).join(' ');
    if (state !== shown) console.log(`    ${shown = state}`);
    assert.ok(!items.some((item) => item.state === 'failed'), state);
    return view.operations.some((operation) => operation.ready);
  }, 3600);
  console.log(`ok  installation (${Math.round((Date.now() - started) / 1000)} s)`);
  const voices = await send('GET', '/voice-profiles');
  assert.deepEqual(voices.items.map((item) => item.id), [voice.id]);

  if (chatterbox) {
    const phrase = 'Vous mettez de côté 75 euros pour les vacances.';
    await speak(voice.id, 'essai-1', phrase);
    await speak(voice.id, 'essai-2', phrase);
    assert.ok(readFileSync(join(out, 'essai-1.wav')).equals(readFileSync(join(out, 'essai-2.wav'))), 'WAV files differ');
  } else {
    const common = 'Vous gagnez 2 850 euros par mois. Vous mettez de côté 150 euros pour vos vacances et 75 euros pour les imprévus. '
      + 'Cela représente près de 8 % de vos revenus. Mais est-ce vraiment suffisant ? Tout dépend de vos objectifs.';
    await speak(voice.id, 'commun', common);
    await speak(voice.id, 'montants', 'Il vous reste 12,50 €, et non -75 €, au 15/03/2026.');
    await speak(voice.id, 'long', [common, common, common].join('\n'));
  }

  if (kept && !chatterbox) {
    const sample = await asAdmin('POST', `/voice-profiles/${voice.id}/sample`);
    await until('sample', async () => (await send('GET', `/jobs/${sample.id}`)).status === 'completed', 1800);
    console.log('ok  sample; the stack is left up for the console: docker compose -p renderhub-recipe down -v');
  }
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
  if (!kept || process.exitCode) run('docker', [...project, 'down', '-v', '--rmi', 'local'], { stdio: 'inherit' });
}
