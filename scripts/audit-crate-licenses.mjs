// Fails if a crate of the Windows agent is not under a permissive licence.
import { execFileSync } from 'node:child_process';

const ALLOWED = new Set(['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', 'Zlib', 'Unicode-3.0', 'Unlicense']);

/** An SPDX expression is acceptable when one side of each OR, and both sides of each AND, are. */
function allowed(expression) {
  const tokens = expression.replaceAll('/', ' OR ').match(/\(|\)|[^\s()]+/g) ?? [];
  const either = () => {
    let result = both();
    while (tokens[0] === 'OR') {
      tokens.shift();
      result = both() || result;
    }
    return result;
  };
  const both = () => {
    let result = one();
    while (tokens[0] === 'AND') {
      tokens.shift();
      result = one() && result;
    }
    return result;
  };
  const one = () => {
    const token = tokens.shift();
    if (token !== '(') return ALLOWED.has(token);
    const result = either();
    tokens.shift();
    return result;
  };
  return either() && tokens.length === 0;
}

const metadata = JSON.parse(execFileSync('cargo',
  ['metadata', '--format-version', '1', '--locked', '--filter-platform', 'x86_64-pc-windows-msvc'],
  { encoding: 'utf8', maxBuffer: 1 << 26 }));
const used = new Set(metadata.resolve.nodes.map((node) => node.id));
const crates = metadata.packages.filter((crate) => crate.source && used.has(crate.id));
const refused = crates.filter((crate) => !allowed(crate.license ?? '')).map((crate) => `${crate.name} ${crate.version}: ${crate.license}`);
if (refused.length > 0) {
  console.error(`Licences to review:\n${refused.join('\n')}`);
  process.exit(1);
}
console.log(JSON.stringify({ crates: crates.length, licences: 'permissive' }));
