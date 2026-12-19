// Voice profiles (RH-28): a recording of a person who agreed to have their voice cloned.
import type { Prisma, PrismaClient, VoiceProfile } from '@prisma/client';
import { requestCancel } from './jobs.js';
import { findOwnedAsset } from './ownership.js';
import { lockQueue } from './queue.js';

export const REFERENCE_TYPES = ['audio/wav', 'audio/mpeg', 'audio/flac', 'audio/ogg'];
export const MAX_REFERENCE_BYTES = 20 * 1024 ** 2;

export type NewVoice = {
  applicationId: string; name: string; language: string; referenceAssetId: string; referenceText: string; consentBy: string;
};

export class VoiceRejected extends Error {
  constructor(readonly code: 'reference_unavailable' | 'name_taken', title: string) {
    super(title);
  }
}

/** What an application sees of its own profiles: never the recording nor its transcript. */
export const clientVoice = ({ id, name, language, createdAt }: VoiceProfile) => ({ id, name, language, createdAt: createdAt.toISOString() });

export async function createVoice(prisma: PrismaClient, voice: NewVoice, record: (tx: Prisma.TransactionClient, id: string) => Promise<unknown>) {
  const unavailable = () => new VoiceRejected('reference_unavailable',
    'The recording must be a ready WAV, MP3, FLAC or Ogg file of this application, of 20 MiB at most');
  if (!await findOwnedAsset(prisma, voice.applicationId, voice.referenceAssetId)) throw unavailable();
  try {
    return await prisma.$transaction(async (tx) => {
      // A concurrent deletion of the recording waits, then sees the profile.
      await tx.$queryRaw`SELECT 1 FROM "assets" WHERE "id" = ${voice.referenceAssetId}::uuid FOR SHARE`;
      const asset = await findOwnedAsset(tx, voice.applicationId, voice.referenceAssetId);
      if (asset?.state !== 'ready' || !REFERENCE_TYPES.includes(asset.contentType) || asset.sizeBytes > BigInt(MAX_REFERENCE_BYTES)) {
        throw unavailable();
      }
      const profile = await tx.voiceProfile.create({ data: voice });
      await record(tx, profile.id);
      return profile;
    });
  } catch (error) {
    if ((error as { code?: unknown }).code === 'P2002') throw new VoiceRejected('name_taken', 'This application already has a voice of that name');
    throw error;
  }
}

/** Consent withdrawn or profile retired: nothing new is said with this voice. */
export function disableVoice(prisma: PrismaClient, id: string, record: (tx: Prisma.TransactionClient) => Promise<unknown>) {
  return prisma.$transaction(async (tx) => {
    await lockQueue(tx);
    // Waits for the submissions that hold the profile: their jobs are seen below.
    await tx.$queryRaw`SELECT 1 FROM "voice_profiles" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const profile = await tx.voiceProfile.findUnique({ where: { id } });
    if (!profile) return null;
    if (profile.disabledAt) return profile;
    await record(tx);
    const disabled = await tx.voiceProfile.update({ where: { id }, data: { disabledAt: new Date() } });
    const open = await tx.job.findMany({
      where: {
        applicationId: profile.applicationId, state: { notIn: ['completed', 'failed', 'cancelled'] }, cancelRequested: false,
        parameters: { path: ['voiceProfileId'], equals: id },
      },
      orderBy: { sequence: 'asc' },
    });
    for (const job of open) await requestCancel(tx, job);
    return disabled;
  });
}
