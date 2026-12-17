// Runs tests/db against a disposable PostgreSQL with the image pinned in compose.yaml.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';

const image = /image: (postgres:\S+)/.exec(readFileSync('compose.yaml', 'utf8'))[1];
const name = `renderhub-testdb-${randomBytes(4).toString('hex')}`;
const password = randomBytes(24).toString('hex');
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const node = (args, env) => execFileSync(process.execPath, args, { stdio: 'inherit', env: { ...process.env, ...env } });
// The CLI may be hoisted or live in the server workspace.
const prisma = [createRequire(new URL('../apps/server/package.json', import.meta.url)).resolve('prisma/build/index.js')];
const schema = 'apps/server/prisma/schema.prisma';

docker('run', '-d', '--name', name, '-p', '127.0.0.1::5432', '-e', `POSTGRES_PASSWORD=${password}`, image);
try {
  const address = docker('port', name, '5432/tcp').split('\n')[0];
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
  const env = { DATABASE_URL: `postgresql://postgres:${password}@${address}/postgres` };
  node([...prisma, 'migrate', 'deploy', '--schema', schema], env);
  // Fails if the migrations and the Prisma schema have drifted apart.
  node([...prisma, 'migrate', 'diff', '--from-url', env.DATABASE_URL, '--to-schema-datamodel', schema, '--exit-code'], env);
  node(['--test', 'tests/db/model.test.mjs'], env);
} finally {
  docker('rm', '-f', '-v', name);
}
