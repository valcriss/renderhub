import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  checkDefinition, checkJobRequest, resolveInputs, resolveParameters,
} from '../apps/server/src/operation-contract.ts';

const example = (name) => JSON.parse(readFileSync(new URL(`../examples/${name}.json`, import.meta.url), 'utf8'));
const manifest = () => example('operation-comfyui');
const withSchema = (property) => ({
  ...manifest(), mapping: [],
  parameterSchema: { type: 'object', additionalProperties: false, properties: { value: property } },
});
const paths = (errors) => errors.map((error) => error.path);

test('the example manifest is accepted', () => {
  assert.deepEqual(checkDefinition(manifest()), []);
});

test('unsafe or unbounded parameter schemas are refused', () => {
  const refused = [
    { $ref: 'https://example.invalid/schema.json' },
    { type: 'object', properties: {} },
    { type: 'object', additionalProperties: true },
    { type: 'string' },
    { type: 'string', maxLength: 10, format: 'uri' },
    { type: 'number', minimum: 0 },
    { type: 'integer', minimum: 0, maximum: 10, default: 11 },
    { type: 'array', items: { type: 'boolean' } },
    { type: 'string', maxLength: 10, pattern: '(' },
    { type: ['string', 'null'], maxLength: 10 },
    { type: 'toString' },
  ];
  for (const property of refused) assert.notDeepEqual(checkDefinition(withSchema(property)), [], JSON.stringify(property));
  const reserved = withSchema({ type: 'boolean' });
  reserved.parameterSchema.properties = { constructor: { type: 'boolean' } };
  assert.notDeepEqual(checkDefinition(reserved), []);
});

test('semantic rules of a manifest', () => {
  const broken = (change) => {
    const definition = manifest();
    change(definition);
    return paths(checkDefinition(definition));
  };
  assert.deepEqual(broken((d) => { d.providerId = 'kokoro'; }), ['/id']);
  assert.deepEqual(broken((d) => { d.inputs.push(d.inputs[0]); }), ['/inputs']);
  assert.deepEqual(broken((d) => { d.outputs[0].mimeTypes = ['video/*']; }), ['/outputs']);
  assert.deepEqual(broken((d) => { d.mapping[0].parameter = 'path'; }), ['/mapping']);
  assert.deepEqual(broken((d) => { d.mapping.push(d.mapping[0]); }), ['/mapping']);
  assert.deepEqual(broken((d) => { d.command = 'calc.exe'; }), ['/command']);
});

test('parameters are checked strictly and defaults are applied on a copy', () => {
  const schema = {
    type: 'object', additionalProperties: false, required: ['duration'],
    properties: {
      duration: { type: 'number', minimum: 3, maximum: 5 },
      seed: { type: 'integer', minimum: 0, maximum: 10, default: 7 },
    },
  };
  const given = { duration: 4 };
  assert.deepEqual(resolveParameters(schema, given), { values: { duration: 4, seed: 7 }, errors: [] });
  assert.deepEqual(given, { duration: 4 });
  assert.deepEqual(paths(resolveParameters(schema, { duration: '4' }).errors), ['/parameters/duration']);
  assert.deepEqual(paths(resolveParameters(schema, { duration: 6 }).errors), ['/parameters/duration']);
  assert.deepEqual(paths(resolveParameters(schema, {}).errors), ['/parameters']);
  assert.deepEqual(paths(resolveParameters(schema, { duration: 4, workflow: {} }).errors), ['/parameters/workflow']);
});

test('a job request cannot carry a workflow', () => {
  assert.deepEqual(checkJobRequest(example('job-comfyui')), []);
  assert.deepEqual(paths(checkJobRequest({ ...example('job-comfyui'), workflow: {} })), ['/workflow']);
});

test('inputs follow their declaration', () => {
  const declared = [
    { name: 'source', mimeTypes: ['image/png'], required: true },
    { name: 'frames', mimeTypes: ['image/png'], required: false, multiple: true },
  ];
  const links = resolveInputs(declared, { source: 'a', frames: ['b', 'c'] }).links;
  assert.deepEqual(links.map((link) => [link.name, link.position, link.assetId]),
    [['source', 0, 'a'], ['frames', 0, 'b'], ['frames', 1, 'c']]);
  assert.deepEqual(paths(resolveInputs(declared, {}).errors), ['/inputs/source']);
  assert.deepEqual(paths(resolveInputs(declared, { source: ['a'] }).errors), ['/inputs/source']);
  assert.deepEqual(paths(resolveInputs(declared, { source: 'a', mask: 'b' }).errors), ['/inputs/mask']);
});
