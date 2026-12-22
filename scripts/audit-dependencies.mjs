import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
const packages = Object.entries(lock.packages).filter(([path, metadata]) => path.startsWith('node_modules/') && !metadata.link);
// A bundled package travels inside the tarball of its parent, whose checksum covers it.
const bundled = (path, metadata) => {
  const at = path.lastIndexOf('/node_modules/');
  const parent = lock.packages[path.slice(0, at)];
  return metadata.inBundle === true && parent?.bundleDependencies?.includes(path.slice(at + 14)) && /^sha512-/.test(parent.integrity ?? '');
};
// First-party packages of the design system, vendored as archives: see vendor/README.md.
// They declare no licence yet, and their checksum is in the lock file.
const vendored = (path, metadata) => path.startsWith('node_modules/@valcriss/backoffice-ds-')
  && /^file:vendor\/valcriss-backoffice-ds-[a-z]+-[\d.]+\.tgz$/.test(metadata.resolved ?? '') && /^sha512-/.test(metadata.integrity ?? '');
const missing = [];
const licenses = new Map();
for (const [path, metadata] of packages) {
  if (!metadata.version) missing.push(`${path}: version`);
  if (vendored(path, metadata)) continue;
  if (!bundled(path, metadata)) {
    if (!metadata.resolved?.startsWith('https://registry.npmjs.org/')) missing.push(`${path}: registry URL`);
    if (!/^sha(256|384|512)-/.test(metadata.integrity ?? '')) missing.push(`${path}: integrity`);
  }
  if (!metadata.license) missing.push(`${path}: declared license`);
  licenses.set(metadata.license, (licenses.get(metadata.license) ?? 0) + 1);
}
assert.deepEqual(missing, [], `Incomplete package-lock metadata:\n${missing.join('\n')}`);
console.log(JSON.stringify({ thirdPartyPackages: packages.length, declaredLicenses: Object.fromEntries([...licenses].sort()) }));

// Licences are not in Cargo.lock: see docs/44-rh-17-validation.md.
const cargo = readFileSync(new URL('../Cargo.lock', import.meta.url), 'utf8').split(/\r?\n\r?\n/);
const crates = cargo.filter((block) => block.includes('source = '));
const unverifiable = crates.filter((block) =>
  !block.includes('source = "registry+https://github.com/rust-lang/crates.io-index"') || !/checksum = "[a-f0-9]{64}"/.test(block));
assert.deepEqual(unverifiable, [], 'Crates without the crates.io registry or a checksum');
console.log(JSON.stringify({ lockedCrates: crates.length }));
