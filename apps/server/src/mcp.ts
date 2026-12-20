// The MCP server (RH-37): Streamable HTTP, stateless, for one application at a time.
// Its tools go through the very routes of the REST API, so both have the same
// validation, ownership rules and answers. No administration is exposed.
import type { PrismaClient } from '@prisma/client';
import Fastify, { type FastifyPluginAsync, type InjectOptions } from 'fastify';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { authenticateApiKey } from './client-api.js';
import { clientAssets } from './client-assets.js';
import { clientJobs } from './client-jobs.js';
import { clientOperations } from './client-operations.js';
import { assetView, storeBuffer, UploadRejected, type AssetStorage } from './assets.js';
import { ACCEPTED_TYPES, looksLike } from './media-types.js';
import type { OAuth } from './oauth.js';
import type { ReadObject } from './operations.js';
import { problem, problemErrorHandler } from './problem.js';
import { OFFLINE_AFTER_MS } from './queue.js';
import { PRODUCT_VERSION } from './version.js';

export type McpOptions = {
  prisma: PrismaClient; oauth: OAuth | null; storage: AssetStorage; maxBytes: number; read?: ReadObject;
};

const INSTRUCTIONS = [
  'RenderHub runs media generation jobs on a personal computer that may be switched off for days.',
  'Find an operation with list_operations, read its contract with get_operation, then call submit_job.',
  'submit_job returns at once with a job id: keep it and come back later with get_job. Do not wait in a loop.',
  'To give a file to a job: import_asset, send the bytes over HTTPS as instructed, then complete_asset_import.',
  'If direct HTTPS uploads are unavailable, use import_asset_inline for small files with known base64 bytes.',
].join(' ');

const id = z.string().uuid();
const cursor = z.string().max(128).optional();
const limit = z.number().int().min(1).max(100).optional();
const key = z.string().regex(/^[\x21-\x7e]{1,255}$/);
const reads = { readOnlyHint: true, openWorldHint: false };
const writes = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const destroys = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

const text = (value: unknown, isError = false) =>
  ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }], ...(isError && { isError }) });

const query = (values: Record<string, string | number | undefined>) => {
  const given = Object.entries(values).filter(([, value]) => value !== undefined).map(([name, value]) => [name, String(value)]);
  return given.length > 0 ? `?${new URLSearchParams(given)}` : '';
};

