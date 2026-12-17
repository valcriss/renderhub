import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

// The secret carries 256 bits of entropy: a fast hash is enough, unlike a password.
const hashSecret = (secret: string) => createHash('sha256').update(secret).digest('hex');

// A recognisable prefix lets secret scanners find leaked keys, and keeps audiences apart.
function secretFormat(kind: 'rhk' | 'rhw') {
  const format = new RegExp(`^${kind}_([a-f0-9]{16})_([A-Za-z0-9_-]{43})$`);
  return {
    create() {
      const prefix = randomBytes(8).toString('hex');
      const secret = randomBytes(32).toString('base64url');
      return { value: `${kind}_${prefix}_${secret}`, prefix, secretHash: hashSecret(secret) };
    },
    parse(value: string): { prefix: string; matches: (secretHash: string) => boolean } | null {
      const match = format.exec(value);
      if (!match) return null;
      const actual = Buffer.from(hashSecret(match[2]!));
      return {
        prefix: match[1]!,
        matches: (secretHash) => actual.length === Buffer.byteLength(secretHash) && timingSafeEqual(actual, Buffer.from(secretHash)),
      };
    },
  };
}

const apiKeys = secretFormat('rhk');
const workerCredentials = secretFormat('rhw');

export function createApiKey() {
  const { value: key, ...stored } = apiKeys.create();
  return { key, ...stored };
}
export const parseApiKey = apiKeys.parse;

export function createWorkerCredential() {
  const { value: credential, ...stored } = workerCredentials.create();
  return { credential, ...stored };
}
export const parseWorkerCredential = workerCredentials.parse;
