// The integrated authorization server (RH-06): authorization code with PKCE,
// dynamic registration, rotating refresh tokens and revocation. The single
// administrator consents in the console and chooses the application.
import { createHmac, generateKeyPairSync } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync } from 'fastify';
import { Provider, errors, type Configuration } from 'oidc-provider';
import { oauthStore } from './oauth-store.js';
import { problem } from './problem.js';
import type { SecretKey } from './secrets.js';
import type { Throttle } from './throttle.js';

/** The only scope a client ever gets: the work of one application, no administration. */
export const SCOPE = 'renderhub.production';
const ACCESS_SECONDS = 600;
const REFRESH_SECONDS = 30 * 86400;
const GRANT_SECONDS = 90 * 86400;
const WINDOW_SECONDS = 3600;
const MAX_REGISTRATIONS_PER_ADDRESS = 20;
const MAX_REGISTRATIONS = 100;

/** The public address of the server, which is the issuer: an origin, over HTTPS unless local. */
export function readPublicOrigin(value: string | undefined): string | null {
  if (!value) return null;
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('PUBLIC_BASE_URL must be an https origin, without a path');
  }
  return url.origin;
}

const redirectAllowed = (value: unknown) => {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
};

export function createOAuth({ prisma, origin, key }: { prisma: PrismaClient; origin: string; key: SecretKey }) {
  const resources = { mcp: `${origin}/mcp`, api: `${origin}/api/v1` };

  const configuration: Configuration = {
    adapter: oauthStore(prisma, key),
    // `offline_access` is only accepted in what a client announces: it is never granted.
    scopes: [SCOPE, 'offline_access'],
    claims: {},
    responseTypes: ['code'],
    clientAuthMethods: ['none', 'client_secret_basic', 'client_secret_post'],
    clientDefaults: { grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] },
    pkce: { required: () => true },
    // Nothing signed is ever issued (opaque tokens, no openid scope): a key per process is enough.
    jwks: { keys: [generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' }) as never] },
    cookies: { keys: [createHmac('sha256', key).update('renderhub-oauth-cookies').digest('base64url')] },
    routes: {
      authorization: '/oauth/authorize', token: '/oauth/token', registration: '/oauth/register',
      revocation: '/oauth/revoke', jwks: '/oauth/jwks',
    },
    features: {
      devInteractions: { enabled: false },
      pushedAuthorizationRequests: { enabled: false },
      rpInitiatedLogout: { enabled: false },
      userinfo: { enabled: false },
      registration: { enabled: true },
      // A client ends its own tokens only.
      revocation: { enabled: true, allowedPolicy: (_ctx, client, token) => token.clientId === client.clientId },
      resourceIndicators: {
        enabled: true,
        defaultResource: () => resources.mcp,
        useGrantedResource: () => true,
        getResourceServerInfo: (_ctx, resource) => {
          if (resource !== resources.mcp && resource !== resources.api) throw new errors.InvalidTarget();
          return { scope: SCOPE, audience: resource, accessTokenFormat: 'opaque', accessTokenTTL: ACCESS_SECONDS };
        },
      },
    },
    extraClientMetadata: {
      properties: ['redirect_uris'],
      validator: (_ctx, _key, value) => {
        if (!Array.isArray(value) || value.length < 1 || value.length > 5 || !value.every(redirectAllowed)) {
          throw new errors.InvalidClientMetadata('redirect_uris must be https or loopback addresses, five at most');
        }
      },
    },
    findAccount: async (_ctx, accountId) => {
      const application = await prisma.application.findUnique({ where: { id: accountId } });
      return application?.enabled && !application.internal
        ? { accountId, claims: () => ({ sub: accountId }) } : undefined;
    },
    interactions: { url: (_ctx, interaction) => `/#/consent/${interaction.uid}` },
    // Every authorization is consented to: an earlier grant is never reused.
    loadExistingGrant: async (ctx) => {
      const grantId = ctx.oidc.result?.consent?.grantId;
      return grantId ? ctx.oidc.provider.Grant.find(grantId) : undefined;
    },
    issueRefreshToken: (_ctx, client) => client.grantTypeAllowed('refresh_token'),
    rotateRefreshToken: true,
    expiresWithSession: () => false,
    ttl: {
      AccessToken: ACCESS_SECONDS, AuthorizationCode: 60, RefreshToken: REFRESH_SECONDS,
      Grant: GRANT_SECONDS, Interaction: 600, Session: 600,
    },
    renderError: (ctx, out) => {
      ctx.type = 'text/plain';
      ctx.body = `${out.error}: ${out.error_description ?? ''}`;
    },
  };

  const provider = new Provider(origin, configuration);
  // The forwarded headers are written by `oauthRoutes` from the public address.
  provider.proxy = true;

  /** Who an access token stands for on one resource, or null. Read from the database each time. */
  async function authenticate(token: string, resource: string) {
    const found = await provider.AccessToken.find(token);
    if (!found || found.aud !== resource || !found.scopes.has(SCOPE) || !found.grantId) return null;
    const grant = await prisma.oAuthGrant.findUnique({
      where: { id: found.grantId }, include: { application: { select: { enabled: true } } },
    });
    if (!grant || grant.revokedAt || !grant.application.enabled || grant.applicationId !== found.accountId) return null;
    if (!grant.lastUsedAt || Date.now() - grant.lastUsedAt.getTime() > 60_000) {
      await prisma.oAuthGrant.update({ where: { id: grant.id }, data: { lastUsedAt: new Date() } });
    }
    return { applicationId: grant.applicationId, grantId: grant.id };
  }

  /** The `WWW-Authenticate` value that tells a client where to get a token. */
  const challenge = (path: '/mcp' | '/api/v1') =>
    `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource${path}", scope="${SCOPE}"`;

  return { origin, provider, resources, authenticate, challenge };
}

export type OAuth = ReturnType<typeof createOAuth>;

/** Without its own session cookie, the provider asks for a login and a consent every time. */
const withoutSession = (cookie: string) =>
  cookie.split(';').filter((part) => !/^\s*_session(\.legacy)?(\.sig)?=/.test(part)).join(';');

/** Whatever a client asks for, it gets the one scope there is: never an identity (`openid`) nor more. */
function withOurScope(address: string) {
  const url = new URL(address, 'http://local.invalid');
  url.searchParams.set('scope', SCOPE);
  return url.pathname + url.search;
}

/** The public endpoints. The provider reads the raw request: nothing is parsed before it. */
export const oauthRoutes: FastifyPluginAsync<{ oauth: OAuth; throttle: Throttle }> = async (app, { oauth, throttle }) => {
  const { origin } = oauth;
  const { protocol, host } = new URL(origin);
  const handle = oauth.provider.callback();

  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', (_request, _payload, done) => done(null));

  for (const [path, resource] of [['/mcp', oauth.resources.mcp], ['/api/v1', oauth.resources.api]]) {
    app.get(`/.well-known/oauth-protected-resource${path}`, async (_request, reply) => {
      reply.header('access-control-allow-origin', '*');
      return { resource, authorization_servers: [origin], scopes_supported: [SCOPE], bearer_methods_supported: ['header'] };
    });
  }

  for (const url of ['/oauth/*', '/.well-known/oauth-authorization-server', '/.well-known/openid-configuration']) {
    app.route({
      method: ['GET', 'POST', 'OPTIONS'],
      url,
      bodyLimit: 16_384,
      handler: async (request, reply) => {
        // The provider also answers `/oauth/Register/`: the checks below must see it as the same.
        const path = request.url.split('?')[0]!.toLowerCase().replace(/\/+$/, '');
        if (request.method === 'POST' && path === '/oauth/register') {
          const mine = await throttle.hit(`oauth:register:${request.ip}`, WINDOW_SECONDS);
          const all = mine > MAX_REGISTRATIONS_PER_ADDRESS ? 0 : await throttle.hit('oauth:register', WINDOW_SECONDS);
          if (mine > MAX_REGISTRATIONS_PER_ADDRESS || all > MAX_REGISTRATIONS) {
            reply.header('retry-after', WINDOW_SECONDS);
            return problem(request, reply, 429, 'too_many_requests', 'Too many client registrations');
          }
        }
        const { headers } = request.raw;
        headers['x-forwarded-proto'] = protocol.slice(0, -1);
        headers['x-forwarded-host'] = host;
        if (path.startsWith('/oauth/authorize') && headers.cookie) headers.cookie = withoutSession(headers.cookie);
        if (path === '/oauth/authorize') request.raw.url = withOurScope(request.raw.url!);
        reply.hijack();
        await handle(request.raw, reply.raw);
      },
    });
  }
};
