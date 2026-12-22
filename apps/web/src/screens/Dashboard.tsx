import type { ReactNode } from 'react';
import { Badge, InfoPanel, type BadgeProps } from '@valcriss/backoffice-ds-ui';
import { DataTable, JobLink, Live, Section, time } from '../ui.tsx';
import {
  activeJobs, blockMessage, formatBytes, formatPercent, formatUse, JOB_STATE, updateAlerts, WORKER_STATUS,
  type Dashboard, type WorkerStatus,
} from '../dashboard-data.ts';
import { usePolling } from '../usePolling.ts';

// The word says the status; the colour only helps to find it.
const TONE: Record<WorkerStatus, NonNullable<BadgeProps['variant']>> = {
  ready: 'primary', busy: 'primary', offline: 'secondary', paused: 'warning', unavailable: 'warning',
  not_ready: 'warning', mismatch: 'danger',
};

function Metric({ title, value, detail }: { title: string; value: ReactNode; detail?: string }) {
  return (
    <Section title={title}>
      <p className="metric">{value}</p>
      {detail && <p className="muted">{detail}</p>}
    </Section>
  );
}

export function DashboardScreen({ onExpired }: { onExpired: () => void }) {
  const { data, at, lost, refresh } = usePolling<Dashboard>('/dashboard', onExpired);

  const workers = data?.workers ?? [];
  const count = (status: WorkerStatus) => workers.filter((worker) => worker.status === status).length;

  return (
    <div className="stack">
      <Live at={at} lost={lost} refresh={refresh} />
      {data && (
        <div className={lost ? 'stack stale' : 'stack'}>
          {data.queue.reason && (
            <InfoPanel variant={data.queue.blocked ? 'warning' : 'primary'} announce
              title={data.queue.blocked ? 'File bloquée.' : 'File en attente.'}>{blockMessage(data.queue.reason)}</InfoPanel>
          )}
          {updateAlerts(data.workers).map((message) => (
            <InfoPanel key={message} variant="danger" announce>{message} <a href="#/releases">Versions de l’agent</a></InfoPanel>
          ))}
          <div className="cards">
            <Metric title="Workers prêts" value={`${count('ready')} / ${workers.length}`}
              detail={`${count('busy')} occupé(s), ${count('offline')} hors ligne`} />
            <Metric title="Jobs en file" value={data.jobs.queued ?? 0} detail={`${activeJobs(data.jobs)} en cours`} />
            <Metric title="Jobs terminés" value={data.jobs.completed ?? 0}
              detail={`${data.jobs.failed ?? 0} échoué(s), ${data.jobs.cancelled ?? 0} annulé(s)`} />
            <Metric title="Stockage" value={formatBytes(data.storage.bytes)} detail={`${data.storage.assets} asset(s)`} />
          </div>
          <DataTable title="Workers" empty="Aucun worker enregistré."
            headings={['Nom', 'État', 'Version', 'GPU', 'VRAM', 'RAM', 'Disque libre', 'Température', 'Dernier contact']}
            rows={workers.map((worker) => {
              // Measures of a silent worker are old: they are not shown as current.
              const metrics = worker.status === 'offline' ? null : worker.metrics;
              return {
                id: worker.id,
                cells: [
                  worker.label,
                  <span className="row">
                    <Badge variant={TONE[worker.status]}>{WORKER_STATUS[worker.status]}</Badge>
                    {worker.status === 'unavailable' && worker.reason && <span className="muted">{worker.reason}</span>}
                  </span>,
                  worker.version ?? '—',
                  formatPercent(metrics?.gpuPercent),
                  formatUse(metrics?.vramUsedBytes, metrics?.vramTotalBytes),
                  formatUse(metrics?.ramUsedBytes, metrics?.ramTotalBytes),
                  formatBytes(metrics?.diskFreeBytes),
                  typeof metrics?.gpuTemperatureC === 'number' ? `${metrics.gpuTemperatureC} °C` : '—',
                  worker.lastSeenAt ? time(worker.lastSeenAt) : 'Jamais',
                ],
              };
            })} />
          <DataTable title="Activité récente" empty="Aucun job." headings={['Job', 'Application', 'Opération', 'État', 'Mis à jour']}
            rows={data.recent.map((job) => ({
              id: job.id,
              cells: [
                <JobLink id={job.id} />, job.application, `${job.operationId} ${job.operationVersion}`,
                `${JOB_STATE[job.state] ?? job.state}${job.errorCode ? ` (${job.errorCode})` : ''}`, time(job.updatedAt),
              ],
            }))} />
          <p className="muted">Serveur {data.version}</p>
        </div>
      )}
    </div>
  );
}
