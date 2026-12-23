import type { ReactNode } from 'react';
import { InfoPanel } from '@valcriss/backoffice-ds-ui';
import { DataTable, JobLink, JobStatus, Live, Section, Status, time } from '../ui.tsx';
import {
  activeJobs, blockMessage, formatBytes, formatPercent, formatUse, updateAlerts, WORKER_HELP, WORKER_STATUS,
  WORKER_TONE, type Dashboard, type WorkerStatus,
} from '../dashboard-data.ts';
import { usePolling } from '../usePolling.ts';

function Metric({ title, help, value, detail }: { title: string; help: string; value: ReactNode; detail?: string }) {
  return (
    <Section title={title} help={help}>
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
            <Metric title="Workers prêts" help={`${WORKER_HELP} Un worker prêt peut en prendre un maintenant.`} value={`${count('ready')} / ${workers.length}`}
              detail={`${count('busy')} occupé(s), ${count('offline')} hors ligne`} />
            <Metric title="Jobs en file" help="Un job est une demande de génération. Il attend son tour dans la file." value={data.jobs.queued ?? 0} detail={`${activeJobs(data.jobs)} en cours`} />
            <Metric title="Jobs terminés" help="Jobs dont le résultat a été produit et enregistré." value={data.jobs.completed ?? 0}
              detail={`${data.jobs.failed ?? 0} échoué(s), ${data.jobs.cancelled ?? 0} annulé(s)`} />
            <Metric title="Stockage" help="Place occupée par les assets : les fichiers importés ou produits." value={formatBytes(data.storage.bytes)} detail={`${data.storage.assets} asset(s)`} />
          </div>
          <DataTable title="Workers" help={`${WORKER_HELP} GPU : puce graphique ; VRAM : sa mémoire ; RAM : mémoire du PC.`} empty="Aucun worker enregistré."
            headings={['Nom', 'État', 'Version', 'GPU', 'VRAM', 'RAM', 'Disque libre', 'Température', 'Dernier contact']}
            rows={workers.map((worker) => {
              // Measures of a silent worker are old: they are not shown as current.
              const metrics = worker.status === 'offline' ? null : worker.metrics;
              return {
                id: worker.id,
                cells: [
                  worker.label,
                  <Status tone={WORKER_TONE[worker.status]} label={WORKER_STATUS[worker.status]}
                    detail={worker.status === 'unavailable' ? worker.reason ?? undefined : undefined} />,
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
          <DataTable title="Activité récente" help="Les derniers jobs. Application : le logiciel qui a fait la demande ; opération : ce qu’il a demandé." empty="Aucun job." headings={['Job', 'Application', 'Opération', 'État', 'Mis à jour']}
            rows={data.recent.map((job) => ({
              id: job.id,
              cells: [
                <JobLink id={job.id} />, job.application, `${job.operationId} ${job.operationVersion}`,
                <JobStatus state={job.state} detail={job.errorCode ?? undefined} />, time(job.updatedAt),
              ],
            }))} />
          <p className="muted">Serveur {data.version}</p>
        </div>
      )}
    </div>
  );
}
