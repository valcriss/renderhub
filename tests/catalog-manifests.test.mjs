import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { checkManifest } from '../apps/server/src/catalog-contract.ts';
import { checkDefinition } from '../apps/server/src/operation-contract.ts';

const folder = (path) => readdirSync(new URL(path, import.meta.url))
  .map((name) => [name, JSON.parse(readFileSync(new URL(`${path}${name}`, import.meta.url), 'utf8'))]);
const models = folder('../catalog/comfyui/models/');

test('the ComfyUI installation manifest is accepted and pins its requirements', () => {
  const [[, provider]] = folder('../catalog/comfyui/providers/');
  assert.deepEqual(checkManifest('provider', provider), []);
  const file = readFileSync(new URL('../catalog/comfyui/requirements-0.49.0.txt', import.meta.url));
  const pinned = provider.files.find((entry) => entry.relativePath === 'requirements.txt');
  assert.equal(createHash('sha256').update(file).digest('hex'), pinned.sha256);
  // Every wheel of the manifest is one the requirements accept.
  for (const { relativePath, sha256 } of provider.files.filter((entry) => entry.relativePath.startsWith('wheels/'))) {
    assert.ok(file.includes(`--hash=sha256:${sha256}`), relativePath);
  }
});

test('the shipped operations and models are accepted as drafts', () => {
  for (const [name, model] of models) assert.deepEqual(checkManifest('model', model), [], name);
  const known = models.map(([, model]) => `${model.id}@${model.version}`);
  for (const [name, operation] of folder('../catalog/comfyui/operations/')) {
    assert.deepEqual(checkDefinition(operation), [], name);
    for (const { modelId, version } of operation.dependencies) assert.ok(known.includes(`${modelId}@${version}`), name);
  }
});

test('a mapping cannot rewire a workflow or name what is not there', () => {
  const [, operation] = folder('../catalog/comfyui/operations/').find(([name]) => name === 'text-to-image.json');
  const refused = (change) => {
    const copy = JSON.parse(JSON.stringify(operation));
    change(copy);
    return checkDefinition(copy).map((error) => error.path);
  };
  assert.deepEqual(refused((o) => { o.mapping[0].input = 'clip'; }), ['/mapping/0']);
  assert.deepEqual(refused((o) => { o.mapping[0].nodeId = '99'; }), ['/mapping/0']);
  assert.deepEqual(refused((o) => { o.mapping[0].input = '__proto__'; }), ['/mapping/0']);
  assert.deepEqual(refused((o) => { o.mapping.shift(); o.outputs[0].mimeTypes = ['image/jpeg']; }), ['/outputs']);
});

for (const engine of ['qwen3tts', 'chatterbox']) test(`the ${engine} manifests are accepted and pin every wheel`, () => {
  const [[, provider]] = folder(`../catalog/${engine}/providers/`);
  assert.deepEqual(checkManifest('provider', provider), []);
  const file = readFileSync(new URL(`../catalog/${engine}/requirements-${provider.version}.txt`, import.meta.url), 'utf8');
  const pinned = provider.files.find((entry) => entry.relativePath === 'requirements.txt');
  assert.equal(createHash('sha256').update(file).digest('hex'), pinned.sha256);
  const wheels = provider.files.filter((entry) => entry.relativePath.startsWith('wheels/'));
  assert.equal(wheels.length, file.trim().split('\n').length);
  for (const { relativePath, sha256 } of wheels) assert.ok(file.includes(`--hash=sha256:${sha256}`), relativePath);
  const [[, model]] = folder(`../catalog/${engine}/models/`);
  assert.deepEqual(checkManifest('model', model), []);
  const [[, operation]] = folder(`../catalog/${engine}/operations/`);
  assert.deepEqual(checkDefinition(operation), []);
  assert.deepEqual(operation.dependencies, [{ modelId: model.id, version: model.version }]);
});

