import { decryptSecret, readSecretKey } from './secrets.js';

export function cloudConfig(env = process.env) {
  if (env.ELEVENLABS_ENABLED !== 'true') return null;
  const key = readSecretKey(env.SECRETS_ENCRYPTION_KEY);
  const applicationId = env.ELEVENLABS_APPLICATION_ID ?? '';
  const voice = env.ELEVENLABS_VOICE_ID ?? '';
  if (!key || !env.ELEVENLABS_ENCRYPTED_KEY || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(applicationId)
      || !/^[a-zA-Z0-9_-]{1,128}$/.test(voice)) return null;
  try {
    const secret = decryptSecret(key, env.ELEVENLABS_ENCRYPTED_KEY, `elevenlabs:${applicationId}:${voice}`);
    return /^[!-~]{1,512}$/.test(secret) ? { applicationId, voice, secret } : null;
  } catch {
    return null;
  }
}
