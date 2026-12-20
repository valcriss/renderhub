/* global URLSearchParams */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { adminAuth } from '../../apps/server/src/admin-auth.ts';
import { clientApi } from '../../apps/server/src/client-api.ts';
import { createOAuth, oauthRoutes, readPublicOrigin } from '../../apps/server/src/oauth.ts';
import { purgeOAuth } from '../../apps/server/src/oauth-store.ts';
import { hashPassword } from '../../apps/server/src/password.ts';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const Fastify = server('fastify');
const prisma = new PrismaClient();
const password = 'fictional passphrase for tests';
const CALLBACK = 'https://client.example.invalid/callback';
const hits = new Map();
const throttle = {
  hit: async (key) => { hits.set(key, (hits.get(key) ?? 0) + 1); return hits.get(key); },
  reset: async () => {},
};
let app;
let oauth;
let origin;
let adminSession;
let csrf;

const freePort = () => new Promise((resolve) => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

before(async () => {
  const data = { email: 'admin@example.invalid', passwordHash: await hashPassword(password) };
  await prisma.adminAccount.upsert({ where: { id: 1 }, create: data, update: data });
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  oauth = createOAuth({ prisma, origin, key: randomBytes(32) });
  app = Fastify();
  await app.register(oauthRoutes, { oauth, throttle });
  await app.register(adminAuth, { prefix: '/api/v1/admin', prisma, secureCookie: false, throttle, oauth });
  await app.register(clientApi, {
    prefix: '/api/v1', prisma, oauth,
    routes: async (scope) => { scope.get('/whoami', async (request) => request.client); },
  });
  await app.listen({ host: '127.0.0.1', port });
  const opened = await fetch(`${origin}/api/v1/admin/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: data.email, password }),
  });
  adminSession = opened.headers.getSetCookie()[0].split(';')[0];
  csrf = (await opened.json()).csrfToken;
});
after(async () => {
  await app.close();
  await prisma.$disconnect();
});

/** The cookies of one browser, whatever their path. */
function browser() {
  const jar = new Map();
  const cookie = () => [adminSession, ...[...jar].map(([name, value]) => `${name}=${value}`)].join('; ');
  return async (url, options = {}) => {
    const answer = await fetch(new URL(url, origin), { redirect: 'manual', ...options, headers: { cookie: cookie(), ...options.headers } });
    for (const line of answer.headers.getSetCookie()) {
      const [name, ...value] = line.split(';')[0].split('=');
      if (value.join('=')) jar.set(name, value.join('='));
      else jar.delete(name);
    }
    return answer;
  };
}

const createApplication = () => prisma.application.create({ data: { name: randomUUID() } });
const register = (metadata = {}) => fetch(`${origin}/oauth/register`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ client_name: 'Fictional client', redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none', ...metadata }),
});
const form = (path, fields) => fetch(`${origin}${path}`, { method: 'POST', body: new URLSearchParams(fields) });
const whoami = (token) => fetch(`${origin}/api/v1/whoami`, { headers: { authorization: `Bearer ${token}` } });
const decide = (go, uid, body, headers = { 'x-csrf-token': csrf }) => go(`/api/v1/admin/oauth/interactions/${uid}`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
});

function authorization(clientId, extra = {}) {
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    client_id: clientId, redirect_uri: CALLBACK, response_type: 'code', state: 'state-1', scope: 'renderhub.production',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    resource: oauth.resources.api, ...extra,
  });
  return { verifier, url: `/oauth/authorize?${query}` };
}

/** Up to the consent: the browser is sent to the console with the pending request. */
async function start(go, clientId, extra) {
  const request = authorization(clientId, extra);
  const answer = await go(request.url);
  assert.equal(answer.status, 303, await answer.text());
  const uid = /^\/#\/consent\/([\w-]+)$/.exec(answer.headers.get('location'))?.[1];
  assert.ok(uid, answer.headers.get('location'));
  return { ...request, uid };
}

async function finish(go, decision) {
  assert.equal(decision.status, 200, await decision.clone().text());
  const back = await go((await decision.json()).redirectTo);
  assert.equal(back.status, 303, await back.text());
  return new URL(back.headers.get('location'));
}

const exchange = (clientId, code, verifier, extra = {}) => form('/oauth/token', {
  grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: CALLBACK,
  resource: oauth.resources.api, ...extra,
});
const refresh = (clientId, token) => form('/oauth/token', { grant_type: 'refresh_token', client_id: clientId, refresh_token: token });

/** A client connected to an application, with its tokens. */
async function connect(application, go = browser(), extra) {
  const { client_id: clientId } = await (await register()).json();
  const { uid, verifier } = await start(go, clientId, extra);
  const back = await finish(go, await decide(go, uid, { decision: 'allow', applicationId: application.id }));
  const answer = await exchange(clientId, back.searchParams.get('code'), verifier, extra);
  assert.equal(answer.status, 200, await answer.clone().text());
  return { clientId, tokens: await answer.json() };
}

test('the public address is an https origin, or local', () => {
  assert.equal(readPublicOrigin(undefined), null);
  assert.equal(readPublicOrigin('https://renderhub.example.invalid/'), 'https://renderhub.example.invalid');
  for (const refused of ['http://renderhub.example.invalid', 'https://renderhub.example.invalid/path', 'https://a.invalid/?q=1']) {
    assert.throws(() => readPublicOrigin(refused));
  }
});

test('discovery and the 401 challenge', async () => {
  const metadata = await (await fetch(`${origin}/.well-known/oauth-authorization-server`)).json();
  assert.equal(metadata.issuer, origin);
  assert.equal(metadata.authorization_endpoint, `${origin}/oauth/authorize`);
  assert.equal(metadata.token_endpoint, `${origin}/oauth/token`);
  assert.equal(metadata.registration_endpoint, `${origin}/oauth/register`);
  assert.equal(metadata.revocation_endpoint, `${origin}/oauth/revoke`);
  assert.deepEqual(metadata.code_challenge_methods_supported, ['S256']);
  assert.equal(metadata.authorization_response_iss_parameter_supported, true);
  const resource = await (await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`)).json();
  assert.deepEqual([resource.resource, resource.authorization_servers], [`${origin}/mcp`, [origin]]);
  const refused = await whoami('not-a-token');
  assert.equal(refused.status, 401);
  assert.match(refused.headers.get('www-authenticate'), /resource_metadata=".+oauth-protected-resource\/api\/v1"/);
});

