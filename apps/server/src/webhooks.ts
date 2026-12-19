// Signed notifications of job changes (RH-36). The database holds what is to be
// sent; each try sends the same body with a fresh signature, at least once.
import { createHmac, randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { OutboxEvent, PrismaClient, WebhookConfig, WebhookDelivery } from '@prisma/client';
import { decryptSecret, encryptSecret, type SecretKey } from './secrets.js';
import { BlockedTarget, guardedLookup, urlProblem } from './webhook-target.js';

export const MAX_DELIVERY_ATTEMPTS = 10;
const BASE_DELAY_MS = 30_000;
const MAX_DELAY_MS = 6 * 3600_000;
const TIMEOUT_MS = 10_000;
// A claimed delivery is not taken again before this, even if the server stops meanwhile.
const CLAIM_MS = 60_000;
const BATCH = 5;

export const newWebhookSecret = () => `whsec_${randomBytes(32).toString('base64url')}`;
const context = (applicationId: string) => `webhook:${applicationId}`;
export const sealSecret = (key: SecretKey, secret: string, applicationId: string) =>
  encryptSecret(key, secret, context(applicationId));

/** `v1=` then the HMAC-SHA256 of "timestamp.body" with the secret of the application. */
export const sign = (secret: string, timestamp: number, body: string) =>
  `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;

const FINAL: Record<string, string> = { 'job.completed': 'completed', 'job.failed': 'failed', 'job.cancelled': 'cancelled' };

/** What an application receives: identifiers and a status, never parameters nor links. */
export function webhookBody(event: OutboxEvent) {
  const status = FINAL[event.type] ?? (event.payload as { status?: string }).status;
  if (!status) return null;
  return JSON.stringify({
    eventId: event.id, type: event.type, occurredAt: event.occurredAt.toISOString(),
    jobId: event.jobId, applicationId: event.applicationId, status,
  });
}

/** Writes the delivery of an event, once, if its application wants it. */
export async function enqueueWebhook(prisma: PrismaClient, event: OutboxEvent) {
  const config = await prisma.webhookConfig.findUnique({
    where: { applicationId: event.applicationId }, include: { application: { select: { enabled: true } } },
  });
  if (!config?.enabled || !config.application.enabled) return;
  if (!(event.type in FINAL) && !(event.type === 'job.status_changed' && config.statusChanges)) return;
  const body = webhookBody(event);
  if (!body) return;
  await prisma.webhookDelivery.createMany({
    data: [{ eventId: event.id, applicationId: event.applicationId, jobId: event.jobId, type: event.type, body }],
    skipDuplicates: true,
  });
}

export type Outcome = { ok: true; statusCode: number } | { ok: false; statusCode?: number; error: string };
export type SendOptions = { named: Set<string>; timeoutMs?: number };

/** One POST. No redirect is followed, and the answer is read no further than its status. */
export function post(url: string, headers: Record<string, string>, body: string, options: SendOptions): Promise<Outcome> {
  // Checked again: the policy of the operator may have changed since the configuration.
  if (urlProblem(url, options.named)) return Promise.resolve({ ok: false, error: 'blocked_address' });
  const target = new URL(url);
  return new Promise((done) => {
    const signal = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS);
    const outgoing = (target.protocol === 'https:' ? httpsRequest : httpRequest)(target, {
      method: 'POST', signal, agent: false,
      headers: { ...headers, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) },
      lookup: guardedLookup(options.named),
    }, (answer) => {
      const statusCode = answer.statusCode ?? 0;
      answer.destroy();
      if (statusCode >= 200 && statusCode < 300) done({ ok: true, statusCode });
      else done({ ok: false, statusCode, error: statusCode >= 300 && statusCode < 400 ? 'redirect' : 'http_error' });
    });
    outgoing.on('error', (error: NodeJS.ErrnoException) => {
      // Codes only: a message can carry the address.
      if (error instanceof BlockedTarget) return done({ ok: false, error: 'blocked_address' });
      if (signal.aborted) return done({ ok: false, error: 'timeout' });
      const tls = /CERT|TLS|SSL|SIGNED/.test(error.code ?? '');
      done({ ok: false, error: tls ? 'tls' : 'network' });
    });
    outgoing.end(body);
  });
}

export function deliveryDelayMs(attempts: number, random = Math.random()) {
  return Math.round(Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (attempts - 1)) * (0.8 + 0.4 * random));
}

export type DeliveryOptions = SendOptions & { prisma: PrismaClient; key: SecretKey; maxAttempts?: number };

async function claim(prisma: PrismaClient) {
  return prisma.$transaction(async (tx) => {
    const due = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id"::text AS "id" FROM "webhook_deliveries"
      WHERE "status" = 'pending' AND "next_attempt_at" <= clock_timestamp()
      ORDER BY "next_attempt_at" LIMIT ${BATCH} FOR UPDATE SKIP LOCKED`;
    const claimed: WebhookDelivery[] = [];
    for (const { id } of due) {
      claimed.push(await tx.webhookDelivery.update({
        where: { id }, data: { attempts: { increment: 1 }, nextAttemptAt: new Date(Date.now() + CLAIM_MS) },
      }));
    }
    return claimed;
  });
}

