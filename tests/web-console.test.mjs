import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webConsole } from '../apps/server/src/web-console.ts';
import { activeJobs, blockMessage, formatBytes, formatPercent, formatUse, updateAlerts } from '../apps/web/src/dashboard-data.ts';
import { canCancel, canRetry, historyPath, matching } from '../apps/web/src/job-data.ts';
import { choices, downloadOf, toConfig, toForm, toResources } from '../apps/web/src/worker-data.ts';
import { checkResources, resourcesSchema } from '../apps/server/src/resources.ts';
import { buildParameters, fieldsOf, initialValues } from '../apps/web/src/form-schema.ts';
import { cloudDefinition } from '../apps/server/src/elevenlabs-operation.ts';

test('the playground never preselects acceptance of ElevenLabs charges', () => {
  const fields = fieldsOf(cloudDefinition.parameterSchema);
  const values = { ...initialValues(fields), text: 'Un exemple.' };
  assert.equal(buildParameters(fields, values).parameters.acceptCost, undefined);
  assert.equal(buildParameters(fields, { ...values, acceptCost: 'true' }).parameters.acceptCost, true);
});
import { assetsPath, mediaOf, NO_FILTER } from '../apps/web/src/asset-data.ts';
import { screenOf, targetOf } from '../apps/web/src/screens.ts';
import { operationLabel, shownVersion } from '../apps/web/src/playground-data.ts';
import { inputHelp, parameterHelp } from '../apps/web/src/field-help.ts';

const server = createRequire(new URL('../apps/server/package.json', import.meta.url));
const Fastify = server('fastify');
const Ajv = server('ajv/dist/2020.js');

