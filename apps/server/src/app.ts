import Fastify from 'fastify';

export function createApp(checkReady: () => Promise<void>, logger = false, trustProxy: string[] = []) {
  // Forwarded addresses are believed only from the listed proxies.
  const app = Fastify({ logger, trustProxy: trustProxy.length > 0 ? trustProxy : false });
  app.get('/health', async () => ({ status: 'alive' }));
  app.get('/ready', async (_request, reply) => {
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
