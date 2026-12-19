// Secrets that the server must read back, encrypted with a key kept out of the database.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export type SecretKey = Buffer;

/** 32 bytes in base64. Null when not configured: the features that need it are off. */
export function readSecretKey(value: string | undefined): SecretKey | null {
  if (!value) return null;
  const key = Buffer.from(value, 'base64');
  if (key.length !== 32) throw new Error('SECRETS_ENCRYPTION_KEY must be 32 bytes in base64');
  return key;
}

/** `context` binds the value to its owner: a row copied onto another does not decrypt. */
export function encryptSecret(key: SecretKey, secret: string, context: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return ['v1', ...[iv, cipher.getAuthTag(), data].map((part) => part.toString('base64'))].join(':');
}

export function decryptSecret(key: SecretKey, stored: string, context: string) {
  const [version, iv, tag, data] = stored.split(':');
  if (version !== 'v1' || !iv || !tag || !data) throw new Error('Unknown secret format');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}
