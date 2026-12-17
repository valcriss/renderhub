import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { Writable } from 'node:stream';
import { adminAuth } from '../../apps/server/src/admin-auth.ts';
import { redisThrottle } from '../../apps/server/src/throttle.ts';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const { Redis } = server('ioredis');
const Fastify = server('fastify');

const prisma = new PrismaClient();
const redis = new Redis(process.env.REDIS_URL);
const email = 'admin@example.invalid';
const password = 'fictional passphrase for tests';
let logs = '';
let app;

// Exercises the real seed command, which also creates the only account.
const seed = () => execFileSync(process.execPath, ['--import', process.env.TSX_LOADER, 'apps/server/src/seed-admin.ts'], {
  input: `${password}\n`, env: { ...process.env, ADMIN_EMAIL: ' Admin@Example.invalid ' }, stdio: 'pipe', encoding: 'utf8',
});

before(async () => {
  // Other test files share the database and may have created the account.
  await prisma.adminAccount.deleteMany();
  assert.match(seed(), /created/);
  const stream = new Writable({ write(chunk, _encoding, done) { logs += chunk; done(); } });
  app = Fastify({ logger: { level: 'trace', stream }, trustProxy: false });
  await app.register(adminAuth, { prefix: '/api/v1/admin', prisma, throttle: redisThrottle(redis), secureCookie: true });
});
after(async () => {
  await app?.close();
  await prisma.$disconnect();
  await redis.quit();
});

const login = (body = { email, password }, remoteAddress = '10.0.0.1') =>
  app.inject({ method: 'POST', url: '/api/v1/admin/auth/login', payload: body, remoteAddress });
const session = (cookie) => app.inject({ url: '/api/v1/admin/auth/session', headers: cookie ? { cookie } : {} });
const logout = (headers) => app.inject({ method: 'POST', url: '/api/v1/admin/auth/logout', headers });
const cookieOf = (response) => response.headers['set-cookie'].split(';')[0];

test('there is a single administrator', () => {
  assert.throws(seed, /already exists/);
});

test('login opens a protected session and logout revokes it', async () => {
  const opened = await login({ email: 'ADMIN@example.invalid', password });
  assert.equal(opened.statusCode, 200);
  assert.match(opened.headers['set-cookie'], /^rh_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=43200; Secure$/);
  assert.equal(opened.headers['cache-control'], 'no-store');
  const cookie = cookieOf(opened);
  const { csrfToken } = opened.json();
  const stored = await prisma.adminSession.findMany();
  assert.ok(!JSON.stringify(stored).includes(cookie.split('=')[1]), 'only the token hash is stored');
  const current = await session(cookie);
  assert.deepEqual([current.statusCode, current.json().email, current.json().csrfToken], [200, email, csrfToken]);

  for (const headers of [{ cookie }, { cookie, 'x-csrf-token': 'x'.repeat(csrfToken.length) }]) {
    const refused = await logout(headers);
    assert.deepEqual([refused.statusCode, refused.json().code], [403, 'csrf_failed']);
  }
  assert.equal((await logout({ cookie, 'x-csrf-token': csrfToken })).statusCode, 204);
  assert.equal((await session(cookie)).statusCode, 401);
});

test('missing, expired and idle sessions are refused', async () => {
  assert.equal((await session()).statusCode, 401);
  assert.equal((await session('rh_session=forged')).statusCode, 401);
  for (const data of [{ expiresAt: new Date(0) }, { lastSeenAt: new Date(Date.now() - 3_601_000) }]) {
    await redis.flushdb();
    const cookie = cookieOf(await login());
    await prisma.adminSession.updateMany({ data });
    assert.equal((await session(cookie)).statusCode, 401);
  }
});

test('wrong email and wrong password are indistinguishable', async () => {
  await redis.flushdb();
  const answers = [await login({ email, password: 'wrong' }), await login({ email: 'other@example.invalid', password })];
  for (const answer of answers) {
    const { requestId, ...body } = answer.json();
    assert.ok(requestId);
    assert.deepEqual(body, { status: 401, code: 'invalid_credentials', title: 'Invalid email or password' });
    assert.match(answer.headers['content-type'], /^application\/problem\+json/);
  }
});

test('one address is blocked after five failures, even in parallel', async () => {
  await redis.flushdb();
  await prisma.auditEvent.deleteMany();
  const answers = await Promise.all(Array.from({ length: 12 }, () => login({ email, password: 'wrong' })));
  assert.equal(answers.filter((answer) => answer.statusCode === 401).length, 5);
  assert.equal(answers.filter((answer) => answer.statusCode === 429).length, 7);
  const blocked = await login();
  assert.deepEqual([blocked.statusCode, blocked.headers['retry-after']], [429, '900']);
  assert.equal((await login(undefined, '10.0.0.2')).statusCode, 200);
  assert.equal(await prisma.auditEvent.count({ where: { type: 'admin.login.blocked' } }), 1);
  assert.ok((await redis.ttl('renderhub:throttle:login:ip:10.0.0.1')) > 0);
});

test('many addresses together hit the global limit', async () => {
  await redis.flushdb();
  let status;
  for (let index = 0; index < 51; index += 1) status = (await login({ email, password: 'wrong' }, `10.1.0.${index}`)).statusCode;
  assert.equal(status, 429);
});

test('a failing limiter closes the login instead of opening it', async () => {
  const broken = Fastify();
  await broken.register(adminAuth, {
    prisma, secureCookie: true, throttle: { hit: async () => { throw new Error('redis down'); }, reset: async () => {} },
  });
  const answer = await broken.inject({ method: 'POST', url: '/auth/login', payload: { email, password } });
  assert.deepEqual([answer.statusCode, answer.json().code], [503, 'unavailable']);
  await broken.close();
});

test('actions are audited and no secret reaches logs or audit', async () => {
  await redis.flushdb();
  const opened = await login();
  await logout({ cookie: cookieOf(opened), 'x-csrf-token': opened.json().csrfToken });
  const events = await prisma.auditEvent.findMany();
  const types = new Set(events.map((event) => event.type));
  for (const type of ['admin.login.succeeded', 'admin.logout']) assert.ok(types.has(type), type);
  assert.ok(logs.length > 0);
  const written = `${logs}${JSON.stringify(events)}`;
  for (const secret of [password, cookieOf(opened).split('=')[1], opened.json().csrfToken]) assert.ok(!written.includes(secret));
});
