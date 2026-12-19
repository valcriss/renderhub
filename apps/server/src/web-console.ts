import { existsSync } from 'node:fs';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

// Scripts, styles and calls go to this server only, and nothing may frame the
// console. Previews of files may also come from the object storage.
const policy = (media: string[]) => [
  "default-src 'self'", ["img-src 'self' data:", ...media].join(' '), ["media-src 'self'", ...media].join(' '), "object-src 'none'", "base-uri 'none'",
  "form-action 'self'", "frame-ancestors 'none'",
].join('; ');


/** Serves the built console, if it was built. The API keeps its own routes. */
export async function webConsole(app: FastifyInstance, root: string, media: string[] = []) {
  if (!existsSync(root)) return false;
  const header = policy(media);
  await app.register(async (scope) => {
    await scope.register(fastifyStatic, {
      root,
      cacheControl: false,
      setHeaders: (reply, path) => {
        reply.header('content-security-policy', header);
        reply.header('x-content-type-options', 'nosniff');
        reply.header('referrer-policy', 'no-referrer');
        // Asset names carry a hash of their content; the page that names them does not.
        reply.header('cache-control', path.endsWith('.html') ? 'no-store' : 'public, max-age=31536000, immutable');
      },
    });
  });
  return true;
}