test('the Remotion manifests are accepted and place every package as the lock does', () => {
  const [[, provider]] = folder('../catalog/remotion/providers/');
  assert.deepEqual(checkManifest('provider', provider), []);
  const lock = JSON.parse(readFileSync(new URL('../catalog/remotion/package-lock.json', import.meta.url), 'utf8'));
  const files = new Map(provider.files.map((file) => [file.relativePath, file.url]));
  for (const { archive, path } of provider.node.modules) assert.equal(files.get(archive), lock.packages[path].resolved, path);
  const [[, operation]] = folder('../catalog/remotion/operations/');
  assert.deepEqual(checkDefinition(operation), []);
  assert.deepEqual(checkDefinition({ ...operation, outputs: [{ name: 'video', mimeTypes: ['video/webm'], required: true }] })
    .map((error) => error.path), ['/outputs']);
  const extra = { ...operation.parameterSchema, properties: { crf: { type: 'integer', minimum: 0, maximum: 51 } } };
  assert.deepEqual(checkDefinition({ ...operation, parameterSchema: extra }).map((error) => error.path), ['/parameterSchema']);

  const refused = (change) => {
    const copy = JSON.parse(JSON.stringify(provider));
    change(copy.node);
    return checkManifest('provider', copy).map((error) => error.path);
  };
  assert.deepEqual(refused((node) => { node.modules[0].path = 'node_modules/../render'; }), ['/node/modules/0/path']);
  assert.deepEqual(refused((node) => { node.modules[0].archive = 'other.tar.gz'; }), ['/node/modules/0/archive']);
  assert.deepEqual(refused((node) => { node.interpreter = '../node.exe'; }), ['/node/interpreter']);
});

test('the FFmpeg manifests are accepted, and nothing outside the closed list is', () => {
  const [[, provider]] = folder('../catalog/ffmpeg/providers/');
  assert.deepEqual(checkManifest('provider', provider), []);
  const operations = new Map(folder('../catalog/ffmpeg/operations/'));
  assert.equal(operations.size, 6);
  for (const [name, operation] of operations) assert.deepEqual(checkDefinition(operation), [], name);

  const refused = (name, change) => {
    const copy = JSON.parse(JSON.stringify(operations.get(name)));
    change(copy);
    return checkDefinition(copy).map((error) => error.path);
  };
  assert.deepEqual(refused('video-convert.json', (o) => { o.id = 'ffmpeg.run'; }), ['/id']);
  assert.deepEqual(refused('video-convert.json', (o) => {
    o.parameterSchema.properties.filter = { type: 'string', maxLength: 100 };
  }), ['/parameterSchema']);
  assert.deepEqual(refused('video-convert.json', (o) => { o.inputs[0].mimeTypes = ['text/plain']; }), ['/inputs']);
  assert.deepEqual(refused('video-concat.json', (o) => { delete o.inputs[0].multiple; }), ['/inputs']);
  assert.deepEqual(refused('audio-convert.json', (o) => { o.outputs[0].mimeTypes = ['audio/mpeg']; }), ['/outputs']);
  assert.deepEqual(refused('audio-convert.json', (o) => {
    o.outputs[0].mimeTypes = ['audio/mpeg'];
    o.parameterSchema.properties.format = { type: 'string', enum: ['mp3'], default: 'mp3' };
  }), []);
});

test('the Whisper manifests are valid, locked, and keep to the two known operations', () => {
  const [[, provider]] = folder('../catalog/whisper/providers/');
  assert.deepEqual(checkManifest('provider', provider), []);
  const lock = readFileSync(new URL('../catalog/whisper/requirements-4.57.3.txt', import.meta.url));
  const pinned = provider.files.find((file) => file.relativePath === 'requirements.txt');
  assert.equal(pinned.sizeBytes, lock.length);
  assert.equal(pinned.sha256, createHash('sha256').update(lock).digest('hex'));
  const wheels = provider.files.filter((file) => file.relativePath.startsWith('wheels/'));
  assert.equal(lock.toString().trim().split('\n').length, wheels.length, 'one wheel for each pinned package');
  for (const wheel of wheels) assert.ok(lock.toString().includes(wheel.sha256), wheel.relativePath);

  const [[, model]] = folder('../catalog/whisper/models/');
  assert.deepEqual(checkManifest('model', model), []);
  const operations = new Map(folder('../catalog/whisper/operations/'));
  assert.equal(operations.size, 2);
  for (const [name, operation] of operations) assert.deepEqual(checkDefinition(operation), [], name);
  const subtitles = operations.get('generate-subtitles.json');
  const paths = (change) => checkDefinition({ ...subtitles, ...change }).map((error) => error.path);
  assert.deepEqual(paths({ id: 'whisper.translate' }), ['/id']);
  assert.deepEqual(paths({ outputs: subtitles.outputs.slice(1) }), ['/outputs']);
  assert.deepEqual(paths({ inputs: [{ ...subtitles.inputs[0], mimeTypes: ['video/mp4'] }] }), ['/inputs']);
  assert.deepEqual(paths({ dependencies: [] }), ['/dependencies']);
});
