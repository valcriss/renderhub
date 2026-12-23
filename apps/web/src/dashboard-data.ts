// What the dashboard shows, and how it is worded. No React here, so that it can be tested.
export type WorkerStatus = 'offline' | 'mismatch' | 'busy' | 'paused' | 'unavailable' | 'not_ready' | 'ready';

export type Metrics = {
  cpuPercent?: number | null; gpuPercent?: number | null; gpuTemperatureC?: number | null;
  ramUsedBytes?: number | null; ramTotalBytes?: number | null; vramUsedBytes?: number | null; vramTotalBytes?: number | null;
  diskFreeBytes?: number | null;
};

export type Dashboard = {
  version: string;
  generatedAt: string;
  queue: { paused: boolean; reason: string | null; blocked: boolean };
  workers: {
    id: string; label: string; version: string | null; status: WorkerStatus; reason: string | null;
    lastSeenAt: string | null; metrics: Metrics | null; metricsAt: string | null;
    updateAlert: { status: 'rolled_back' | 'failed'; errorCode: string | null; at: string } | null;
  }[];
  jobs: Partial<Record<string, number>>;
  recent: {
    id: string; application: string; operationId: string; operationVersion: string;
    state: string; errorCode: string | null; updatedAt: string;
  }[];
  storage: { assets: number; bytes: number };
};

export const WORKER_STATUS: Record<WorkerStatus, string> = {
  ready: 'Prêt', busy: 'Occupé', offline: 'Hors ligne', paused: 'En pause', unavailable: 'Indisponible',
  not_ready: 'Non prêt', mismatch: 'Version différente',
};

export const JOB_STATE: Record<string, string> = {
  queued: 'En file', assigned: 'Réservé', running: 'En cours', uploading: 'Envoi des résultats', recovering: 'Reprise',
  retrying: 'Nouvel essai', completed: 'Terminé', failed: 'Échoué', cancelled: 'Annulé',
};

/** The colour of a badge, by meaning; the word always says the status. */
export type Tone = 'success' | 'warning' | 'primary' | 'danger' | 'secondary';

export const JOB_TONE: Record<string, Tone> = {
  queued: 'warning', assigned: 'primary', running: 'primary', uploading: 'primary', recovering: 'warning',
  retrying: 'warning', completed: 'success', failed: 'danger', cancelled: 'secondary',
};

const BLOCK_REASON: Record<string, string> = {
  queue_paused: 'La file est en pause.',
  no_worker: 'Aucun worker n’est enregistré.',
  no_worker_online: 'Aucun worker n’est en ligne.',
  version_mismatch: 'Aucun worker en ligne n’a la version du serveur.',
  worker_updating: 'Le worker compatible est en cours de mise à jour.',
  worker_not_ready: 'Aucun worker en ligne n’est prêt.',
  worker_paused: 'Les workers sont en pause.',
  worker_unavailable: 'Les workers ne sont pas disponibles (plage horaire ou seuil).',
  operation_not_supported: 'Aucun worker disponible ne sait exécuter le job en tête.',
  workers_busy: 'Les workers sont occupés.',
};

export const blockMessage = (reason: string) => BLOCK_REASON[reason] ?? reason;

type Updated = Pick<Dashboard['workers'][number], 'label' | 'version' | 'updateAlert'>;

/** One sentence for each worker that an update left behind. */
export const updateAlerts = (workers: Updated[]) => workers.flatMap(({ label, version, updateAlert }) => (updateAlert
  ? [`${label} : la mise à jour a ${updateAlert.status === 'rolled_back' ? 'été annulée' : 'échoué'}${updateAlert.errorCode ? ` (${updateAlert.errorCode})` : ''}. L’agent reste en version ${version ?? 'inconnue'} et ne reçoit aucun job.`]
  : []));

/** Jobs that a worker holds now. */
export const activeJobs = (jobs: Dashboard['jobs']) =>
  ['assigned', 'running', 'uploading', 'recovering'].reduce((total, state) => total + (jobs[state] ?? 0), 0);

export function formatBytes(bytes: number | null | undefined) {
  if (bytes === null || bytes === undefined) return '—';
  const units = ['o', 'Kio', 'Mio', 'Gio', 'Tio'];
  const unit = bytes < 1024 ? 0 : Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** unit).toLocaleString('fr-FR', { maximumFractionDigits: unit === 0 ? 0 : 1 })} ${units[unit]}`;
}

export const formatUse = (used: number | null | undefined, total: number | null | undefined) =>
  `${formatBytes(used)} / ${formatBytes(total)}`;

export const formatPercent = (value: number | null | undefined) =>
  value === null || value === undefined ? '—' : `${Math.round(value)} %`;

export const WORKER_TONE: Record<WorkerStatus, Tone> = {
  ready: 'success', busy: 'primary', offline: 'secondary', paused: 'warning', unavailable: 'warning',
  not_ready: 'warning', mismatch: 'danger',
};
export const WORKER_HELP = 'Un worker est un PC qui exécute les jobs.';
