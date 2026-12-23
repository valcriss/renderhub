// RH-50 preparation, run by the administrator on the PC that will run the jobs.
// It signs in with a password typed here, publishes the shipped catalogue after
// the licences are accepted, creates the fictitious application and its key, and
// enrolls the installed agent. No secret is printed or passed as an argument.
// Usage: node scripts/recipe-budget-setup.mjs <server URL>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline/promises';

const [server] = process.argv.slice(2);
assert.ok(server?.startsWith('https://'), 'usage: <https server URL>');
assert.ok(process.stdin.isTTY, 'run this in a terminal');
const base = `${server.replace(/\/$/, '')}/api/v1/admin`;
const agent = path.join(process.env.LOCALAPPDATA, 'Programs', 'RenderHub Agent', 'renderhub-agent.exe');
const keyFile = path.join(process.env.LOCALAPPDATA, 'RenderHub', 'rh50-key.dpapi');
const ENGINES = ['comfyui', 'qwen3tts', 'chatterbox', 'whisper', 'remotion', 'ffmpeg'];

const manifests = (kind) => ENGINES.flatMap((engine) => {
  const folder = path.join('catalog', engine, kind);
  let names = [];
  try {
    names = readdirSync(folder);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return names.map((name) => JSON.parse(readFileSync(path.join(folder, name), 'utf8')));
});

function password() {
  process.stdout.write('Mot de passe administrateur : ');
  process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  return new Promise((resolve) => {
    let typed = '';
    const read = (data) => {
      for (const character of data) {
        if (character === '\u0003') process.exit(1);
        if (character === '\r' || character === '\n') {
          process.stdin.off('data', read);
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdout.write('\n');
          resolve(typed);
          return;
        }
        typed = character === '\b' || character === '\u007f' ? typed.slice(0, -1) : typed + character;
      }
    };
    process.stdin.on('data', read);
    // Closing the previous question paused the input: a listener alone does not resume it.
    process.stdin.resume();
  });
}

// Encrypted for this Windows session. A module path inherited from PowerShell 7
// keeps Windows PowerShell from loading its own modules.
function seal(secret) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'));
  return execFileSync('powershell', ['-NoProfile', '-Command',
    '[Console]::In.ReadToEnd().Trim() | ConvertTo-SecureString -AsPlainText -Force | ConvertFrom-SecureString'],
  { env, input: secret, encoding: 'utf8' }).trim();
}

let session = {};
async function call(method, url, body, accepted = []) {
  const answer = await fetch(base + url, {
    method, headers: { ...session, ...(body && { 'content-type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }),
  });
  const text = await answer.text();
  assert.ok(answer.ok || accepted.includes(answer.status), `${method} ${url}: ${answer.status} ${text}`);
  return { answer, body: text ? JSON.parse(text) : null };
}

const providers = manifests('providers');
// MiniMax H3 is outside the recipe: its licence needs a written authorisation first.
const allowed = (id) => !id.startsWith('minimax') && !id.startsWith('comfyui.minimax');
const models = manifests('models').filter((m) => allowed(m.id));
const operations = manifests('operations').filter((m) => allowed(m.id));

console.log('Licences des moteurs et des modèles à publier :');
for (const manifest of [...providers, ...models]) {
  console.log(`  ${manifest.providerId && !manifest.id ? manifest.providerId : manifest.id} ${manifest.version} — ${manifest.license}`);
}
const questions = createInterface({ input: process.stdin, output: process.stdout });
const accepted = await questions.question('Acceptez-vous ces licences ? Tapez oui : ');
assert.equal(accepted.trim().toLowerCase(), 'oui', 'licences not accepted: nothing was done');
const email = (await questions.question('Adresse e-mail administrateur : ')).trim();
questions.close();

const login = await call('POST', '/auth/login', { email, password: await password() });
session = { cookie: login.answer.headers.get('set-cookie').split(';')[0], 'x-csrf-token': login.body.csrfToken };

// The mock jobs of RH-38 would block the strict FIFO queue.
for (const job of (await call('GET', '/jobs?status=queued&limit=100')).body.items) {
  if (!job.operationId.startsWith('mock.')) continue;
  await call('POST', `/jobs/${job.id}/cancel`);
  console.log(`job de test annulé : ${job.id}`);
}

// 409: imported or published by an earlier run.
for (const manifest of providers) {
  await call('POST', '/providers', manifest, [409]);
  await call('POST', `/providers/${manifest.providerId}/versions/${manifest.version}/publish`, { licenseAccepted: true }, [409]);
}
for (const manifest of models) {
  await call('POST', '/models', manifest, [409]);
  await call('POST', `/models/${manifest.id}/versions/${manifest.version}/publish`, { licenseAccepted: true }, [409]);
}
for (const manifest of operations) {
  await call('POST', '/operations', manifest, [409]);
  await call('POST', `/operations/${manifest.id}/versions/${manifest.version}/publish`, undefined, [409]);
  await call('PATCH', `/operations/${manifest.id}`, { defaultVersion: manifest.version });
}
console.log(`catalogue publié : ${providers.length} moteurs, ${models.length} modèles, ${operations.length} opérations`);

const name = 'Recette budget';
const application = (await call('GET', '/applications')).body.items.find((item) => item.name === name)
  ?? (await call('POST', '/applications', { name })).body;
// Only one key is kept: one from an earlier run may never have been stored.
for (const old of (await call('GET', `/applications/${application.id}/keys`)).body.items) {
  if (old.revokedAt) continue;
  await call('DELETE', `/applications/${application.id}/keys/${old.id}`);
  console.log(`ancienne clé de « ${name} » révoquée`);
}
const { key } = (await call('POST', `/applications/${application.id}/keys`)).body;
writeFileSync(keyFile, seal(key), { mode: 0o600 });
console.log(`application « ${name} » : clé chiffrée pour votre session dans ${keyFile}`);

const label = 'PC recette';
const worker = (await call('GET', '/workers')).body.items.find((item) => item.label === label)
  ?? (await call('POST', '/workers', { label })).body;
await call('PUT', `/workers/${worker.id}/config`, {
  providers: providers.map(({ providerId, version }) => ({ providerId, version })),
  models: models.map(({ id, version }) => ({ modelId: id, version })),
});
const { token } = (await call('POST', `/workers/${worker.id}/enrollment`)).body;
execFileSync(agent, ['enroll', server], { input: token, stdio: ['pipe', 'inherit', 'inherit'] });
await call('POST', '/auth/logout');
console.log('Préparation terminée. Reste le profil vocal, à créer dans la console pour « Recette budget ».');