export const mcpRoutes: FastifyPluginAsync<McpOptions> = async (app, { prisma, oauth, storage, maxBytes, read }) => {
  // The client routes, on an instance that never listens: only the tools below can
  // call it, and they alone say for which application.
  const inner = Fastify({ loggerInstance: app.log, disableRequestLogging: true });
  inner.decorateRequest('client', null);
  inner.setErrorHandler(problemErrorHandler);
  inner.addHook('onRequest', async (request) => {
    request.client = { applicationId: String(request.headers['x-renderhub-application']) };
  });
  await inner.register(clientOperations, { prisma });
  await inner.register(clientJobs, { prisma, ...(read && { read }) });
  await inner.register(clientAssets, { prisma, storage, maxBytes });
  await inner.ready();
  app.addHook('onClose', async () => inner.close());

  function serverFor(applicationId: string) {
    const server = new McpServer({ name: 'renderhub', version: PRODUCT_VERSION }, { instructions: INSTRUCTIONS });

    async function call(method: 'GET' | 'POST' | 'DELETE', url: string, extra: Pick<InjectOptions, 'payload' | 'headers'> = {}) {
      const answer = await inner.inject({
        method, url,
        headers: { ...extra.headers, 'x-renderhub-application': applicationId },
        ...(extra.payload !== undefined && { payload: extra.payload }),
      });
      return { failed: answer.statusCode >= 400, body: answer.body ? answer.json() as Record<string, unknown> : null };
    }
    const forward = async (...request: Parameters<typeof call>) => {
      const { failed, body } = await call(...request);
      return text(body, failed);
    };

    server.registerTool('list_providers', {
      description: 'Lists the providers that have published operations.', inputSchema: {}, annotations: reads,
    }, async () => {
      const found = await prisma.operation.findMany({
        where: { enabled: true, versions: { some: { status: 'published' } } },
        distinct: ['providerId'], select: { providerId: true }, orderBy: { providerId: 'asc' },
      });
      return text({ items: found.map((entry) => entry.providerId) });
    });

    server.registerTool('list_operations', {
      description: 'Lists the operations that can be submitted, with their parameters and inputs.',
      inputSchema: { providerId: z.string().max(128).optional(), cursor, limit }, annotations: reads,
    }, ({ providerId, cursor: after, limit: size }) => forward('GET', `/operations${query({ providerId, cursor: after, limit: size })}`));

    server.registerTool('get_operation', {
      description: 'Reads the contract of one operation.',
      inputSchema: { operationId: z.string().max(128), version: z.string().max(64).optional() }, annotations: reads,
    }, ({ operationId, version }) => forward('GET', `/operations/${encodeURIComponent(operationId)}${query({ version })}`));

    server.registerTool('list_workers', {
      description: 'Says whether a computer can currently take jobs, and for which operations.', inputSchema: {}, annotations: reads,
    }, async () => {
      const online = await prisma.worker.findMany({
        where: { lastSeenAt: { gt: new Date(Date.now() - OFFLINE_AFTER_MS) } }, select: { ready: true, readyOperations: true },
      });
      const ready = online.filter((worker) => worker.ready);
      const published = await prisma.operationVersion.findMany({
        where: { status: 'published', operation: { enabled: true } }, select: { operationId: true, version: true },
      });
      const supported = new Set(ready.flatMap((worker) => worker.readyOperations));
      return text({
        online: online.length, ready: ready.length,
        operations: published.map((entry) => `${entry.operationId}@${entry.version}`).filter((name) => supported.has(name)).sort(),
      });
    });

    server.registerTool('submit_job', {
      description: 'Queues a job and returns its id at once. Repeating the same idempotencyKey returns the same job.',
      inputSchema: {
        operationId: z.string().min(1).max(128),
        version: z.string().max(64).optional(),
        parameters: z.record(z.string(), z.unknown()),
        inputs: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional()
          .describe('Asset ids, by input name of the operation'),
        externalId: z.string().max(255).optional(),
        idempotencyKey: key.describe('Choose a new one for each new request'),
      },
      annotations: { ...writes, idempotentHint: true },
    }, ({ idempotencyKey, ...job }) => forward('POST', '/jobs', { payload: job, headers: { 'idempotency-key': idempotencyKey } }));

    server.registerTool('get_job', {
      description: 'Reads the state of a job, and its outputs once completed.', inputSchema: { jobId: id }, annotations: reads,
    }, ({ jobId }) => forward('GET', `/jobs/${jobId}`));

    server.registerTool('list_jobs', {
      description: 'Lists the jobs of this application, newest first.',
      inputSchema: { cursor, limit, status: z.string().max(16).optional() }, annotations: reads,
    }, ({ cursor: after, limit: size, status }) => forward('GET', `/jobs${query({ cursor: after, limit: size, status })}`));

    server.registerTool('cancel_job', {
      description: 'Cancels a job that has not finished.', inputSchema: { jobId: id }, annotations: destroys,
    }, ({ jobId }) => forward('POST', `/jobs/${jobId}/cancel`));

    server.registerTool('retry_job', {
      description: 'Submits a new job with the request of a finished one.',
      inputSchema: { jobId: id, idempotencyKey: key.optional() }, annotations: writes,
    }, ({ jobId, idempotencyKey }) => forward('POST', `/jobs/${jobId}/retry`,
      idempotencyKey ? { headers: { 'idempotency-key': idempotencyKey } } : {}));

    server.registerTool('list_assets', {
      description: 'Lists the files of this application, newest first.',
      inputSchema: { cursor, limit, contentType: z.string().max(127).optional(), originJobId: id.optional() }, annotations: reads,
    }, ({ cursor: after, limit: size, contentType, originJobId }) =>
      forward('GET', `/assets${query({ cursor: after, limit: size, contentType, originJobId })}`));

    server.registerTool('get_asset', {
      description: 'Reads one file and, when it is ready, a temporary HTTPS link to download it.',
      inputSchema: { assetId: id }, annotations: reads,
    }, async ({ assetId }) => {
      const asset = await call('GET', `/assets/${assetId}`);
      if (asset.failed) return text(asset.body, true);
      const link = await call('GET', `/assets/${assetId}/download`);
      return text({ ...asset.body, ...(!link.failed && { download: link.body }) });
    });

    server.registerTool('import_asset', {
      description: 'Declares a file to import and returns how to send its bytes over HTTPS. Then call complete_asset_import.',
      inputSchema: {
        name: z.string().min(1).max(255), contentType: z.string().max(127), sizeBytes: z.number().int().min(1),
        sha256: z.string().regex(/^[a-f0-9]{64}$/).describe('SHA-256 of the file, in hexadecimal'),
      },
      annotations: writes,
    }, (file) => forward('POST', '/assets/uploads', { payload: file }));

    // Keep the entire encoded request below the 256 KiB transport limit.
    const inlineLimit = Math.min(maxBytes, 128 * 1024);
    server.registerTool('import_asset_inline', {
      description: `Import one file up to ${inlineLimit} bytes in this call. Use exact standard padded base64, no data URL. Returns a ready asset id without a separate upload or completion. Never guess file bytes.`,
      inputSchema: {
        name: z.string().min(1).max(255), contentType: z.enum(ACCEPTED_TYPES as [string, ...string[]]),
        dataBase64: z.string().min(4).max(4 * Math.ceil(inlineLimit / 3)),
      },
      annotations: writes,
    }, async ({ name, contentType, dataBase64 }) => {
      const content = Buffer.from(dataBase64, 'base64');
      if (!name.isWellFormed() || /\p{Cc}/u.test(name) || content.length > inlineLimit
          || content.toString('base64') !== dataBase64 || !looksLike(contentType, content.subarray(0, 4096))) {
        return text({ code: 'invalid_asset' }, true);
      }
      try {
        const asset = await storeBuffer(prisma, storage, applicationId, name, contentType, content);
        return asset ? text(assetView(asset)) : text({ code: 'upload_missing' }, true);
      } catch (error) {
        return text({ code: error instanceof UploadRejected ? error.code : 'storage_unavailable' }, true);
      }
    });

    server.registerTool('complete_asset_import', {
      description: 'Checks the bytes that were sent and makes the file usable.',
      inputSchema: { uploadId: id }, annotations: { ...writes, idempotentHint: true },
    }, ({ uploadId }) => forward('POST', `/assets/uploads/${uploadId}/complete`));

    server.registerTool('delete_asset', {
      description: 'Deletes a file for good. Refused while a job uses it.', inputSchema: { assetId: id }, annotations: destroys,
    }, async ({ assetId }) => {
      const { failed, body } = await call('DELETE', `/assets/${assetId}`);
      return failed ? text(body, true) : text({ deleted: assetId });
    });

    server.registerTool('get_queue_status', {
      description: 'Says whether the queue moves, and where the waiting jobs of this application stand.',
      inputSchema: {}, annotations: reads,
    }, async () => {
      const queue = await call('GET', '/queue');
      const waiting = await call('GET', '/jobs?status=queued&limit=100');
      if (queue.failed || waiting.failed) return text(queue.failed ? queue.body : waiting.body, true);
      return text({ ...queue.body, jobs: waiting.body!.items });
    });

    return server;
  }

  app.decorateRequest('client', null);
  app.setErrorHandler(problemErrorHandler);
  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/mcp',
    bodyLimit: 256 * 1024,
    // Checked before the body is read.
    onRequest: async (request, reply) => {
      reply.header('cache-control', 'no-store');
      // A browser page of another site must not reach a local or public server.
      if (request.headers.origin && request.headers.origin !== oauth?.origin) {
        return problem(request, reply, 403, 'forbidden_origin', 'Origin not allowed');
      }
      const [scheme, credential, ...rest] = (request.headers.authorization ?? '').split(' ');
      const bearer = scheme?.toLowerCase() === 'bearer' && rest.length === 0 ? credential : undefined;
      const found = bearer
        ? await authenticateApiKey(prisma, bearer) ?? await oauth?.authenticate(bearer, oauth.resources.mcp) ?? null
        : null;
      if (!found) {
        reply.header('www-authenticate', oauth ? oauth.challenge('/mcp') : 'Bearer');
        return problem(request, reply, 401, 'unauthenticated', 'Authentication required');
      }
      request.client = { applicationId: found.applicationId };
    },
    handler: async (request, reply) => {
      // Stateless: no stream to open with GET, no session to end with DELETE.
      if (request.method !== 'POST') {
        reply.header('allow', 'POST');
        return problem(request, reply, 405, 'method_not_allowed', 'Only POST is supported');
      }
      const server = serverFor(request.client!.applicationId);
      const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
      reply.hijack();
      reply.raw.setHeader('cache-control', 'no-store');
      reply.raw.once('close', () => void server.close());
      try {
        await server.connect(transport as Parameters<typeof server.connect>[0]);
        await transport.handleRequest(request.raw, reply.raw, request.body);
      } catch (error) {
        request.log.error({ err: error }, 'mcp request failed');
        if (!reply.raw.headersSent) reply.raw.writeHead(500).end();
      }
    },
  });
};
