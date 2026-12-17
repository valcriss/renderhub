import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { S3Client, CreateBucketCommand, PutObjectCommand } from '@aws-sdk/client-s3';

const backend = process.argv[2] ?? 'seaweedfs';
assert.ok(['seaweedfs', 'rustfs'].includes(backend), 'usage: run-resume-local.mjs [seaweedfs|rustfs]');
const image = backend === 'seaweedfs'
  ? 'chrislusf/seaweedfs@sha256:ce9e796f1fe6f06968f4c04bdaf8f678dad9c8acdfef3d244133d71bfa6bf882'
  : 'rustfs/rustfs@sha256:69bd3c4d8d79b74723bfd68c9fbd9085155d4d4b44a5a136d87502f3075cc68c';
const temporaryDirectory = mkdtempSync(join(tmpdir(), 'renderhub-sp11-'));
const containerName = `renderhub-sp11-${randomBytes(5).toString('hex')}`;
const volumeName = `${containerName}-data`;
const backupVolumeName = `${containerName}-backup`;
const restoreContainerName = `${containerName}-restore`;
const dataDirectory = join(temporaryDirectory, 'data');
mkdirSync(dataDirectory);
const credentials = {
  accessKey: `rhsp11${randomBytes(6).toString('hex')}`,
  secretKey: randomBytes(32).toString('hex'),
};
const credentialsPath = join(temporaryDirectory, 'credentials.json');
writeFileSync(credentialsPath, JSON.stringify(credentials));
if (backend === 'seaweedfs') {
  writeFileSync(join(temporaryDirectory, 's3.json'), JSON.stringify({
    identities: [{ name: 'sp11', credentials: [credentials], actions: ['Admin', 'Read', 'Write', 'List', 'Tagging'] }],
  }));
} else {
  writeFileSync(join(temporaryDirectory, 'rustfs.env'), [
    `RUSTFS_ACCESS_KEY=${credentials.accessKey}`,
    `RUSTFS_SECRET_KEY=${credentials.secretKey}`,
    'RUSTFS_CONSOLE_ENABLE=false',
  ].join('\n'));
}

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
let started = false;
let createdVolume = false;
let createdBackup = false;
let startedRestore = false;
let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try {
    if (startedRestore) docker('stop', restoreContainerName);
    if (started) docker('stop', containerName);
  } finally {
    if (createdBackup) docker('volume', 'rm', backupVolumeName);
    if (createdVolume) docker('volume', 'rm', volumeName);
    assert.ok(temporaryDirectory.startsWith(join(tmpdir(), 'renderhub-sp11-')));
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}
process.on('SIGINT', () => { cleanup(); process.exit(130); });
process.on('SIGTERM', () => { cleanup(); process.exit(143); });
try {
  const servicePort = backend === 'seaweedfs' ? 8333 : 9000;
  if (backend === 'rustfs') {
    docker('volume', 'create', volumeName);
    createdVolume = true;
  }
  const options = ['run', '-d', '--rm', '--name', containerName,
    '-p', `127.0.0.1::${servicePort}`,
    '--mount', backend === 'seaweedfs'
      ? `type=bind,source=${dataDirectory},target=/data`
      : `type=volume,source=${volumeName},target=/data`];
  if (backend === 'seaweedfs') {
    options.push('--mount', `type=bind,source=${temporaryDirectory},target=/config`, image,
      'server', '-dir=/data', '-s3', '-s3.config=/config/s3.json', '-s3.port=8333',
      '-ip=127.0.0.1', '-ip.bind=0.0.0.0');
  } else {
    options.push('--env-file', join(temporaryDirectory, 'rustfs.env'), image, '/data');
  }
  docker(...options);
  started = true;
  const publishedPort = docker('port', containerName, `${servicePort}/tcp`);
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
  if (process.argv[3] === 'smoke') {
    const output = execFileSync(process.execPath, [fileURLToPath(new URL('s3-smoke.mjs', import.meta.url))], {
      encoding: 'utf8', env: environment, stdio: ['ignore', 'pipe', 'pipe'],
    });
    process.stdout.write(output);
    const expected = JSON.parse(output).multipartSha256;
    docker('restart', containerName);
    const restartedPort = docker('port', containerName, `${servicePort}/tcp`);
    assert.match(restartedPort, /^127\.0\.0\.1:\d+$/);
    const restartedEnvironment = { ...environment, SP11_ENDPOINT: `http://${restartedPort}`, SP11_EXPECTED_SHA256: expected };
    let persisted = false;
    let lastFailure = 'unknown';
    for (let attempt = 0; attempt < 60; attempt++) {
      try {
        const verification = execFileSync(process.execPath, [fileURLToPath(new URL('s3-smoke.mjs', import.meta.url))], {
          encoding: 'utf8', env: restartedEnvironment, stdio: ['ignore', 'pipe', 'pipe'],
        });
        process.stdout.write(verification);
        persisted = true;
        break;
      } catch (error) {
        const stderr = error.stderr?.toString() ?? '';
        lastFailure = stderr.match(/(?:NoSuchKey|AccessDenied|ECONNRESET|InternalError|TimeoutError|ERR_ASSERTION|NoSuchBucket|ServiceUnavailable|InvalidAccessKeyId)/)?.[0] ?? String(error.status ?? error.code ?? 'unknown');
        await delay(1000);
      }
    }
    assert.ok(persisted, `stored object did not pass checksum verification after restart: ${lastFailure}`);
    if (backend === 'rustfs') {
      docker('stop', containerName);
      started = false;
      docker('volume', 'create', backupVolumeName);
      createdBackup = true;
      docker('run', '--rm', '--user', '0:0', '--entrypoint', '/bin/sh',
        '--mount', `type=volume,source=${volumeName},target=/source,readonly`,
        '--mount', `type=volume,source=${backupVolumeName},target=/backup`,
        image, '-c', 'cp -a /source/. /backup/');
      docker('run', '-d', '--rm', '--name', restoreContainerName,
        '-p', '127.0.0.1::9000',
        '--mount', `type=volume,source=${backupVolumeName},target=/data`,
        '--env-file', join(temporaryDirectory, 'rustfs.env'), image, '/data');
      startedRestore = true;
      const restorePort = docker('port', restoreContainerName, '9000/tcp');
      assert.match(restorePort, /^127\.0\.0\.1:\d+$/);
      let restored = false;
      for (let attempt = 0; attempt < 60; attempt++) {
        try {
          const verification = execFileSync(process.execPath, [fileURLToPath(new URL('s3-smoke.mjs', import.meta.url))], {
            encoding: 'utf8', env: { ...restartedEnvironment, SP11_ENDPOINT: `http://${restorePort}` }, stdio: ['ignore', 'pipe', 'pipe'],
          });
          process.stdout.write(verification.replace('"persistence"', '"restore"'));
          restored = true;
          break;
        } catch {
          await delay(1000);
        }
      }
      assert.ok(restored, 'restored volume did not pass checksum verification');
    }
  } else {
    for (const mode of ['start', 'resume']) {
      const output = execFileSync(process.execPath, [fileURLToPath(new URL('multipart-resume.mjs', import.meta.url)), mode, statePath], {
        encoding: 'utf8', env: environment, stdio: ['ignore', 'pipe', 'pipe'],
      });
      process.stdout.write(output);
    }
  }
} finally {
  cleanup();
}