test('the built console is served with a strict policy, and nothing outside of it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'renderhub-web-'));
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>fictional</title>');
  writeFileSync(join(root, 'assets', 'app-abc.js'), 'export {};');
  const app = Fastify();
  app.get('/health', async () => ({ status: 'alive' }));
  try {
    assert.equal(await webConsole(app, join(root, 'absent')), false);
    assert.equal(await webConsole(app, root, ['http://files.example']), true);
    const page = await app.inject('/');
    assert.equal(page.statusCode, 200);
    assert.match(page.headers['content-security-policy'], /default-src 'self'.*frame-ancestors 'none'/);
    assert.equal(page.headers['cache-control'], 'no-store');
    // Files of the storage may be shown, never script or be called.
    assert.match(page.headers['content-security-policy'], /img-src 'self' data: http:\/\/files\.example; media-src 'self' http:\/\/files\.example;/);
    assert.doesNotMatch(page.headers['content-security-policy'], /default-src[^;]*files\.example|script-src|connect-src/);
    assert.match((await app.inject('/assets/app-abc.js')).headers['cache-control'], /immutable/);
    assert.equal((await app.inject('/health')).json().status, 'alive');
    for (const url of ['/api/v1/unknown', '/absent.js', '/..%2f..%2fpackage.json']) {
      assert.ok([403, 404].includes((await app.inject(url)).statusCode), url);
    }
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('measures are worded, and a missing one is never a zero', () => {
  assert.equal(formatBytes(0), '0 o');
  assert.equal(formatBytes(1536), '1,5 Kio');
  assert.equal(formatBytes(8 * 1024 ** 3), '8 Gio');
  assert.equal(formatBytes(null), '—');
  assert.equal(formatUse(1024, undefined), '1 Kio / —');
  assert.equal(formatPercent(42.6), '43 %');
  assert.equal(formatPercent(undefined), '—');
  assert.equal(activeJobs({ queued: 3, assigned: 1, running: 1, completed: 9 }), 2);
  assert.match(blockMessage('no_worker'), /Aucun worker/);
  assert.equal(blockMessage('a_new_reason'), 'a_new_reason');
});

test('an unknown address shows the dashboard', () => {
  assert.equal(screenOf('').label, 'Tableau de bord');
  assert.equal(screenOf('#/queue').label, 'File d’attente');
  assert.equal(screenOf('#/nowhere').label, 'Tableau de bord');
});

test('the address names a screen and a job, and filters make the request', () => {
  assert.deepEqual([screenOf('#/history/abc').label, targetOf('#/history/abc'), targetOf('#/history')], ['Historique', 'abc', '']);
  assert.equal(historyPath({ status: '', applicationId: '' }), '/jobs');
  assert.equal(historyPath({ status: 'failed', operationId: 'a b&c', cursor: 'x' }), '/jobs?status=failed&operationId=a+b%26c&cursor=x');
});

test('only what the state allows is offered', () => {
  assert.equal(canCancel({ status: 'running', cancelRequested: false }), true);
  assert.equal(canCancel({ status: 'running', cancelRequested: true }), false);
  assert.equal(canCancel({ status: 'completed', cancelRequested: false }), false);
  assert.deepEqual(['queued', 'retrying', 'failed', 'cancelled'].map((status) => canRetry({ status })), [false, false, true, true]);
  const jobs = [{ application: 'Alpha', operationId: 'mock.render' }, { application: 'Beta', operationId: 'voice' }];
  assert.deepEqual(matching(jobs, ' RENDER ').map((job) => job.application), ['Alpha']);
  assert.equal(matching(jobs, '').length, 2);
});

test('a worker configuration offers approved versions and keeps what it already has', () => {
  const catalog = [
    { id: 'comfyui', version: '1.0.0', status: 'approved' }, { id: 'comfyui', version: '0.9.0', status: 'deprecated' },
    { id: 'whisper', version: '1.0.0', status: 'draft' },
  ];
  assert.deepEqual(choices(catalog, []).map((item) => item.key), ['comfyui@1.0.0']);
  assert.deepEqual(choices(catalog, ['comfyui@0.9.0', 'gone@2']).map((item) => [item.key, item.status]),
    [['comfyui@1.0.0', 'approved'], ['comfyui@0.9.0', 'deprecated'], ['gone@2', 'missing']]);
  assert.deepEqual(toConfig(['comfyui@1.0.0'], ['a@b@2']), {
    providers: [{ providerId: 'comfyui', version: '1.0.0' }], models: [{ modelId: 'a@b', version: '2' }],
  });
});

test('the resource form produces a policy the server accepts', () => {
  const policy = {
    paused: true, endPolicy: 'cancel', timezone: 'Europe/Paris', windows: [{ days: [1, 5], start: '20:00', end: '07:00' }],
    limits: { minFreeDiskBytes: 10 * 1024 ** 3, maxRamPercent: 90, maxGpuTemperatureC: 80 },
    renderConcurrency: 4, assetCacheMiB: 0,
  };
  assert.deepEqual(toResources(toForm(policy, 'UTC')), policy);
  const empty = toResources(toForm(null, 'UTC'));
  assert.deepEqual(empty, { paused: false, endPolicy: 'finish', timezone: 'UTC', windows: [], limits: {} });
  assert.deepEqual(checkResources(empty), []);
  const valid = new Ajv().compile(resourcesSchema);
  for (const sent of [policy, empty]) assert.ok(valid(sent), JSON.stringify(valid.errors));
});

test('a form is built from the schema and sends typed values', () => {
  const fields = fieldsOf({
    type: 'object', required: ['prompt'],
    properties: {
      prompt: { type: 'string', maxLength: 2000 }, size: { type: 'integer', enum: [512, 768], default: 768 },
      steps: { type: 'integer', minimum: 1, maximum: 50, default: 20 }, hd: { type: 'boolean' }, seed: { type: 'number' },
      extra: { type: 'object' }, mode: { type: 'string', const: 'fast' }, name: { type: 'string' },
    },
  });
  assert.deepEqual(fields.map((item) => item.kind), ['longtext', 'choice', 'number', 'boolean', 'number', 'json', 'fixed', 'text']);
  assert.equal(fields[0].required, true);
  const values = initialValues(fields);
  assert.deepEqual([values.size, values.steps, values.hd], ['1', '20', '']);
  assert.deepEqual(buildParameters(fields, values).parameters, { size: 768, steps: 20, mode: 'fast' });
  const typed = buildParameters(fields, { ...values, prompt: 'x', hd: 'false', size: '0', extra: '{"a":1}', name: ' ' });
  assert.deepEqual(typed.parameters, { prompt: 'x', size: 512, steps: 20, hd: false, extra: { a: 1 }, mode: 'fast', name: ' ' });
  assert.deepEqual(Object.keys(buildParameters(fields, { ...values, extra: '{', seed: 'abc' }).errors), ['seed', 'extra']);
});

test('the asset screen asks only for the filters in use', () => {
  assert.equal(assetsPath(NO_FILTER), '/assets?state=ready');
  assert.equal(
    assetsPath({ ...NO_FILTER, kind: 'image', q: ' a&b ' }, 'cursor-1'), '/assets?kind=image&q=a%26b&state=ready&cursor=cursor-1',
  );
  assert.deepEqual([mediaOf('video/mp4'), mediaOf('text/plain')], ['video', null]);
});

test('a worker that an update left behind is named in an alert', () => {
  const at = '2026-12-19T00:00:00.000Z';
  const alerts = updateAlerts([
    { label: 'PC A', version: '0.0.9', updateAlert: { status: 'rolled_back', errorCode: 'UPDATE_ROLLED_BACK', at } },
    { label: 'PC B', version: '0.1.0', updateAlert: null },
  ]);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /^PC A .*annulée \(UPDATE_ROLLED_BACK\).*0\.0\.9/);
});

test('the playground shows a draft only when it is chosen or nothing else exists', () => {
  const versions = [{ version: '2.0.0', draft: true }, { version: '1.0.0', draft: false }];
  assert.equal(shownVersion({ defaultVersion: null, versions }, '').version, '1.0.0');
  assert.equal(shownVersion({ defaultVersion: '1.0.0', versions }, '2.0.0').version, '2.0.0');
  assert.equal(shownVersion({ defaultVersion: null, versions: [versions[0]] }, '').version, '2.0.0');
});

test('the playground names things in plain words, the technical name in brackets', () => {
  assert.equal(operationLabel('Image vers vidéo (LTX)', 'comfyui.ltx-image-to-video'), 'Image vers vidéo — LTX (comfyui.ltx-image-to-video)');
  assert.equal(operationLabel(undefined, 'mock.echo'), 'mock.echo');
  const seed = parameterHelp('comfyui.text-to-image', 'seed', { type: 'integer', minimum: 0, maximum: 9 });
  assert.equal(seed.label, 'Graine (seed)');
  assert.match(seed.description, /De 0 à 9\. Exemple : 7\.$/);
  // What the manifest says comes first; an unknown parameter keeps its name and shows its default.
  assert.equal(parameterHelp('mock.echo', 'text', { type: 'string', title: 'Titre', description: 'Aide' }).label, 'Titre (text)');
  assert.deepEqual(parameterHelp('mock.echo', 'other', { type: 'string', default: 'a' }), { label: 'other', description: 'Exemple : a.' });
  assert.equal(inputHelp('maskImage').label, 'Masque (maskImage)');
  assert.deepEqual(inputHelp('source'), { label: 'source', description: '' });
});

test('every parameter and file of the catalogue has a plain name', () => {
  const root = new URL('../catalog/', import.meta.url);
  for (const provider of readdirSync(root)) {
    const folder = new URL(`${provider}/operations/`, root);
    if (!existsSync(folder)) continue;
    for (const file of readdirSync(folder)) {
      const operation = JSON.parse(readFileSync(new URL(file, folder), 'utf8'));
      for (const [name, schema] of Object.entries(operation.parameterSchema.properties ?? {})) {
        assert.notEqual(parameterHelp(operation.id, name, schema).label, name, `${operation.id} ${name}`);
      }
      for (const input of operation.inputs) assert.notEqual(inputHelp(input.name).label, input.name, `${operation.id} ${input.name}`);
    }
  }
});

test('a download is measured only while the agent gives its size', () => {
  assert.deepEqual(downloadOf({ state: 'installing', doneBytes: 1, totalBytes: 3 }), { percent: 33, doneBytes: 1, totalBytes: 3 });
  assert.equal(downloadOf({ state: 'installing' }), null);
  assert.equal(downloadOf({ state: 'installed', doneBytes: 3, totalBytes: 3 }), null);
});
