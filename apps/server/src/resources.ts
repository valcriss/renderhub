// What an administrator wants of the resources of a worker, and what the worker measures.
import { Ajv2020 } from 'ajv/dist/2020.js';

export type Resources = {
  /** The worker takes no new job. A running one is not stopped. */
  paused?: boolean;
  /** IANA zone of the windows. Daylight saving follows the zone. */
  timezone?: string;
  /** Empty or absent: always open. Days are ISO (1 Monday to 7 Sunday); an end before the start runs into the next day. */
  windows?: { days: number[]; start: string; end: string }[];
  /** At the end of a window: finish the current job (default) or stop it. */
  endPolicy?: 'finish' | 'cancel';
  limits?: { minFreeDiskBytes?: number; maxRamPercent?: number; maxVramPercent?: number; maxGpuTemperatureC?: number };
  /** Frames drawn at once by the renderer. Absent: its own choice. */
  renderConcurrency?: number;
  /** Downloaded inputs kept for later jobs. 0 keeps none; absent: the default of the agent. */
  assetCacheMiB?: number;
};

const time = { type: 'string', pattern: '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$' } as const;

export const resourcesSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    paused: { type: 'boolean' },
    timezone: { type: 'string', maxLength: 64, pattern: '^[A-Za-z][A-Za-z0-9_+-]*(?:/[A-Za-z0-9_+-]+){0,2}$' },
    windows: {
      type: 'array', maxItems: 14,
      items: {
        type: 'object', additionalProperties: false, required: ['days', 'start', 'end'],
        properties: {
          days: { type: 'array', minItems: 1, maxItems: 7, uniqueItems: true, items: { type: 'integer', minimum: 1, maximum: 7 } },
          start: time, end: time,
        },
      },
    },
    endPolicy: { type: 'string', enum: ['finish', 'cancel'] },
    renderConcurrency: { type: 'integer', minimum: 1, maximum: 32 },
    assetCacheMiB: { type: 'integer', minimum: 0, maximum: 1048576 },
    limits: {
      type: 'object', additionalProperties: false,
      properties: {
        minFreeDiskBytes: { type: 'integer', minimum: 0, maximum: 2 ** 50 },
        maxRamPercent: { type: 'integer', minimum: 1, maximum: 100 },
        maxVramPercent: { type: 'integer', minimum: 1, maximum: 100 },
        maxGpuTemperatureC: { type: 'integer', minimum: 30, maximum: 110 },
      },
    },
  },
} as const;

const knownZone = (name: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: name });
    return true;
  } catch {
    return false;
  }
};

/** Errors of a policy that the schema cannot express. */
export function checkResources(resources: Resources) {
  const errors: { path: string; message: string }[] = [];
  if (resources.timezone !== undefined && !knownZone(resources.timezone)) {
    errors.push({ path: '/timezone', message: 'not a known IANA zone' });
  }
  if ((resources.windows?.length ?? 0) > 0 && resources.timezone === undefined) {
    errors.push({ path: '/timezone', message: 'is required with windows' });
  }
  resources.windows?.forEach((window, index) => {
    if (window.start === window.end) errors.push({ path: `/windows/${index}/end`, message: 'must differ from the start' });
  });
  return errors;
}

/** The policy a worker is given, whatever an old or hand-edited row holds. */
export const readResources = (config: unknown): Resources | null =>
  (config as { resources?: Resources } | null)?.resources ?? null;

const sample = { type: ['integer', 'null'], minimum: 0, maximum: 2 ** 53 - 1 } as const;
const percent = { type: ['number', 'null'], minimum: 0, maximum: 100 } as const;

/** `worker.metrics`: every value is null when the worker could not measure it. */
export const metricsPayload = new Ajv2020().compile<Metrics>({
  type: 'object', additionalProperties: false, required: ['sampledAt'],
  properties: {
    sampledAt: { type: 'string', maxLength: 40, pattern: '^\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z$' },
    cpuPercent: percent, gpuPercent: percent,
    ramUsedBytes: sample, ramTotalBytes: sample, vramUsedBytes: sample, vramTotalBytes: sample,
    diskFreeBytes: sample,
    gpuTemperatureC: { type: ['integer', 'null'], minimum: -50, maximum: 200 },
  },
});

export type Metrics = {
  sampledAt: string; cpuPercent?: number | null; gpuPercent?: number | null;
  ramUsedBytes?: number | null; ramTotalBytes?: number | null; vramUsedBytes?: number | null; vramTotalBytes?: number | null;
  diskFreeBytes?: number | null; gpuTemperatureC?: number | null;
};

/** What the worker says about itself: whether it would take a job, and why not. */
export function readAvailability(inventory: unknown): { available: boolean; reason: string | null } | null {
  const value = (inventory as { availability?: { available?: unknown; reason?: unknown } } | null)?.availability;
  if (!value || typeof value.available !== 'boolean') return null;
  return { available: value.available, reason: typeof value.reason === 'string' ? value.reason : null };
}
