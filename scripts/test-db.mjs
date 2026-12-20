// Runs tests/db against a disposable PostgreSQL and Redis with the images pinned in compose.yaml.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const compose = readFileSync('compose.yaml', 'utf8');
const image = (service) => new RegExp(`image: (${service}:\\S+)`).exec(compose)[1];
const name = `renderhub-testdb-${randomBytes(4).toString('hex')}`;
const redisName = `${name}-redis`;
const s3Name = `${name}-s3`;
const s3Keys = { S3_ACCESS_KEY: randomBytes(12).toString('hex'), S3_SECRET_KEY: randomBytes(24).toString('hex') };
const password = randomBytes(24).toString('hex');
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const node = (args, env) => execFileSync(process.execPath, args, { stdio: 'inherit', env: { ...process.env, ...env } });
// The CLI may be hoisted or live in the server workspace.
const server = createRequire(new URL('../apps/server/package.json', import.meta.url));
const prisma = [server.resolve('prisma/build/index.js')];
const tsx = pathToFileURL(server.resolve('tsx')).href;
const schema = 'apps/server/prisma/schema.prisma';

const run = (container, port, service, ...options) =>
  docker('run', '-d', '--name', container, '-p', `127.0.0.1::${port}`, ...options, image(service));
const address = (container, port) => docker('port', container, `${port}/tcp`).split('\n')[0];
try {
  run(name, 5432, 'postgres', '-e', `POSTGRES_PASSWORD=${password}`);
  run(redisName, 6379, 'redis');
  run(s3Name, 9000, 'rustfs/rustfs', '-e', `RUSTFS_ACCESS_KEY=${s3Keys.S3_ACCESS_KEY}`, '-e', `RUSTFS_SECRET_KEY=${s3Keys.S3_SECRET_KEY}`,
    '-e', 'RUSTFS_VOLUMES=/data', '-e', 'RUSTFS_CONSOLE_ENABLE=false');
  for (let tries = 0; ; tries += 1) {
    try {
      // TCP only: the temporary server used during initialisation listens on the socket alone.
      docker('exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres');
      break;
    } catch (error) {
      if (tries === 60) throw error;
      await sleep(500);
    }
  }
  const s3Endpoint = `http://${address(s3Name, 9000)}`;
  for (let tries = 0; ; tries += 1) {
    if ((await fetch(`${s3Endpoint}/health/ready`).catch(() => null))?.ok) break;
    if (tries === 60) throw new Error('S3 storage is not ready');
    await sleep(500);
  }
  const env = {
    S3_ENDPOINT: s3Endpoint,
    ...s3Keys,
    DATABASE_URL: `postgresql://postgres:${password}@${address(name, 5432)}/postgres`,
    REDIS_URL: `redis://${address(redisName, 6379)}`,
    TSX_LOADER: tsx,
    ALLOW_TEST_PROVIDER: 'true',
  };
  node([...prisma, 'migrate', 'deploy', '--schema', schema], env);
  // Fails if the migrations and the Prisma schema have drifted apart.
  node([...prisma, 'migrate', 'diff', '--from-url', env.DATABASE_URL, '--to-schema-datamodel', schema, '--exit-code'], env);
  node(['--import', tsx, '--test', '--test-concurrency=1', '--test-force-exit', '--test-timeout=60000', 'tests/db/model.test.mjs', 'tests/db/auth.test.mjs', 'tests/db/applications.test.mjs', 'tests/db/operations.test.mjs', 'tests/db/jobs.test.mjs', 'tests/db/queue.test.mjs', 'tests/db/lifecycle.test.mjs', 'tests/db/leases.test.mjs', 'tests/db/assets.test.mjs', 'tests/db/outputs.test.mjs', 'tests/db/workers.test.mjs', 'tests/db/notifications.test.mjs', 'tests/db/worker-link.test.mjs', 'tests/db/catalog.test.mjs', 'tests/db/composition.test.mjs', 'tests/db/resources.test.mjs', 'tests/db/webhooks.test.mjs', 'tests/db/dashboard.test.mjs', 'tests/db/admin-jobs.test.mjs', 'tests/db/playground.test.mjs', 'tests/db/admin-assets.test.mjs', 'tests/db/logs.test.mjs', 'tests/db/agent-releases.test.mjs', 'tests/db/voices.test.mjs', 'tests/db/oauth.test.mjs', 'tests/db/mcp.test.mjs', 'tests/db/verify-storage.test.mjs'], env);
} finally {
  docker('rm', '-f', '-v', name, redisName, s3Name);
}
