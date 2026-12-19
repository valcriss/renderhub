// The signed versions of the agent and their deployment to chosen workers.
import { createHash } from 'node:crypto';
import { HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { acceptFiles, CONSOLE_MAX_BYTES } from './admin-assets.js';
import type { JobFiles } from './admin-jobs.js';
import { OPEN_UPDATES, PROGRAMS, readManifest, releaseKey } from './agent-releases.js';
import { auditAdmin } from './audit.js';
import { problem } from './problem.js';
import { PRODUCT_VERSION } from './version.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const version = { type: 'string', maxLength: 64, pattern: '^[0-9]+\\.[0-9]+\\.[0-9]+$' } as const;
const notFound = (request: FastifyRequest, reply: FastifyReply) => problem(request, reply, 404, 'not_found', 'Not found');
const conflict = (request: FastifyRequest, reply: FastifyReply, code: string, title: string) =>
  problem(request, reply, 409, code, title);

/** Must be registered inside the administration scope, which authenticates every route. */
export const adminReleases: FastifyPluginAsync<{ prisma: PrismaClient; files: JobFiles }> = async (app, { prisma, files }) => {
  acceptFiles(app);

  app.get('/releases', async () => ({
    serverVersion: PRODUCT_VERSION,
    items: (await prisma.agentRelease.findMany({ orderBy: { createdAt: 'desc' }, take: 50 }))
      .map(({ version, complete, createdAt }) => ({ version, complete, createdAt: createdAt.toISOString() })),
  }));

  app.post<{ Body: { manifest: string; signature: string } }>('/releases', {
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['manifest', 'signature'],
        properties: { manifest: { type: 'string', maxLength: 4096 }, signature: { type: 'string', pattern: '^[0-9a-f]{128}$' } },
      },
    },
  }, async (request, reply) => {
    const { manifest, signature } = request.body;
    const read = readManifest(manifest);
    if (!read) return problem(request, reply, 422, 'invalid_release', 'This is not the description of an agent release');
    const existing = await prisma.agentRelease.findUnique({ where: { version: read.version } });
    // An incomplete import can be started again; a published version never changes.
    if (existing?.complete) return conflict(request, reply, 'version_exists', 'This version is already imported');
    await prisma.$transaction(async (tx) => {
      await tx.agentRelease.upsert({
        where: { version: read.version }, create: { version: read.version, manifest, signature }, update: { manifest, signature },
      });
      await auditAdmin(tx, 'release.created', request, read.version);
    });
    return reply.code(201).send({ version: read.version, complete: false });
  });

  app.post<{ Params: { version: string; name: string } }>('/releases/:version/files/:name', {
    bodyLimit: CONSOLE_MAX_BYTES,
    schema: { params: { type: 'object', properties: { version, name: { type: 'string', enum: PROGRAMS } } } },
  }, async (request, reply) => {
    const release = await prisma.agentRelease.findUnique({ where: { version: request.params.version } });
    if (!release) return notFound(request, reply);
    if (release.complete) return conflict(request, reply, 'version_exists', 'This version is already imported');
    const { storage } = files;
    if (!storage) return problem(request, reply, 503, 'storage_unavailable', 'File storage is not configured');
    const expected = readManifest(release.manifest)!.files.find((file) => file.name === request.params.name)!;
    const content = request.body;
    if (!Buffer.isBuffer(content) || content.length !== expected.size
      || createHash('sha256').update(content).digest('hex') !== expected.sha256) {
      return problem(request, reply, 422, 'file_mismatch', 'The file differs from the one of the release');
    }
    await storage.s3.send(new PutObjectCommand({
      Bucket: storage.bucket, Key: releaseKey(release.version, expected.name), Body: content,
    }));
    return reply.code(204).send();
  });

  // Called once both programs are sent: they are read back from the storage.
  app.post<{ Params: { version: string } }>('/releases/:version/complete', {
    schema: { params: { type: 'object', properties: { version } } },
  }, async (request, reply) => {
    const release = await prisma.agentRelease.findUnique({ where: { version: request.params.version } });
    if (!release) return notFound(request, reply);
    const { storage } = files;
    if (!storage) return problem(request, reply, 503, 'storage_unavailable', 'File storage is not configured');
    for (const file of readManifest(release.manifest)!.files) {
      const stored = await storage.s3.send(new HeadObjectCommand({
        Bucket: storage.bucket, Key: releaseKey(release.version, file.name),
      })).catch(() => null);
      if (stored?.ContentLength !== file.size) return conflict(request, reply, 'incomplete_release', 'A file of the release is missing');
    }
    await prisma.$transaction(async (tx) => {
      await tx.agentRelease.update({ where: { version: release.version }, data: { complete: true } });
      await auditAdmin(tx, 'release.completed', request, release.version);
    });
    return reply.code(204).send();
  });

  app.get('/deployments', async () => ({
    items: (await prisma.agentDeployment.findMany({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100, include: { worker: { select: { label: true } } },
    })).map(({ worker, createdAt, updatedAt, ...deployment }) =>
      ({ ...deployment, worker: worker.label, createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString() })),
  }));

  app.post<{ Body: { version: string; workerId: string } }>('/deployments', {
    schema: {
      body: { type: 'object', additionalProperties: false, required: ['version', 'workerId'], properties: { version, workerId: uuid } },
    },
  }, async (request, reply) => {
    const { workerId, version: target } = request.body;
    // An agent of another version would receive no job: only the server's is deployable.
    if (target !== PRODUCT_VERSION) {
      return problem(request, reply, 422, 'version_not_server', 'Only the version of the server can be deployed');
    }
    const release = await prisma.agentRelease.findUnique({ where: { version: target } });
    if (!release?.complete) return problem(request, reply, 422, 'release_not_ready', 'This version is not fully imported');
    const worker = await prisma.worker.findUnique({ where: { id: workerId } });
    if (!worker || worker.kind !== 'agent') return notFound(request, reply);
    if (worker.version === target) return conflict(request, reply, 'already_current', 'This worker already runs that version');
    try {
      const created = await prisma.$transaction(async (tx) => {
        const deployment = await tx.agentDeployment.create({ data: { workerId, version: target } });
        await auditAdmin(tx, 'deployment.created', request, deployment.id);
        return deployment;
      });
      return reply.code(201).send({ id: created.id, status: created.status });
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'P2002') throw error;
      return conflict(request, reply, 'update_in_progress', 'This worker already has an update in progress');
    }
  });

  // Also frees a worker whose update never reports: it takes jobs again.
  app.delete<{ Params: { deploymentId: string } }>('/deployments/:deploymentId', {
    schema: { params: { type: 'object', properties: { deploymentId: uuid } } },
  }, async (request, reply) => {
    const { deploymentId } = request.params;
    const found = await prisma.$transaction(async (tx) => {
      const { count } = await tx.agentDeployment.updateMany({
        where: { id: deploymentId, status: { in: OPEN_UPDATES } }, data: { status: 'cancelled' },
      });
      if (count) await auditAdmin(tx, 'deployment.cancelled', request, deploymentId);
      return count > 0;
    });
    return found ? reply.code(204).send() : notFound(request, reply);
  });
};
