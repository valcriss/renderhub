import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

// A recognisable prefix lets secret scanners find leaked keys.
const format = /^rhk_([a-f0-9]{16})_([A-Za-z0-9_-]{43})$/;
// The secret carries 256 bits of entropy: a fast hash is enough, unlike a password.
const hashSecret = (secret: string) => createHash('sha256').update(secret).digest('hex');

export function createApiKey() {
  const prefix = randomBytes(8).toString('hex');
  const secret = randomBytes(32).toString('base64url');
  return { key: `rhk_${prefix}_${secret}`, prefix, secretHash: hashSecret(secret) };
}

export function parseApiKey(key: string): { prefix: string; matches: (secretHash: string) => boolean } | null {
  const match = format.exec(key);
  if (!match) return null;
  const actual = Buffer.from(hashSecret(match[2]!));
  return {
    prefix: match[1]!,
    matches: (secretHash) => actual.length === Buffer.byteLength(secretHash) && timingSafeEqual(actual, Buffer.from(secretHash)),
  };
}
