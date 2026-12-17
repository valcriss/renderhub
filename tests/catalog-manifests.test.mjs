import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { checkManifest } from '../apps/server/src/catalog-contract.ts';
import { checkDefinition } from '../apps/server/src/operation-contract.ts';

const folder = (path) => readdirSync(new URL(path, import.meta.url))
  .map((name) => [name, JSON.parse(readFileSync(new URL(`${path}${name}`, import.meta.url), 'utf8'))]);
const models = folder('../catalog/comfyui/models/');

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
  assert.deepEqual(refused((o) => { o.mapping.shift(); o.outputs[0].mimeTypes = ['video/mp4']; }), ['/outputs']);
});
