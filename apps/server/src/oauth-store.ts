// Storage of the authorization server in PostgreSQL. Codes and tokens are kept as
// SHA-256 only, client secrets encrypted: a copy of the database opens nothing.
import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { errors, type Adapter, type AdapterPayload } from 'oidc-provider';
import { decryptSecret, encryptSecret, type SecretKey } from './secrets.js';

// Their identifier is the value the client presents: it is never written down.
const BEARERS = new Set(['AccessToken', 'RefreshToken', 'AuthorizationCode', 'RegistrationAccessToken']);
const UNUSED_CLIENT_MS = 24 * 3600_000;

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const clientContext = (clientId: string) => `oauth-client:${clientId}`;

/** Ends a grant: its codes and tokens are gone, and the console says when. */
export async function revokeGrant(prisma: PrismaClient | Prisma.TransactionClient, grantId: string) {
  await prisma.oAuthPayload.deleteMany({ where: { OR: [{ grantId }, { model: 'Grant', idHash: sha256(grantId) }] } });
  await prisma.oAuthGrant.updateMany({ where: { id: grantId, revokedAt: null }, data: { revokedAt: new Date() } });
}

export function oauthStore(prisma: PrismaClient, key: SecretKey) {
  return (model: string): Adapter => {
    const where = (id: string) => ({ model_idHash: { model, idHash: sha256(id) } });
    const read = (id: string, row: { payload: unknown; consumedAt: Date | null; expiresAt: Date | null } | null) => {
      if (!row || (row.expiresAt && row.expiresAt <= new Date())) return undefined;
      const payload = { ...(row.payload as AdapterPayload) };
      if (BEARERS.has(model)) payload.jti = id;
      if (model === 'Client' && typeof payload.client_secret === 'string') {
        payload.client_secret = decryptSecret(key, payload.client_secret, clientContext(id));
      }
      if (row.consumedAt) payload.consumed = Math.floor(row.consumedAt.getTime() / 1000);
      return payload;
    };

    return {
      async upsert(id, payload, expiresIn) {
        const stored: AdapterPayload = { ...payload };
        if (BEARERS.has(model)) delete stored.jti;
        if (model === 'Client' && typeof stored.client_secret === 'string') {
          stored.client_secret = encryptSecret(key, stored.client_secret, clientContext(id));
        }
        const data = {
          payload: stored as Prisma.InputJsonValue,
          grantId: stored.grantId ?? null,
          // A client identifier is public: kept to find the clients nobody consented to.
          uid: model === 'Client' ? id : stored.uid ?? null,
          expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000) : null,
        };
        await prisma.oAuthPayload.upsert({ where: where(id), create: { model, idHash: sha256(id), ...data }, update: data });
      },
      async find(id) {
        return read(id, await prisma.oAuthPayload.findUnique({ where: where(id) }));
      },
      async findByUid(uid) {
        const row = await prisma.oAuthPayload.findFirst({ where: { model, uid } });
        return row ? read(uid, row) : undefined;
      },
      async findByUserCode() {
        return undefined;
      },
      async consume(id) {
        // One winner when the same code or refresh token arrives twice at once.
        const { count } = await prisma.oAuthPayload.updateMany({
          where: { model, idHash: sha256(id), consumedAt: null }, data: { consumedAt: new Date() },
        });
        if (count === 1) return;
        const row = await prisma.oAuthPayload.findUnique({ where: where(id), select: { grantId: true } });
        if (row?.grantId) await revokeGrant(prisma, row.grantId);
        throw new errors.InvalidGrant('grant already used');
      },
      async destroy(id) {
        await prisma.oAuthPayload.deleteMany({ where: { model, idHash: sha256(id) } });
      },
      async revokeByGrantId(grantId) {
        await revokeGrant(prisma, grantId);
      },
    };
  };
}

/** Forgets what has expired, and the registrations that no consent ever followed. */
export async function purgeOAuth(prisma: PrismaClient) {
  await prisma.oAuthPayload.deleteMany({ where: { expiresAt: { lte: new Date() } } });
  await prisma.$executeRaw`
    DELETE FROM "oauth_payloads" p WHERE p."model" = 'Client' AND p."created_at" < ${new Date(Date.now() - UNUSED_CLIENT_MS)}
    AND NOT EXISTS (SELECT 1 FROM "oauth_grants" g WHERE g."client_id" = p."uid")`;
}