test('registration takes https and loopback returns only, and hides secrets', async () => {
  assert.equal((await register({ redirect_uris: ['http://evil.example.invalid/cb'] })).status, 400);
  assert.equal((await register({ redirect_uris: ['myapp:/callback'], application_type: 'native' })).status, 400);
  assert.equal((await register({ redirect_uris: ['http://127.0.0.1:5000/callback'] })).status, 201);
  assert.equal((await register({ grant_types: ['client_credentials'] })).status, 400);
  // What the clients of the prototype may announce beside the scope.
  for (const scope of ['renderhub.production', 'openid renderhub.production', 'openid offline_access renderhub.production']) {
    const answer = await register({ scope });
    assert.equal(answer.status, 201, `${scope}: ${await answer.text()}`);
  }
  const confidential = await (await register({ token_endpoint_auth_method: 'client_secret_post' })).json();
  assert.ok(confidential.client_secret);
  const stored = await prisma.oAuthPayload.findFirst({ where: { model: 'Client', uid: confidential.client_id } });
  assert.match(stored.payload.client_secret, /^v1:/);
});

test('authorization requires PKCE, the exact return address and a known resource', async () => {
  const { client_id: clientId } = await (await register()).json();
  const go = browser();
  const without = await go(authorization(clientId, { code_challenge: '', code_challenge_method: '' }).url);
  assert.equal(new URL(without.headers.get('location'), origin).searchParams.get('error'), 'invalid_request');
  const elsewhere = await go(authorization(clientId, { redirect_uri: `${CALLBACK}/other` }).url);
  assert.equal(elsewhere.status, 400);
  assert.equal(elsewhere.headers.get('location'), null);
  const target = await go(authorization(clientId, { resource: 'https://other.example.invalid/api' }).url);
  assert.equal(new URL(target.headers.get('location'), origin).searchParams.get('error'), 'invalid_target');
});

test('consent belongs to the administrator and to the browser that asked', async () => {
  const application = await createApplication();
  const { client_id: clientId } = await (await register()).json();
  const go = browser();
  const { uid } = await start(go, clientId);
  const shown = await go(`/api/v1/admin/oauth/interactions/${uid}`);
  assert.deepEqual(await shown.json(), {
    clientName: 'Fictional client', redirectUri: CALLBACK, resource: oauth.resources.api, scopes: ['renderhub.production'],
  });
  const allow = { decision: 'allow', applicationId: application.id };
  assert.equal((await decide(go, uid, allow, {})).status, 403);
  assert.equal((await decide(browser(), uid, allow)).status, 404);
  assert.equal((await fetch(`${origin}/api/v1/admin/oauth/interactions/${uid}`)).status, 401);
  await prisma.application.update({ where: { id: application.id }, data: { enabled: false } });
  assert.equal((await decide(go, uid, allow)).status, 409);
  const back = await finish(go, await decide(go, uid, { decision: 'deny' }));
  assert.equal(back.searchParams.get('error'), 'access_denied');
  assert.equal(back.searchParams.get('code'), null);
  assert.equal(await prisma.oAuthGrant.count({ where: { applicationId: application.id } }), 0);
});

