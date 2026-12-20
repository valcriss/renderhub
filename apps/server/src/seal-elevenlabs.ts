import { readFileSync } from 'node:fs';
import { encryptSecret, readSecretKey } from './secrets.js';

const key = readSecretKey(process.env.SECRETS_ENCRYPTION_KEY);
const { ELEVENLABS_APPLICATION_ID: app, ELEVENLABS_VOICE_ID: voice } = process.env;
if (!key || !app || !voice || process.stdin.isTTY) throw new Error('Configure application, voice and master key, then pipe the API key on stdin');
const secret = readFileSync(0, 'utf8').trim();
if (!/^[!-~]{1,512}$/.test(secret)) throw new Error('Invalid API key');
process.stdout.write(encryptSecret(key, secret, `elevenlabs:${app}:${voice}`) + '\n');
