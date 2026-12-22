import { cloudConfig } from './elevenlabs-config.js';
import type { Prisma } from '@prisma/client';
import {
  checkDefinition, checkJobRequest, resolveInputs, resolveParameters, COMPOSITION_INPUT, COMPOSITION_PROVIDER,
  SPEECH_PROVIDERS, VOICE_INPUT,
  type FieldError, type JobRequest, type OperationDefinition,
} from './operation-contract.js';
import { MAX_COMPOSITION_BYTES, readComposition, STANDARD_SIDE } from './composition.js';
import { findOwnedAsset } from './ownership.js';
import { someWorkerCanRun } from './catalog.js';
import { testProviderErrors } from './test-provider.js';
import { CLOUD_SPEECH, CLOUD_VERSION } from './elevenlabs-operation.js';

export class RequestRejected extends Error {
  constructor(readonly code: string, title: string, readonly fieldErrors: FieldError[] = []) {
    super(title);
  }
}

/** Reads a stored file as text. The caller has checked its owner and its size. */
export type ReadObject = (objectKey: string) => Promise<string>;

/** An asset of this application, locked until the job commits. */
async function usableAsset(tx: Prisma.TransactionClient, applicationId: string, id: string) {
  const found = await findOwnedAsset(tx, applicationId, id);
  // Locked, then read again: a concurrent deletion waits for the job to commit.
  if (found) await tx.$queryRaw`SELECT 1 FROM "assets" WHERE "id" = ${found.id}::uuid FOR SHARE`;
  const asset = found && await findOwnedAsset(tx, applicationId, found.id);
  return asset?.state === 'ready' ? asset : null;
}

/**
 * The media a composition names become inputs of the job: the worker receives
 * them like the others, and they cannot be deleted while the job needs them.
 * Their input name is "asset:<id as written in the composition>".
 */
async function compositionInputs(tx: Prisma.TransactionClient, applicationId: string, objectKey: string, read: ReadObject) {
  const base = `/inputs/${COMPOSITION_INPUT}`;
  const composition = readComposition(await read(objectKey));
  const errors = composition.errors.map(({ path, message }) => ({ path: `${base}${path}`, message }));
  const inputs = new Map<string, { name: string; position: number; assetId: string }>();
  for (const { assetId, kind, path } of composition.assets) {
    const asset = await usableAsset(tx, applicationId, assetId);
    if (!asset) errors.push({ path: `${base}${path}`, message: 'asset is not available' });
    else if (!asset.contentType.startsWith(`${kind}/`)) errors.push({ path: `${base}${path}`, message: `must be of type ${kind}` });
    else inputs.set(assetId, { name: `asset:${assetId}`, position: 0, assetId: asset.id });
  }
  return { errors, inputs: [...inputs.values()], longestSide: composition.longestSide };
}

/** The recording of an enabled voice profile of this application, locked like the profile. */
async function voiceInput(tx: Prisma.TransactionClient, applicationId: string, id: unknown) {
  const invalid = () => new RequestRejected('invalid_job', 'The request does not match the contract',
    [{ path: '/parameters/voiceProfileId', message: 'voice profile is not available' }]);
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw invalid();
  // A concurrent disabling waits for this job, then cancels it.
  await tx.$queryRaw`SELECT 1 FROM "voice_profiles" WHERE "id" = ${id}::uuid FOR SHARE`;
  const profile = await tx.voiceProfile.findFirst({ where: { id, applicationId, disabledAt: null } });
  if (!profile || !await usableAsset(tx, applicationId, profile.referenceAssetId)) throw invalid();
  return { name: VOICE_INPUT, position: 0, assetId: profile.referenceAssetId };
}

/**
 * Validates a job request of an application and pins the version it will run.
 * Call it in the transaction that inserts the job: the lock makes a concurrent
 * disabling of the operation wait until that job is committed.
 * Only the Playground may ask for a draft, to test it.
 */
