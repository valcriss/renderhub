import type { Prisma } from '@prisma/client';

// Client routes read owned resources through these helpers. A resource of another
// application, a missing one and a malformed id all give null, answered by 404.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const findOwnedJob = async (prisma: Prisma.TransactionClient, applicationId: string, id: string) =>
  uuid.test(id) ? prisma.job.findFirst({ where: { id, applicationId } }) : null;

export const findOwnedAsset = async (prisma: Prisma.TransactionClient, applicationId: string, id: string) =>
  uuid.test(id) ? prisma.asset.findFirst({ where: { id, applicationId } }) : null;
