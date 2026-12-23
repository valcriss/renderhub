// The approved catalogue, what each worker should have, and what it says it has.
import type { CatalogKind as Kind, CatalogManifest, JobState, Prisma, Worker } from '@prisma/client';
import type { ModelManifest, ProviderManifest } from './catalog-contract.js';
import type { FieldError, OperationDefinition } from './operation-contract.js';
import { COMPOSITION_PROVIDER, FFMPEG_PROVIDER, SPEECH_PROVIDERS, WHISPER_PROVIDER } from './operation-contract.js';

export type DesiredConfig = {
  providers: { providerId: string; version: string }[];
  models: { modelId: string; version: string }[];
};
export type ReportedState = 'installing' | 'installed' | 'failed';
type Reported = {
  providerId?: string; modelId?: string; version: string; state: ReportedState; error?: string;
  doneBytes?: number; totalBytes?: number;
};
export type Inventory = { memoryBytes?: number | null; vramBytes?: number | null; providers?: Reported[]; models?: Reported[] };
type Db = Prisma.TransactionClient;

// Publications, deprecations and configuration changes take turns.
export const lockCatalog = (tx: Db) =>
  tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtext('renderhub.catalog'))) AS "lock"`;

/** A worker configured before the catalogue existed has nothing to install. */
export function readConfig(value: unknown): DesiredConfig {
  const config = (value ?? {}) as Partial<DesiredConfig>;
  return { providers: config.providers ?? [], models: config.models ?? [] };
}

const load = (tx: Db, kind: Kind, id: string, version: string) =>
  tx.catalogManifest.findUnique({ where: { kind_id_version: { kind, id, version } } });
const definition = <T>(row: CatalogManifest) => row.definition as unknown as T;

async function selected(tx: Db, config: DesiredConfig) {
  const providers = await Promise.all(config.providers.map(async (ref) =>
    ({ ref, row: await load(tx, 'provider', ref.providerId, ref.version) })));
  const models = await Promise.all(config.models.map(async (ref) =>
    ({ ref, row: await load(tx, 'model', ref.modelId, ref.version) })));
  return { providers, models };
}

/**
 * Errors that keep a configuration from being wanted on a worker. A deprecated
 * item may stay where it already is, but cannot be chosen anew.
 */
export async function checkConfig(tx: Db, worker: Worker, config: DesiredConfig): Promise<FieldError[]> {
  const errors: FieldError[] = [];
  const current = readConfig(worker.desiredConfig);
  const platform = worker.kind === 'server' ? 'server-linux' : 'windows-x64';
  const { providers, models } = await selected(tx, config);
  const providerIds = new Set(config.providers.map((ref) => ref.providerId));
  const wanted = new Set(config.models.map((ref) => `${ref.modelId}@${ref.version}`));
  if (providerIds.size !== providers.length) errors.push({ path: '/providers', message: 'one version per provider' });
  if (new Set(config.models.map((ref) => ref.modelId)).size !== models.length) {
    errors.push({ path: '/models', message: 'one version per model' });
  }

  providers.forEach(({ ref, row }, index) => {
    const kept = current.providers.some((old) => old.providerId === ref.providerId && old.version === ref.version);
    const path = `/providers/${index}`;
    if (!row || row.status === 'draft' || (row.status === 'deprecated' && !kept)) {
      errors.push({ path, message: 'not an approved provider' });
    } else if (definition<ProviderManifest>(row).platform !== platform) {
      errors.push({ path, message: `this worker needs ${platform}` });
    }
  });
  models.forEach(({ ref, row }, index) => {
    const kept = current.models.some((old) => old.modelId === ref.modelId && old.version === ref.version);
    const path = `/models/${index}`;
    if (!row || row.status === 'draft' || (row.status === 'deprecated' && !kept)) {
      return errors.push({ path, message: 'not an approved model' });
    }
    const model = definition<ModelManifest>(row);
    if (!providerIds.has(model.providerId)) errors.push({ path, message: `needs the provider ${model.providerId}` });
    for (const { modelId, version } of model.dependencies ?? []) {
      if (!wanted.has(`${modelId}@${version}`)) errors.push({ path, message: `needs the model ${modelId}@${version}` });
    }
  });
  return errors;
}

/** Declared needs against what the worker says about itself. Indicative: it blocks nothing. */
export function compatibility(model: ModelManifest, inventory: Inventory) {
  const reasons: string[] = [];
  let unknown = false;
  for (const [needed, available, reason] of [
    [model.ramMiB, inventory.memoryBytes, 'ram'],
    [model.vramMiB, inventory.vramBytes, 'vram'],
  ] as const) {
    if (needed === undefined) continue;
    if (available === undefined || available === null) unknown = true;
    else if (needed * 1024 ** 2 > available) reasons.push(reason);
  }
  const declared = model.ramMiB !== undefined || model.vramMiB !== undefined;
  const status = reasons.length > 0 ? 'incompatible' : unknown || !declared ? 'unknown' : 'compatible';
  return { status, reasons };
}

/** The wanted configuration next to the reported one. */
export async function deploymentStatus(tx: Db, worker: Worker) {
  const config = readConfig(worker.desiredConfig);
  const inventory = (worker.inventory ?? {}) as Inventory;
  const { providers, models } = await selected(tx, config);
  const state = (reported: Reported[] | undefined, key: 'providerId' | 'modelId', id: string, version: string) => {
    const found = reported?.find((entry) => entry[key] === id && entry.version === version);
    return {
      state: found?.state ?? 'pending', ...(found?.error && { error: found.error }),
      ...(found?.totalBytes !== undefined && { doneBytes: found.doneBytes ?? 0, totalBytes: found.totalBytes }),
    };
  };
  // Installed but no longer wanted: removal is decided by the administrator, never automatic.
  const extra = (reported: Reported[] | undefined, key: 'providerId' | 'modelId', wanted: string[]) =>
    (reported ?? []).filter((entry) => !wanted.includes(`${entry[key]}@${entry.version}`));

  const providerIds = config.providers.map((ref) => ref.providerId);
  const modelKeys = config.models.map((ref) => `${ref.modelId}@${ref.version}`);
  const operations = await tx.operationVersion.findMany({
    where: { status: 'published', operation: { enabled: true, providerId: { in: providerIds } } },
    orderBy: [{ operationId: 'asc' }, { version: 'asc' }],
  });
  return {
    desiredRevision: worker.desiredRevision,
    appliedRevision: worker.appliedRevision,
    lastSeenAt: worker.lastSeenAt,
    providers: providers.map(({ ref, row }) => ({
      ...ref, catalogStatus: row?.status ?? 'missing',
      ...state(inventory.providers, 'providerId', ref.providerId, ref.version),
    })),
    models: models.map(({ ref, row }) => ({
      ...ref, catalogStatus: row?.status ?? 'missing',
      ...state(inventory.models, 'modelId', ref.modelId, ref.version),
      compatibility: row ? compatibility(definition<ModelManifest>(row), inventory) : { status: 'unknown', reasons: [] },
    })),
    unexpected: {
      providers: extra(inventory.providers, 'providerId', config.providers.map((ref) => `${ref.providerId}@${ref.version}`)),
      models: extra(inventory.models, 'modelId', modelKeys),
    },
    operations: operations.map((version) => {
      const operation = `${version.operationId}@${version.version}`;
      const missingModels = (version.definition as unknown as OperationDefinition).dependencies
        .map((dependency) => `${dependency.modelId}@${dependency.version}`)
        .filter((key) => !modelKeys.includes(key));
      // Ready is what the agent says after its own checks, never what is wanted.
      return { operation, ready: worker.ready && worker.readyOperations.includes(operation), missingModels };
    }),
  };
}

// Without a workflow no agent can run an operation, except with the engines which need none.
const hasWhatToRun = (providerId: string, { workflow }: OperationDefinition) =>
  !!workflow || [...SPEECH_PROVIDERS, COMPOSITION_PROVIDER, FFMPEG_PROVIDER, WHISPER_PROVIDER].includes(providerId);

/** States after which a job will not run again. */
export const FINISHED_JOB: JobState[] = ['completed', 'failed', 'cancelled'];

/**
 * Whether one computer could run this version: it already says so, or its
 * configuration has the engine and the models. It may be switched off now.
 */
export async function someWorkerCanRun(tx: Db, providerId: string, definition: OperationDefinition) {
  const operation = `${definition.id}@${definition.version}`;
  const workers = await tx.worker.findMany({ where: { kind: 'agent' } });
  return workers.some((worker) => {
    if (worker.readyOperations.includes(operation)) return true;
    const config = readConfig(worker.desiredConfig);
    return hasWhatToRun(providerId, definition)
      && config.providers.some((ref) => ref.providerId === providerId)
      && definition.dependencies.every((wanted) =>
        config.models.some((ref) => ref.modelId === wanted.modelId && ref.version === wanted.version));
  });
}

/** What the agent has to install: the full manifests of its configuration. */
export async function workerDeployment(tx: Db, worker: Worker) {
  const { providers, models } = await selected(tx, readConfig(worker.desiredConfig));
  const manifests = <T>(items: { row: CatalogManifest | null }[]) =>
    items.flatMap(({ row }) => (row ? [definition<T>(row)] : []));
  // What the agent may offer once the provider and these models are installed.
  // A draft is announced only while a test of the administrator waits for it.
  const offered = await tx.operationVersion.findMany({
    where: {
      OR: [{ status: 'published' }, { status: 'draft', jobs: { some: { state: { notIn: FINISHED_JOB } } } }],
      operation: { enabled: true, providerId: { in: manifests<ProviderManifest>(providers).map((p) => p.providerId) } },
    },
    orderBy: [{ operationId: 'asc' }, { version: 'asc' }],
    include: { operation: true },
  });
  return {
    revision: worker.desiredRevision,
    providers: manifests<ProviderManifest>(providers),
    models: manifests<ModelManifest>(models),
    operations: offered.flatMap((version) => {
      const definition = version.definition as unknown as OperationDefinition;
      const { dependencies } = definition;
      return hasWhatToRun(version.operation.providerId, definition)
        ? [{ operation: `${version.operationId}@${version.version}`, providerId: version.operation.providerId, models: dependencies }]
        : [];
    }),
  };
}