export async function resolveJobRequest(
  tx: Prisma.TransactionClient, applicationId: string, body: unknown, read?: ReadObject, { drafts = false } = {},
) {
  const invalid = (errors: FieldError[]) => new RequestRejected('invalid_job', 'The request does not match the contract', errors);
  const shape = checkJobRequest(body);
  if (shape.length > 0) throw invalid(shape);
  const request = body as JobRequest;
  if (request.operationId === CLOUD_SPEECH && cloudConfig()?.applicationId !== applicationId) {
    throw new RequestRejected('operation_unavailable', 'No such published operation');
  }

  await tx.$queryRaw`SELECT 1 FROM "operations" WHERE "id" = ${request.operationId} FOR SHARE`;
  const operation = await tx.operation.findUnique({ where: { id: request.operationId } });
  const version = request.version ?? operation?.defaultVersion;
  if (operation?.enabled && !version) throw new RequestRejected('no_default_version', 'This operation has no default version');
  const published = operation?.enabled && version ? await tx.operationVersion.findFirst({
    where: { operationId: operation.id, version, status: drafts ? { in: ['published', 'draft'] } : 'published' },
  }) : null;
  // One answer for unknown, draft and disabled.
  if (!published) throw new RequestRejected('operation_unavailable', 'No such published operation');
  if (request.operationId === CLOUD_SPEECH && (published.version !== CLOUD_VERSION || request.parameters.acceptCost !== true)) {
    throw new RequestRejected('invalid_job', 'Explicit acceptance of ElevenLabs charges is required');
  }
  const definition = published.definition as unknown as OperationDefinition;
  if (published.status === 'draft') {
    // The checks of a publication, which may have become stricter since the import.
    const refused = [...checkDefinition({ ...definition, status: 'draft' }), ...testProviderErrors(definition)];
    if (refused.length > 0) throw new RequestRejected('invalid_definition', 'Invalid operation manifest', refused);
    // Strict FIFO: a job that no computer can take would hold every other one.
    if (!await someWorkerCanRun(tx, operation!.providerId, definition)) {
      throw new RequestRejected('draft_not_runnable', 'No worker is configured with the provider and models of this draft');
    }
  }

  const parameters = resolveParameters(definition.parameterSchema, request.parameters);
  const inputs = resolveInputs(definition.inputs, request.inputs ?? {});
  const errors = [...parameters.errors, ...inputs.errors];
  if (errors.length > 0) throw invalid(errors);

  let composition: { objectKey: string; sizeBytes: bigint } | undefined;
  for (const link of inputs.links) {
    const asset = await usableAsset(tx, applicationId, link.assetId);
    const path = `/inputs/${link.name}`;
    if (!asset) errors.push({ path, message: 'asset is not available' });
    else if (!link.mimeTypes.includes(asset.contentType)) errors.push({ path, message: 'asset type is not accepted' });
    else if (operation!.providerId === COMPOSITION_PROVIDER && link.name === COMPOSITION_INPUT) composition = asset;
  }
  if (errors.length > 0) throw invalid(errors);

  const links = inputs.links.map(({ name, position, assetId }) => ({ name, position, assetId }));
  if (SPEECH_PROVIDERS.includes(operation!.providerId)) {
    links.push(await voiceInput(tx, applicationId, parameters.values.voiceProfileId));
  }
  if (composition) {
    if (composition.sizeBytes > BigInt(MAX_COMPOSITION_BYTES)) {
      throw invalid([{ path: `/inputs/${COMPOSITION_INPUT}`, message: `must not exceed ${MAX_COMPOSITION_BYTES} bytes` }]);
    }
    if (!read) throw new RequestRejected('storage_unavailable', 'Compositions cannot be read on this server');
    const media = await compositionInputs(tx, applicationId, composition.objectKey, read);
    if (media.errors.length > 0) throw invalid(media.errors);
    if (parameters.values.profile === 'standard' && (media.longestSide ?? 0) > STANDARD_SIDE) {
      throw invalid([{ path: '/parameters/profile', message: `renders up to ${STANDARD_SIDE} pixels: choose high or preview` }]);
    }
    links.push(...media.inputs);
  }

  return {
    operationId: published.operationId,
    version: published.version,
    parameters: parameters.values,
    inputs: links,
  };
}