test('a consented client works on its application only, without administration, and nothing is stored in clear', async () => {
  const [first, second] = [await createApplication(), await createApplication()];
  const go = browser();
  // Asking for more gives nothing more.
  const one = await connect(first, go, { scope: 'renderhub.production admin openid offline_access' });
  // The same browser is asked again, and may choose another application.
  const two = await connect(second, go);
  assert.equal(one.tokens.scope, 'renderhub.production');
  assert.equal(one.tokens.expires_in, 600);
  assert.equal((await (await whoami(one.tokens.access_token)).json()).applicationId, first.id);
  assert.equal((await (await whoami(two.tokens.access_token)).json()).applicationId, second.id);
  const admin = await fetch(`${origin}/api/v1/admin/applications`, { headers: { authorization: `Bearer ${one.tokens.access_token}` } });
  assert.equal(admin.status, 401);
  // Audiences are apart: a token of the API is not one of the MCP server, and conversely.
  assert.equal(await oauth.authenticate(one.tokens.access_token, oauth.resources.mcp), null);
  const mcp = await connect(first, browser(), { resource: oauth.resources.mcp });
  assert.equal((await whoami(mcp.tokens.access_token)).status, 401);
  assert.equal((await oauth.authenticate(mcp.tokens.access_token, oauth.resources.mcp)).applicationId, first.id);
  const dump = JSON.stringify(await prisma.oAuthPayload.findMany());
  for (const secret of [one.tokens.access_token, one.tokens.refresh_token]) assert.ok(!dump.includes(secret));
  await prisma.oAuthPayload.updateMany({ where: { model: 'AccessToken' }, data: { expiresAt: new Date(0) } });
  assert.equal((await whoami(one.tokens.access_token)).status, 401);
});

test('a code works once with its verifier, a refresh token rotates and its reuse ends the grant', async () => {
  const application = await createApplication();
  const go = browser();
  const { client_id: clientId } = await (await register()).json();
  const { uid, verifier } = await start(go, clientId);
  const back = await finish(go, await decide(go, uid, { decision: 'allow', applicationId: application.id }));
  assert.equal(back.searchParams.get('state'), 'state-1');
  assert.equal(back.searchParams.get('iss'), origin);
  const code = back.searchParams.get('code');
  assert.equal((await exchange(clientId, code, 'x'.repeat(43))).status, 400);
  assert.equal((await exchange(clientId, code, verifier)).status, 200);
  const replay = await exchange(clientId, code, verifier);
  assert.equal((await replay.json()).error, 'invalid_grant');

  const { clientId: other, tokens } = await connect(application);
  const renewed = await (await refresh(other, tokens.refresh_token)).json();
  assert.notEqual(renewed.refresh_token, tokens.refresh_token);
  assert.equal((await whoami(renewed.access_token)).status, 200);
  assert.equal((await (await refresh(other, tokens.refresh_token)).json()).error, 'invalid_grant');
  assert.equal((await whoami(renewed.access_token)).status, 401);
  assert.equal((await refresh(other, renewed.refresh_token)).status, 400);
});

test('the client, the administrator and disabling an application all cut the access', async () => {
  const [application, untouched] = [await createApplication(), await createApplication()];
  const kept = await connect(untouched);

  const byClient = await connect(application);
  assert.equal((await form('/oauth/revoke', { client_id: byClient.clientId, token: byClient.tokens.refresh_token })).status, 200);
  assert.equal((await whoami(byClient.tokens.access_token)).status, 401);
  assert.equal((await refresh(byClient.clientId, byClient.tokens.refresh_token)).status, 400);

  const byAdmin = await connect(application);
  const admin = browser();
  const listed = async () => (await (await admin(`/api/v1/admin/applications/${application.id}/oauth-grants`)).json()).items;
  const active = (await listed()).find((grant) => !grant.revokedAt);
  assert.equal(active.clientName, 'Fictional client');
  assert.equal(active.redirectHost, 'client.example.invalid');
  const revoke = (applicationId) => admin(`/api/v1/admin/applications/${applicationId}/oauth-grants/${active.id}`, {
    method: 'DELETE', headers: { 'x-csrf-token': csrf },
  });
  assert.equal((await revoke(untouched.id)).status, 404);
  assert.equal((await revoke(application.id)).status, 204);
  assert.equal((await whoami(byAdmin.tokens.access_token)).status, 401);
  assert.equal((await refresh(byAdmin.clientId, byAdmin.tokens.refresh_token)).status, 400);
  assert.ok((await listed()).every((grant) => grant.revokedAt));

  const disabled = await connect(application);
  await prisma.application.update({ where: { id: application.id }, data: { enabled: false } });
  assert.equal((await whoami(disabled.tokens.access_token)).status, 401);
  assert.equal((await refresh(disabled.clientId, disabled.tokens.refresh_token)).status, 400);
  assert.equal((await whoami(kept.tokens.access_token)).status, 200);
});

test('unused registrations are forgotten after a day, and registrations are limited', async () => {
  hits.clear();
  const used = await connect(await createApplication());
  const { client_id: unused } = await (await register()).json();
  await prisma.oAuthPayload.updateMany({ where: { model: 'Client' }, data: { createdAt: new Date(Date.now() - 25 * 3600_000) } });
  await purgeOAuth(prisma);
  const left = async (uid) => prisma.oAuthPayload.count({ where: { model: 'Client', uid } });
  assert.deepEqual([await left(used.clientId), await left(unused)], [1, 0]);
  for (const key of hits.keys()) if (key.startsWith('oauth:register:')) hits.set(key, 20);
  assert.equal((await register()).status, 429);
  for (const path of ['/oauth/register/', '/oauth/Register']) {
    const answer = await fetch(`${origin}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.ok([404, 429].includes(answer.status), `${path}: ${answer.status}`);
  }
});
