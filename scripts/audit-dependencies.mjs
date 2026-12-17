import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
const packages = Object.entries(lock.packages).filter(([path, metadata]) => path.startsWith('node_modules/') && !metadata.link);
const missing = [];
const licenses = new Map();
for (const [path, metadata] of packages) {
  if (!metadata.version) missing.push(`${path}: version`);
  if (!metadata.resolved?.startsWith('https://registry.npmjs.org/')) missing.push(`${path}: registry URL`);
  if (!/^sha(256|384|512)-/.test(metadata.integrity ?? '')) missing.push(`${path}: integrity`);
  if (!metadata.license) missing.push(`${path}: declared license`);
  licenses.set(metadata.license, (licenses.get(metadata.license) ?? 0) + 1);
}
assert.deepEqual(missing, [], `Incomplete package-lock metadata:\n${missing.join('\n')}`);
console.log(JSON.stringify({ thirdPartyPackages: packages.length, declaredLicenses: Object.fromEntries([...licenses].sort()) }));
