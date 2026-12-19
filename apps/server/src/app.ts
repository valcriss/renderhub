import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyServerOptions } from 'fastify';

export function createApp(checkReady: () => Promise<void>, logger: FastifyServerOptions['logger'] = false, trustProxy: string[] = []) {
  // Request ids stay unique across restarts, so that a problem answer finds its line.
  // Forwarded addresses are believed only from the listed proxies.
  const app = Fastify({ logger, genReqId: () => randomUUID(), trustProxy: trustProxy.length > 0 ? trustProxy : false });
  // Asked every few seconds: only their failures are worth a line.
  app.get('/health', { logLevel: 'warn' }, async () => ({ status: 'alive' }));
  app.get('/ready', { logLevel: 'warn' }, async (_request, reply) => {
    try {
      await checkReady();
      return { status: 'ready' };
    } catch {
      reply.code(503);
      return { status: 'unavailable' };
    }
  });
  return app;
}
