// Server logs: structured lines on standard output, rotated by the container
// runtime, without secrets. The journal of jobs lives in the database.
import type { PrismaClient } from '@prisma/client';
import type { FastifyBaseLogger, FastifyServerOptions } from 'fastify';

// Each pattern keeps what names the secret and drops its value.
const SECRETS: [RegExp, string][] = [
  [/(X-Amz-(?:Signature|Credential|Security-Token)=)[^&\s"']+/gi, '$1[redacted]'],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[redacted]'],
  // API keys, worker credentials, enrollment tokens and webhook secrets.
  [/\b(rh[a-z]_|whsec_)[A-Za-z0-9_-]{8,}/g, '$1[redacted]'],
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, '$1[redacted]@'],
  [/((?:password|passwordHash|secret|secretHash|token|leaseToken|authorization|cookie)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi, '$1[redacted]'],
];

export const redact = (text: string) => SECRETS.reduce((result, [pattern, kept]) => result.replace(pattern, kept), text);

/** A query string can carry a signature or a file name: only the path is kept. */
const path = (url: string) => url.split('?')[0]!;

const safeError = (error: unknown) => {
  const { name, code, message, stack } = (error ?? {}) as { name?: string; code?: unknown; message?: string; stack?: string };
  return { type: name ?? 'Error', code, message: redact(message ?? String(error)), stack: redact(stack ?? '') };
};

export function loggerOptions(level = process.env.LOG_LEVEL || 'info', stream?: { write(line: string): void }) {
  const options = {
    level,
    ...(stream && { stream }),
    serializers: {
      req: (request: { method?: string; url?: string; ip?: string }) =>
        ({ method: request.method, url: path(request.url ?? ''), remoteAddress: request.ip }),
      err: safeError,
    },
    hooks: {
      // The text of a line too: some messages quote an address.
      logMethod(this: unknown, args: unknown[], method: (...values: unknown[]) => void) {
        method.apply(this, args.map((arg) => (typeof arg === 'string' ? redact(arg.replace(/\?[^\s"']*/g, '')) : arg)));
      },
    },
  };
  // Fastify's types refuse an absent method under exactOptionalPropertyTypes.
  return options as Exclude<FastifyServerOptions['logger'], boolean | undefined>;
}

/** A failure of a background task: one line with its cause, one entry without it. */
export function recordFailure(prisma: PrismaClient, log: FastifyBaseLogger, code: string, error: unknown) {
  log.error({ err: error }, code);
  // The database may be what failed: the line above is then all there is.
  return prisma.logEntry.create({ data: { level: 'error', source: 'server', code } }).catch(() => {});
}

export const DEFAULT_LOG_RETENTION_DAYS = 30;

export function retentionDays(value: string | undefined) {
  const days = Number(value || DEFAULT_LOG_RETENTION_DAYS);
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error('Invalid LOG_RETENTION_DAYS');
  return days;
}

/** Forgets journal entries older than the retention. The audit of administrators is kept. */
export const purgeLogs = (prisma: PrismaClient, days: number) =>
  prisma.logEntry.deleteMany({ where: { at: { lt: new Date(Date.now() - days * 24 * 3600_000) } } });