async function send(options: DeliveryOptions, delivery: WebhookDelivery, config: WebhookConfig): Promise<Outcome> {
  let secret: string;
  try {
    secret = decryptSecret(options.key, config.encryptedSecret, context(delivery.applicationId));
  } catch {
    return { ok: false, error: 'secret_unreadable' };
  }
  const timestamp = Math.floor(Date.now() / 1000);
  return post(config.url, {
    'rh-event-id': delivery.eventId, 'rh-timestamp': String(timestamp), 'rh-signature': sign(secret, timestamp, delivery.body),
  }, delivery.body, options);
}

/** Sends what is due. Returns how many deliveries were taken. */
export async function deliverWebhooks(options: DeliveryOptions) {
  const { prisma, maxAttempts = MAX_DELIVERY_ATTEMPTS } = options;
  const claimed = await claim(prisma);
  await Promise.all(claimed.map(async (delivery) => {
    const config = await prisma.webhookConfig.findUnique({
      where: { applicationId: delivery.applicationId }, include: { application: { select: { enabled: true } } },
    });
    // The attempt number guards the row: a replay asked meanwhile is not overwritten.
    const where = { id: delivery.id, attempts: delivery.attempts, status: 'pending' as const };
    if (!config?.enabled || !config.application.enabled) {
      await prisma.webhookDelivery.updateMany({ where, data: { status: 'dead', lastError: 'disabled' } });
      return;
    }
    const started = Date.now();
    const outcome = await send(options, delivery, config);
    const result = { durationMs: Date.now() - started, lastStatusCode: outcome.statusCode ?? null };
    await prisma.webhookDelivery.updateMany({
      where,
      data: outcome.ok
        ? { ...result, status: 'delivered', deliveredAt: new Date(), lastError: null }
        : {
          ...result, lastError: outcome.error,
          ...(delivery.attempts >= maxAttempts
            ? { status: 'dead' as const }
            : { nextAttemptAt: new Date(Date.now() + deliveryDelayMs(delivery.attempts)) }),
        },
    });
  }));
  return claimed.length;
}

/** Sends periodically, never twice at once. The returned function stops it. */
export function startWebhooks(options: DeliveryOptions & { onError: (error: unknown) => void; everyMs?: number }) {
  let running: Promise<unknown> | null = null;
  const timer = setInterval(() => {
    running ??= deliverWebhooks(options).catch(options.onError).finally(() => { running = null; });
  }, options.everyMs ?? 1000);
  return async () => {
    clearInterval(timer);
    await running;
  };
}
