// Workers, their wanted configuration and their resource policy. No React here.
import type { Metrics, WorkerStatus } from './dashboard-data.ts';

export type Config = { providers: { providerId: string; version: string }[]; models: { modelId: string; version: string }[] };
export type Resources = {
  paused?: boolean;
  timezone?: string;
  windows?: { days: number[]; start: string; end: string }[];
  endPolicy?: 'finish' | 'cancel';
  limits?: { minFreeDiskBytes?: number; maxRamPercent?: number; maxVramPercent?: number; maxGpuTemperatureC?: number };
  renderConcurrency?: number;
  assetCacheMiB?: number;
};

export type Worker = {
  id: string; kind: string; label: string; version: string | null; os: string | null; status: WorkerStatus;
  lastSeenAt: string | null; enrolledAt: string | null; desiredRevision: number; appliedRevision: number;
  config: Config; resources: Resources | null; availability: { available: boolean; reason: string | null } | null;
  metrics: Metrics | null;
};

export type CatalogItem = { id: string; version: string; status: 'draft' | 'approved' | 'deprecated' };

type Deployed = {
  version: string; catalogStatus: string; state: 'pending' | 'installing' | 'installed' | 'failed'; error?: string;
  doneBytes?: number; totalBytes?: number;
};
export type Deployment = {
  providers: (Deployed & { providerId: string })[];
  models: (Deployed & { modelId: string; compatibility: { status: string; reasons: string[] } })[];
  unexpected: { providers: { providerId?: string; version: string }[]; models: { modelId?: string; version: string }[] };
  operations: { operation: string; ready: boolean; missingModels: string[] }[];
};

export const INSTALL_STATE = { pending: 'En attente', installing: 'Installation', installed: 'Installé', failed: 'Échec' } as const;
/** The download of an item, while the agent measures one. Verifying and unpacking have no measure. */
export function downloadOf(item: { state: string; doneBytes?: number; totalBytes?: number }) {
  const { state, doneBytes, totalBytes } = item;
  if (state !== 'installing' || doneBytes === undefined || !totalBytes) return null;
  return { percent: Math.min(100, Math.floor((doneBytes * 100) / totalBytes)), doneBytes, totalBytes };
}

export const INSTALL_TONE = { pending: 'warning', installing: 'primary', installed: 'success', failed: 'danger' } as const;
export const DAYS = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];

export const keyOf = (id: string, version: string) => `${id}@${version}`;
const split = (key: string) => {
  const at = key.lastIndexOf('@');
  return [key.slice(0, at), key.slice(at + 1)] as const;
};

/** What can be ticked: the approved versions, and what the worker already has, deprecated or not. */
export function choices(catalog: CatalogItem[], wanted: string[]) {
  const known = catalog
    .filter((item) => item.status === 'approved' || wanted.includes(keyOf(item.id, item.version)))
    .map((item) => ({ key: keyOf(item.id, item.version), status: item.status as string }));
  // A wanted version that left the catalogue stays visible, so that it can be removed.
  return [...known, ...wanted.filter((key) => !known.some((item) => item.key === key)).map((key) => ({ key, status: 'missing' }))];
}

export const toConfig = (providers: string[], models: string[]): Config => ({
  providers: providers.map((key) => { const [providerId, version] = split(key); return { providerId, version }; }),
  models: models.map((key) => { const [modelId, version] = split(key); return { modelId, version }; }),
});

export type PolicyForm = {
  paused: boolean; timezone: string; endPolicy: 'finish' | 'cancel';
  windows: { days: number[]; start: string; end: string }[];
  minFreeDiskGiB: string; maxRamPercent: string; maxVramPercent: string; maxGpuTemperatureC: string;
  renderConcurrency: string; assetCacheMiB: string;
};

const GIB = 1024 ** 3;
const shown = (value: number | undefined) => (value === undefined ? '' : String(value));

export const toForm = (resources: Resources | null, zone: string): PolicyForm => ({
  paused: resources?.paused ?? false,
  timezone: resources?.timezone ?? zone,
  endPolicy: resources?.endPolicy ?? 'finish',
  windows: resources?.windows ?? [],
  minFreeDiskGiB: shown(resources?.limits?.minFreeDiskBytes === undefined ? undefined : resources.limits.minFreeDiskBytes / GIB),
  maxRamPercent: shown(resources?.limits?.maxRamPercent),
  maxVramPercent: shown(resources?.limits?.maxVramPercent),
  maxGpuTemperatureC: shown(resources?.limits?.maxGpuTemperatureC),
  renderConcurrency: shown(resources?.renderConcurrency),
  assetCacheMiB: shown(resources?.assetCacheMiB),
});

/** An empty field is no limit. The server checks the values: nothing is corrected here. */
export function toResources(form: PolicyForm): Resources {
  const limits: NonNullable<Resources['limits']> = {};
  if (form.minFreeDiskGiB !== '') limits.minFreeDiskBytes = Math.round(Number(form.minFreeDiskGiB) * GIB);
  for (const name of ['maxRamPercent', 'maxVramPercent', 'maxGpuTemperatureC'] as const) {
    if (form[name] !== '') limits[name] = Number(form[name]);
  }
  return {
    paused: form.paused,
    endPolicy: form.endPolicy,
    ...(form.timezone && { timezone: form.timezone }),
    windows: form.windows,
    limits,
    ...(form.renderConcurrency !== '' && { renderConcurrency: Number(form.renderConcurrency) }),
    ...(form.assetCacheMiB !== '' && { assetCacheMiB: Number(form.assetCacheMiB) }),
  };
}
