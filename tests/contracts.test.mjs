import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const root = new URL('../', import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));

test('all product packages and Rust workspace share one version', () => {
  const version = read('package.json').version;
  for (const path of ['apps/server/package.json', 'apps/web/package.json', 'apps/mcp/package.json', 'packages/contracts/package.json']) {
    assert.equal(read(path).version, version, path);
  }
  assert.match(readFileSync(new URL('Cargo.toml', root), 'utf8'), new RegExp(`^version = "${version.replaceAll('.', '\\.') }"$`, 'm'));
  for (const path of ['apps/server/src/version.ts', 'apps/web/src/version.ts', 'apps/mcp/src/version.ts']) {
    assert.match(readFileSync(new URL(path, root), 'utf8'), new RegExp(`'${version.replaceAll('.', '\\.')}'`));
  }
});

test('JSON Schemas compile against Draft 2020-12', () => {
  const ajv = new Ajv2020({ strict: false });
  addFormats(ajv);
  for (const file of readdirSync(new URL('contracts', root)).filter((name) => name.endsWith('.schema.json'))) {
    assert.doesNotThrow(() => ajv.compile(read(join('contracts', file))), file);
  }
});

test('every example validates against its declared contract', () => {
  const ajv = new Ajv2020({ strict: false });
  addFormats(ajv);
  const schemaForExample = {
    'composition.json': 'composition.schema.json',
    'job-comfyui.json': 'job-submit.schema.json',
    'job-completed.json': 'job-status.schema.json',
    'job-queued.json': 'job-status.schema.json',
    'job-remotion.json': 'job-submit.schema.json',
    'job-voice.json': 'job-submit.schema.json',
    'job-whisper.json': 'job-submit.schema.json',
    'operation-comfyui.json': 'operation.schema.json',
    'provider-manifest.json': 'provider-manifest.schema.json',
    'webhook-event.json': 'webhook-event.schema.json',
    'worker-event.json': 'worker-event.schema.json',
  };
  const files = readdirSync(new URL('examples', root)).filter((name) => name.endsWith('.json'));
  assert.deepEqual(files.sort(), Object.keys(schemaForExample).sort(), 'update schema mapping for every example');
  for (const file of files) {
    const validate = ajv.compile(read(join('contracts', schemaForExample[file])));
    assert.ok(validate(read(join('examples', file))), `${file}: ${ajv.errorsText(validate.errors)}`);
  }
});

test('all contract and example JSON parses', () => {
  for (const dir of ['contracts', 'examples']) {
    for (const file of readdirSync(new URL(dir, root)).filter((name) => name.endsWith('.json'))) {
      assert.doesNotThrow(() => read(join(dir, file)), file);
    }
  }
});

test('backlog dependencies are present and acyclic', () => {
  const tickets = read('backlog/tickets.json');
  const byId = new Map(tickets.map((ticket) => [ticket.id, ticket]));
  assert.equal(byId.size, tickets.length);
  const visited = new Set();
  const active = new Set();
  function visit(id) {
    assert.ok(byId.has(id), `missing dependency ${id}`);
    assert.ok(!active.has(id), `dependency cycle at ${id}`);
    if (visited.has(id)) return;
    active.add(id);
    for (const dependency of byId.get(id).dependsOn) visit(dependency);
    active.delete(id);
    visited.add(id);
  }
  for (const id of byId.keys()) visit(id);
});

test('OpenAPI operation identifiers are unique', () => {
  const document = read('contracts/openapi.json');
  const operations = Object.values(document.paths).flatMap((path) => Object.values(path).filter((entry) => entry.operationId));
  const ids = operations.map((operation) => operation.operationId);
  assert.equal(new Set(ids).size, ids.length);
});
