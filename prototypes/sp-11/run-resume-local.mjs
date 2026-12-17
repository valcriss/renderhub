import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { S3Client, CreateBucketCommand, PutObjectCommand } from '@aws-sdk/client-s3';

const image = 'chrislusf/seaweedfs@sha256:ce9e796f1fe6f06968f4c04bdaf8f678dad9c8acdfef3d244133d71bfa6bf882';
const temporaryDirectory = mkdtempSync(join(tmpdir(), 'renderhub-sp11-'));
const containerName = `renderhub-sp11-${randomBytes(5).toString('hex')}`;
const dataDirectory = join(temporaryDirectory, 'data');
mkdirSync(dataDirectory);
const credentials = {
  accessKey: `rhsp11${randomBytes(6).toString('hex')}`,
  secretKey: randomBytes(32).toString('hex'),
};
const credentialsPath = join(temporaryDirectory, 'credentials.json');
writeFileSync(credentialsPath, JSON.stringify(credentials));
writeFileSync(join(temporaryDirectory, 's3.json'), JSON.stringify({
  identities: [{ name: 'sp11', credentials: [credentials], actions: ['Admin', 'Read', 'Write', 'List', 'Tagging'] }],
}));

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
let started = false;
let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try {
    if (started) docker('stop', containerName);
  } finally {
    assert.ok(temporaryDirectory.startsWith(join(tmpdir(), 'renderhub-sp11-')));
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}
process.on('SIGINT', () => { cleanup(); process.exit(130); });
process.on('SIGTERM', () => { cleanup(); process.exit(143); });
try {
  docker('run', '-d', '--rm', '--name', containerName,
    '-p', '127.0.0.1::8333',
    '--mount', `type=bind,source=${temporaryDirectory},target=/config`,
    '--mount', `type=bind,source=${dataDirectory},target=/data`,
    image, 'server', '-dir=/data', '-s3', '-s3.config=/config/s3.json', '-s3.port=8333',
    '-ip=127.0.0.1', '-ip.bind=0.0.0.0');
  started = true;
  const publishedPort = docker('port', containerName, '8333/tcp');
  assert.match(publishedPort, /^127\.0\.0\.1:\d+$/);
  const endpoint = `http://${publishedPort}`;
  const client = new S3Client({
    endpoint, region: 'us-east-1',
    credentials: { accessKeyId: credentials.accessKey, secretAccessKey: credentials.secretKey },
    forcePathStyle: true, requestChecksumCalculation: 'WHEN_REQUIRED',
  });
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      try {
        await client.send(new CreateBucketCommand({ Bucket: 'renderhub-sp11' }));
      } catch (error) {
        if (error.name !== 'BucketAlreadyOwnedByYou') throw error;
      }
      await client.send(new PutObjectCommand({ Bucket: 'renderhub-sp11', Key: 'readiness.bin', Body: Buffer.from('ready') }));
      ready = true;
      break;
    } catch {
      await delay(1000);
    }
  }
  assert.ok(ready, 'S3 endpoint did not become ready within 60 seconds');
  const statePath = join(temporaryDirectory, 'upload-state.json');
  const environment = { ...process.env, SP11_CREDENTIALS_FILE: credentialsPath, SP11_ENDPOINT: endpoint };
  for (const mode of ['start', 'resume']) {
    const output = execFileSync(process.execPath, [fileURLToPath(new URL('multipart-resume.mjs', import.meta.url)), mode, statePath], {
      encoding: 'utf8', env: environment, stdio: ['ignore', 'pipe', 'pipe'],
    });
    process.stdout.write(output);
  }
} finally {
  cleanup();
}
