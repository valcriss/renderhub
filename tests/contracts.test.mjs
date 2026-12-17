import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('../', import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));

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
