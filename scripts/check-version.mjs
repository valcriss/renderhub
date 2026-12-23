// The server, the console, MCP and the agent carry one version (AC-26).
// With an argument, such as a release tag, that version must be it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const found = (path, pattern) => {
  const version = pattern.exec(read(path))?.[1];
  assert.ok(version, `No version in ${path}`);
  return [path, version];
};

const versions = [
  ...['package.json', 'apps/server/package.json', 'apps/web/package.json', 'apps/mcp/package.json', 'packages/contracts/package.json']
    .map((path) => [path, JSON.parse(read(path)).version]),
  found('Cargo.toml', /\[workspace\.package\][^[]*?^version\s*=\s*"([^"]+)"/ms),
  ...['apps/server', 'apps/web', 'apps/mcp']
    .map((app) => found(`${app}/src/version.ts`, /PRODUCT_VERSION = '([^']+)'/)),
];

const expected = process.argv[2] ?? versions[0][1];
assert.match(expected, /^\d+\.\d+\.\d+$/, 'A release version is three numbers, without "v"');
const other = versions.filter(([, version]) => version !== expected).map(([path, version]) => `${path}: ${version}`);
assert.deepEqual(other, [], `Expected ${expected} everywhere:\n${other.join('\n')}`);
console.log(JSON.stringify({ version: expected, sources: versions.length }));
