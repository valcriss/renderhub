// The voice profiles of every application, managed by the administrator.
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { JobFiles } from './admin-jobs.js';
import { auditAdmin } from './audit.js';
import { describeJobs, submitJob } from './jobs.js';
import { SPEECH_PROVIDERS } from './operation-contract.js';
import { RequestRejected } from './operations.js';
import { problem } from './problem.js';
import { createVoice, disableVoice, VoiceRejected, type NewVoice } from './voices.js';

export const SAMPLE_TEXT = 'Bonjour. Ceci est un échantillon de cette voix : vous mettez de côté 150 € par mois, soit près de 8 % de vos revenus.';
const SAMPLE_ID = 'voice-sample:';
const uuid = { type: 'string', format: 'uuid' } as const;
const params = { type: 'object', properties: { voiceId: uuid } } as const;
const line = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength, pattern: '\\S' }) as const;
const notFound = (request: FastifyRequest, reply: FastifyReply) => problem(request, reply, 404, 'not_found', 'Not found');
type Voice = { Params: { voiceId: string } };

/** Must be registered inside the administration scope, which authenticates every route. */
export const adminVoices: FastifyPluginAsync<{ prisma: PrismaClient; files: JobFiles }> = async (app, { prisma, files }) => {
  app.get('/voice-profiles', async () => {
    const profiles = await prisma.voiceProfile.findMany({
      include: { application: { select: { name: true } } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200,
    });
    // The latest sample of each profile, with its audio once there is one.
    const samples = await prisma.job.findMany({
      where: { externalId: { in: profiles.map((profile) => SAMPLE_ID + profile.id) } },
      include: { outputs: { where: { asset: { state: 'ready' } } } }, orderBy: { sequence: 'desc' },
    });
    return {
      items: profiles.map((profile) => {
        const sample = samples.find((job) => job.externalId === SAMPLE_ID + profile.id && job.applicationId === profile.applicationId);
        return {
          id: profile.id, applicationId: profile.applicationId, application: profile.application.name,
          name: profile.name, language: profile.language, referenceAssetId: profile.referenceAssetId,
          referenceText: profile.referenceText, consentBy: profile.consentBy,
          createdAt: profile.createdAt.toISOString(), disabledAt: profile.disabledAt?.toISOString() ?? null,
          sample: sample ? { jobId: sample.id, state: sample.state, assetId: sample.outputs[0]?.assetId ?? null } : null,
        };
      }),
    };
  });

  app.post<{ Body: NewVoice & { consent: true } }>('/voice-profiles', {
    bodyLimit: 16 * 1024,
    schema: {
      body: {
        type: 'object', additionalProperties: false,
        required: ['applicationId', 'name', 'language', 'referenceAssetId', 'referenceText', 'consentBy', 'consent'],
        properties: {
          applicationId: uuid, name: line(128), language: { type: 'string', enum: ['fr'] }, referenceAssetId: uuid,
          referenceText: line(1000), consentBy: line(255), consent: { type: 'boolean', const: true },
        },
      },
    },
  }, async (request, reply) => {
    const { applicationId, name, language, referenceAssetId, referenceText, consentBy } = request.body;
    const voice = { applicationId, name, language, referenceAssetId, referenceText, consentBy };
    if (!await prisma.application.findUnique({ where: { id: voice.applicationId }, select: { id: true } })) return notFound(request, reply);
    try {
      const profile = await createVoice(prisma, voice, (tx, id) => auditAdmin(tx, 'voice_profile.created', request, id));
      return reply.code(201).send({ id: profile.id });
    } catch (error) {
      if (!(error instanceof VoiceRejected)) throw error;
      return problem(request, reply, error.code === 'name_taken' ? 409 : 422, error.code, error.message);
    }
  });

  app.post<Voice>('/voice-profiles/:voiceId/disable', { schema: { params } }, async (request, reply) => {
    const disabled = await disableVoice(prisma, request.params.voiceId,
      (tx) => auditAdmin(tx, 'voice_profile.disabled', request, request.params.voiceId));
    return disabled ? reply.code(204).send() : notFound(request, reply);
  });

  // A job of the application of the profile, through the same queue as any other.
  app.post<Voice>('/voice-profiles/:voiceId/sample', { schema: { params } }, async (request, reply) => {
    const profile = await prisma.voiceProfile.findUnique({ where: { id: request.params.voiceId }, include: { application: true } });
    if (!profile) return notFound(request, reply);
    if (!profile.application.enabled) return problem(request, reply, 409, 'application_disabled', 'This application is disabled');
    const available = await prisma.operation.findMany({
      where: { providerId: { in: SPEECH_PROVIDERS }, enabled: true, defaultVersion: { not: null } }, orderBy: { id: 'asc' },
    });
    const operation = SPEECH_PROVIDERS.map((id) => available.find((op) => op.providerId === id)).find(Boolean);
    if (!operation) return problem(request, reply, 409, 'operation_unavailable', 'No speech operation is published with a default version');
    try {
      const job = await submitJob(prisma, profile.applicationId, {
        operationId: operation.id, externalId: SAMPLE_ID + profile.id,
        parameters: { text: SAMPLE_TEXT, voiceProfileId: profile.id },
      }, randomUUID(), files.read);
      await auditAdmin(prisma, 'voice_profile.sample_requested', request, profile.id);
      return reply.code(202).send((await describeJobs(prisma, [job]))[0]);
    } catch (error) {
      if (error instanceof RequestRejected) return problem(request, reply, 422, error.code, error.message, error.fieldErrors);
      throw error;
    }
  });
};
