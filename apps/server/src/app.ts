import Fastify from 'fastify';

export function createApp(checkReady: () => Promise<void>, logger = false) {
  const app = Fastify({ logger });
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
