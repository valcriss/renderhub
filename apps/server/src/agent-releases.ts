// The update of agents: which version a worker must take, and how far it got.
// The server does not hold the trust: the agent verifies the signature itself.
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { AssetStorage } from './assets.js';
import { PRODUCT_VERSION } from './version.js';

export const PROGRAMS = ['renderhub-agent.exe', 'renderhub-agentw.exe'] as const;
export const OPEN_UPDATES = ['pending', 'downloading', 'installing'];
const LINK_SECONDS = 900;

export const releaseKey = (version: string, name: string) => `releases/${version}/${name}`;

export type ReleaseFile = { name: (typeof PROGRAMS)[number]; size: number; sha256: string };

/** The signed description, as far as the server needs it. Null if it is not one. */
export function readManifest(text: string): { version: string; files: ReleaseFile[] } | null {
  try {
    const { version, platform, files } = JSON.parse(text) as { version?: unknown; platform?: unknown; files?: unknown };
    if (platform !== 'windows-x86_64' || typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) return null;
    if (!Array.isArray(files) || files.length !== PROGRAMS.length) return null;
    const found = PROGRAMS.map((name) => (files as ReleaseFile[]).find((file) => file?.name === name));
    const valid = found.every((file) => file && Number.isSafeInteger(file.size) && file.size > 0 && /^[0-9a-f]{64}$/.test(file.sha256));
    return valid ? { version, files: found as ReleaseFile[] } : null;
  } catch {
    return null;
  }
}

export type UpdateReport = { deploymentId: string; state: 'downloading' | 'installing' | 'rolled_back' | 'failed'; error?: string };

/**
 * Records what a synchronisation says of the update of a worker, and returns what
 * it must install, if anything.
 */
export async function syncUpdate(
  prisma: PrismaClient, storage: AssetStorage, workerId: string, version: string, report: UpdateReport | undefined,
) {
  const open: Prisma.AgentDeploymentWhereInput = { workerId, status: { in: OPEN_UPDATES } };
  // One version for all: what was asked for a former version of the server is dropped.
  await prisma.agentDeployment.updateMany({
    where: { ...open, version: { not: PRODUCT_VERSION } }, data: { status: 'cancelled', errorCode: 'VERSION_SUPERSEDED' },
  });
  // The version the agent runs is what proves an update, not what it says about it.
  await prisma.agentDeployment.updateMany({ where: { ...open, version }, data: { status: 'succeeded', errorCode: null } });
  if (report) {
    // A new version connects, so it counts as installed, before its check ends: it can still be undone.
    const from = report.state === 'rolled_back' ? [...OPEN_UPDATES, 'succeeded'] : OPEN_UPDATES;
    await prisma.agentDeployment.updateMany({
      where: { id: report.deploymentId, workerId, status: { in: from } },
      data: { status: report.state, errorCode: report.error ?? null },
    });
  }
  const wanted = await prisma.agentDeployment.findFirst({ where: open, include: { release: true } });
  const signer = storage.signer;
  if (!wanted || !signer) return null;
  return {
    deploymentId: wanted.id,
    version: wanted.version,
    manifest: wanted.release.manifest,
    signature: wanted.release.signature,
    files: await Promise.all(PROGRAMS.map(async (name) => ({
      name,
      url: await getSignedUrl(signer, new GetObjectCommand({ Bucket: storage.bucket, Key: releaseKey(wanted.version, name) }),
        { expiresIn: LINK_SECONDS }),
    }))),
  };
}
