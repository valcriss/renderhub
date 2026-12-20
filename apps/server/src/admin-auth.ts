import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { adminAssets } from './admin-assets.js';
import { adminVoices } from './admin-voices.js';
import { adminApplications } from './admin-applications.js';
import { adminOAuth } from './admin-oauth.js';
import type { OAuth } from './oauth.js';
import { adminWebhooks, type WebhookSettings } from './admin-webhooks.js';
import { adminLogs } from './admin-logs.js';
import { adminJobs, type JobFiles } from './admin-jobs.js';
import { adminDashboard } from './admin-dashboard.js';
import { adminCatalog } from './admin-catalog.js';
import { adminOperations } from './admin-operations.js';
import { adminPlayground } from './admin-playground.js';
import { adminReleases } from './admin-releases.js';
import { adminQueue } from './admin-queue.js';
import { adminWorkers } from './admin-workers.js';
import { hashPassword, verifyPassword } from './password.js';
import { problem, problemErrorHandler } from './problem.js';
import type { Throttle } from './throttle.js';

export type AdminAuthOptions = { prisma: PrismaClient; throttle: Throttle; secureCookie: boolean; webhooks?: WebhookSettings; files?: JobFiles; oauth?: OAuth | null };

declare module 'fastify' {
  interface FastifyContextConfig { public?: boolean }
  interface FastifyRequest { admin: { sessionId: string; adminId: number; email: string; token: string; expiresAt: Date } | null }
}

const COOKIE = 'rh_session';
const SESSION_SECONDS = 12 * 3600;
const IDLE_SECONDS = 3600;
const WINDOW_SECONDS = 900;
const MAX_PER_ADDRESS = 5;
const MAX_GLOBAL = 50;

export const normalizeEmail = (email: string) => email.trim().toLowerCase();
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
// Derived from the session token: nothing more to store, and useless without the cookie.
const csrfToken = (token: string) => createHmac('sha256', token).update('renderhub-csrf').digest('base64url');

function readCookie(request: FastifyRequest): string | undefined {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === COOKIE) return value.join('=');
  }
  return undefined;
}

/**
 * Administration scope. Every route registered in it requires a session, and a
 * CSRF token for unsafe methods, unless it declares `config.public`.
 */
export const adminAuth: FastifyPluginAsync<AdminAuthOptions> = async (app, { prisma, throttle, secureCookie, webhooks, files, oauth }) => {
  const cookie = (value: string, maxAge: number) =>
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secureCookie ? '; Secure' : ''}`;
  // Verified when the email is unknown, so that response time does not reveal it.
  const decoyHash = await hashPassword(randomBytes(32).toString('hex'));
  const audit = (type: string, request: FastifyRequest, adminId: number | null = null) =>
    prisma.auditEvent.create({ data: { type, adminId, ip: request.ip.slice(0, 64) } });

  app.decorateRequest('admin', null);
  app.setErrorHandler(problemErrorHandler);

  app.addHook('onRequest', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (request.routeOptions.config.public) return;
    const token = readCookie(request);
    const now = new Date();
    const session = token ? await prisma.adminSession.findFirst({
      where: {
        tokenHash: sha256(token), revokedAt: null, expiresAt: { gt: now },
        lastSeenAt: { gt: new Date(now.getTime() - IDLE_SECONDS * 1000) },
      },
      include: { admin: true },
    }) : null;
    if (!token || !session) return problem(request, reply, 401, 'unauthenticated', 'Authentication required');
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const given = Buffer.from(String(request.headers['x-csrf-token'] ?? ''));
      const expected = Buffer.from(csrfToken(token));
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
        return problem(request, reply, 403, 'csrf_failed', 'Missing or invalid CSRF token');
      }
    }
    if (now.getTime() - session.lastSeenAt.getTime() > 60_000) {
      await prisma.adminSession.update({ where: { id: session.id }, data: { lastSeenAt: now } });
    }
    request.admin = { sessionId: session.id, adminId: session.adminId, email: session.admin.email, token, expiresAt: session.expiresAt };
  });

  const view = (email: string, token: string, expiresAt: Date) =>
    ({ email, csrfToken: csrfToken(token), expiresAt: expiresAt.toISOString() });

  app.post<{ Body: { email: string; password: string } }>('/auth/login', {
    config: { public: true },
    bodyLimit: 4096,
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['email', 'password'],
        properties: { email: { type: 'string', maxLength: 254 }, password: { type: 'string', maxLength: 1024 } },
      },
    },
  }, async (request, reply) => {
    // Counted before hashing: a blocked caller costs no password derivation.
    const addressKey = `login:ip:${request.ip}`;
    const attempts = await throttle.hit(addressKey, WINDOW_SECONDS);
    const total = attempts > MAX_PER_ADDRESS ? 0 : await throttle.hit('login:global', WINDOW_SECONDS);
    if (attempts > MAX_PER_ADDRESS || total > MAX_GLOBAL) {
      // Audited once per window, so that a flood cannot fill the table.
      if (attempts === MAX_PER_ADDRESS + 1 || total === MAX_GLOBAL + 1) await audit('admin.login.blocked', request);
      reply.header('retry-after', WINDOW_SECONDS);
      return problem(request, reply, 429, 'too_many_attempts', 'Too many login attempts');
    }
    const admin = await prisma.adminAccount.findUnique({ where: { email: normalizeEmail(request.body.email) } });
    const valid = await verifyPassword(request.body.password, admin?.passwordHash ?? decoyHash);
    if (!admin || !valid) {
      await audit('admin.login.failed', request);
      return problem(request, reply, 401, 'invalid_credentials', 'Invalid email or password');
    }
    await throttle.reset(addressKey);
    // A new token on every login, so a planted cookie is never adopted.
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + SESSION_SECONDS * 1000);
    await prisma.$transaction([
      prisma.adminSession.deleteMany({ where: { expiresAt: { lte: new Date() } } }),
      prisma.adminSession.create({ data: { adminId: admin.id, tokenHash: sha256(token), expiresAt } }),
      audit('admin.login.succeeded', request, admin.id),
    ]);
    reply.header('set-cookie', cookie(token, SESSION_SECONDS));
    return view(admin.email, token, expiresAt);
  });

  app.get('/auth/session', async (request) => {
    const { email, token, expiresAt } = request.admin!;
    return view(email, token, expiresAt);
  });

  app.post('/auth/logout', async (request, reply) => {
    const { sessionId, adminId } = request.admin!;
    await prisma.$transaction([
      prisma.adminSession.update({ where: { id: sessionId }, data: { revokedAt: new Date() } }),
      audit('admin.logout', request, adminId),
    ]);
    reply.header('set-cookie', cookie('', 0));
    return reply.code(204).send();
  });

  // Registered here so that the session and CSRF hook above applies.
  await app.register(adminApplications, { prisma });
  await app.register(adminOAuth, { prisma, oauth: oauth ?? null });
  await app.register(adminWebhooks, { prisma, webhooks: webhooks ?? { key: null, named: new Set<string>() } });
  await app.register(adminOperations, { prisma });
  await app.register(adminCatalog, { prisma });
  await app.register(adminQueue, { prisma });
  await app.register(adminDashboard, { prisma });
  await app.register(adminJobs, { prisma, files: files ?? {} });
  await app.register(adminAssets, { prisma, files: files ?? {} });
  await app.register(adminVoices, { prisma, files: files ?? {} });
  await app.register(adminPlayground, { prisma, files: files ?? {} });
  await app.register(adminLogs, { prisma });
  await app.register(adminReleases, { prisma, files: files ?? {} });
  await app.register(adminWorkers, { prisma });
};
