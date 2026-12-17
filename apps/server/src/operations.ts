import type { Prisma } from '@prisma/client';
import {
  checkJobRequest, resolveInputs, resolveParameters,
  type FieldError, type JobRequest, type OperationDefinition,
} from './operation-contract.js';
import { findOwnedAsset } from './ownership.js';

export class RequestRejected extends Error {
  constructor(readonly code: string, title: string, readonly fieldErrors: FieldError[] = []) {
    super(title);
  }
}

/**
 * Validates a job request of an application and pins the version it will run.
 * Call it in the transaction that inserts the job: the lock makes a concurrent
 * disabling of the operation wait until that job is committed.
 */
export async function resolveJobRequest(tx: Prisma.TransactionClient, applicationId: string, body: unknown) {
  const invalid = (errors: FieldError[]) => new RequestRejected('invalid_job', 'The request does not match the contract', errors);
  const shape = checkJobRequest(body);
  if (shape.length > 0) throw invalid(shape);
  const request = body as JobRequest;

  await tx.$queryRaw`SELECT 1 FROM "operations" WHERE "id" = ${request.operationId} FOR SHARE`;
  const operation = await tx.operation.findUnique({ where: { id: request.operationId } });
  const version = request.version ?? operation?.defaultVersion;
  if (operation?.enabled && !version) throw new RequestRejected('no_default_version', 'This operation has no default version');
  const published = operation?.enabled && version ? await tx.operationVersion.findFirst({
    where: { operationId: operation.id, version, status: 'published' },
  }) : null;
  // One answer for unknown, draft and disabled.
  if (!published) throw new RequestRejected('operation_unavailable', 'No such published operation');
  const definition = published.definition as unknown as OperationDefinition;

  const parameters = resolveParameters(definition.parameterSchema, request.parameters);
  const inputs = resolveInputs(definition.inputs, request.inputs ?? {});
  const errors = [...parameters.errors, ...inputs.errors];
  if (errors.length > 0) throw invalid(errors);

  for (const link of inputs.links) {
    const found = await findOwnedAsset(tx, applicationId, link.assetId);
    // Locked, then read again: a concurrent deletion waits for the job to commit.
    if (found) await tx.$queryRaw`SELECT 1 FROM "assets" WHERE "id" = ${found.id}::uuid FOR SHARE`;
    const asset = found && await findOwnedAsset(tx, applicationId, found.id);
    const path = `/inputs/${link.name}`;
    if (asset?.state !== 'ready') errors.push({ path, message: 'asset is not available' });
    else if (!link.mimeTypes.includes(asset.contentType)) errors.push({ path, message: 'asset type is not accepted' });
  }
  if (errors.length > 0) throw invalid(errors);

  return {
    operationId: published.operationId,
    version: published.version,
    parameters: parameters.values,
    inputs: inputs.links.map(({ name, position, assetId }) => ({ name, position, assetId })),
  };
}
