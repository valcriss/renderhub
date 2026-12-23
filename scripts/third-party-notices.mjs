// Gathers the licence texts of what RenderHub ships with its own code.
//   node scripts/third-party-notices.mjs <npm|crates> <output file>
// npm: what the server and the console use at run time. crates: what is compiled into the agent.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const LICENCE_FILE = /^(licen[cs]e|copying|notice|unlicense|copyright)([-_.].*)?$/i;

const texts = (folder) => readdirSync(folder)
  .filter((name) => LICENCE_FILE.test(name) && statSync(join(folder, name)).isFile())
  .sort()
  .map((name) => readFileSync(join(folder, name), 'utf8').replaceAll('\r\n', '\n').trim());

function npmPackages() {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  return Object.entries(lock.packages)
    .filter(([path, meta]) => path.includes('node_modules/') && !meta.link && !meta.dev && !meta.devOptional)
    // An optional package of another platform is locked but not installed.
    .filter(([path]) => existsSync(join(root, path, 'package.json')))
    .map(([path, meta]) => ({
      name: path.slice(path.lastIndexOf('node_modules/') + 13), version: meta.version,
      license: meta.license, folder: join(root, path),
    }));
}

function crates() {
  const metadata = JSON.parse(execFileSync('cargo',
    ['metadata', '--format-version', '1', '--locked', '--filter-platform', 'x86_64-pc-windows-msvc'],
    { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 }));
  const used = new Set(metadata.resolve.nodes.map((node) => node.id));
  return metadata.packages.filter((crate) => crate.source && used.has(crate.id))
    .map((crate) => ({ name: crate.name, version: crate.version, license: crate.license, folder: dirname(crate.manifest_path) }));
}

const [kind, output] = process.argv.slice(2);
const list = { npm: npmPackages, crates }[kind];
if (!list || !output) throw new Error('usage: third-party-notices.mjs <npm|crates> <output file>');

const unique = new Map(list().map((item) => [`${item.name} ${item.version}`, item]));
const bare = [];
const entries = [...unique.keys()].sort().map((key) => {
  const item = unique.get(key);
  const found = texts(item.folder);
  if (found.length === 0) bare.push(key);
  return [
    '='.repeat(78), `${key} — ${item.license ?? 'licence not declared'}`, '',
    found.join('\n\n') || 'This package ships no licence text. See the licence named above at https://spdx.org/licenses/.', '',
  ].join('\n');
});

const header = [
  'RenderHub — third-party notices', '',
  'RenderHub is distributed under the Apache License 2.0 (see LICENSE). It includes the',
  `following ${kind === 'npm' ? 'npm packages' : 'Rust crates'}, each under its own licence.`, '',
  ...(kind === 'npm' ? ['The console uses icons of Font Awesome Free, © Fonticons, Inc., under CC BY 4.0', '(https://creativecommons.org/licenses/by/4.0/).', ''] : []),
].join('\n');

mkdirSync(dirname(resolve(output)), { recursive: true });
writeFileSync(output, `${header}\n${entries.join('\n')}`);
console.log(JSON.stringify({ packages: unique.size, withoutText: bare }));
