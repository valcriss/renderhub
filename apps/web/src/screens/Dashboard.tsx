import type { ReactNode } from 'react';
import {
  activeJobs, blockMessage, formatBytes, formatPercent, formatUse, JOB_STATE, WORKER_STATUS,
  type Dashboard, type WorkerStatus,
} from '../dashboard-data.ts';
import { usePolling } from '../usePolling.ts';

// The word says the status; the colour only helps to find it.
const TONE: Record<WorkerStatus, string> = {
  ready: 'bg-green-100 text-green-900', busy: 'bg-sky-100 text-sky-900', offline: 'bg-slate-200 text-slate-800',
  paused: 'bg-amber-100 text-amber-900', unavailable: 'bg-amber-100 text-amber-900',
  not_ready: 'bg-amber-100 text-amber-900', mismatch: 'bg-red-100 text-red-900',
};

const time = (value: string) => new Date(value).toLocaleString('fr-FR');

function Card({ title, value, detail }: { title: string; value: ReactNode; detail?: string }) {
  return (
    <div className="rounded border border-slate-200 bg-white p-4">
      <h2 className="text-sm text-slate-600">{title}</h2>
      <p className="text-2xl font-semibold">{value}</p>
      {detail && <p className="text-sm text-slate-600">{detail}</p>}
    </div>
  );
}

function Table({ title, headings, empty, rows }: { title: string; headings: string[]; empty: string; rows: ReactNode[] }) {
  return (
    <section className="rounded border border-slate-200 bg-white">
      <h2 className="border-b border-slate-200 px-4 py-2 font-semibold">{title}</h2>
      {rows.length === 0 ? <p className="px-4 py-3 text-slate-600">{empty}</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr>{headings.map((heading) => <th key={heading} scope="col" className="px-4 py-2 font-medium">{heading}</th>)}</tr>
            </thead>
            <tbody>{rows}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const cell = 'border-t border-slate-100 px-4 py-2 align-top whitespace-nowrap';

export function DashboardScreen({ onExpired }: { onExpired: () => void }) {
  const { data, at, lost, refresh } = usePolling<Dashboard>('/dashboard', onExpired);

  const workers = data?.workers ?? [];
  const count = (status: WorkerStatus) => workers.filter((worker) => worker.status === status).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span>{at ? `Mis à jour à ${at.toLocaleTimeString('fr-FR')}` : 'Chargement…'}</span>
        <button type="button" onClick={refresh} className="rounded border border-slate-400 px-3 py-1">Rafraîchir</button>
      </div>
      {lost && (
        <p role="alert" className="rounded bg-red-100 px-4 py-2 text-red-900">
          Connexion au serveur perdue. {at ? 'Les valeurs affichées datent de la dernière mise à jour.' : 'Nouvel essai en cours.'}
        </p>
      )}
      {data && (
        <div className={lost ? 'space-y-4 opacity-60' : 'space-y-4'}>
          {data.queue.reason && (
            <p role="status" className={`rounded px-4 py-2 ${data.queue.blocked ? 'bg-amber-100 text-amber-900' : 'bg-sky-100 text-sky-900'}`}>
              <strong>{data.queue.blocked ? 'File bloquée. ' : 'File en attente. '}</strong>{blockMessage(data.queue.reason)}
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Card title="Workers prêts" value={`${count('ready')} / ${workers.length}`}
              detail={`${count('busy')} occupé(s), ${count('offline')} hors ligne`} />
            <Card title="Jobs en file" value={data.jobs.queued ?? 0} detail={`${activeJobs(data.jobs)} en cours`} />
            <Card title="Jobs terminés" value={data.jobs.completed ?? 0}
              detail={`${data.jobs.failed ?? 0} échoué(s), ${data.jobs.cancelled ?? 0} annulé(s)`} />
            <Card title="Stockage" value={formatBytes(data.storage.bytes)} detail={`${data.storage.assets} asset(s)`} />
          </div>
          <Table title="Workers" empty="Aucun worker enregistré."
            headings={['Nom', 'État', 'Version', 'GPU', 'VRAM', 'RAM', 'Disque libre', 'Température', 'Dernier contact']}
            rows={workers.map((worker) => {
              // Measures of a silent worker are old: they are not shown as current.
              const metrics = worker.status === 'offline' ? null : worker.metrics;
              return (
                <tr key={worker.id}>
                  <th scope="row" className={cell}>{worker.label}</th>
                  <td className={cell}>
                    <span className={`rounded px-2 py-0.5 ${TONE[worker.status]}`}>{WORKER_STATUS[worker.status]}</span>
                    {worker.status === 'unavailable' && worker.reason && <span className="ml-2 text-slate-600">{worker.reason}</span>}
                  </td>
                  <td className={cell}>{worker.version ?? '—'}</td>
                  <td className={cell}>{formatPercent(metrics?.gpuPercent)}</td>
                  <td className={cell}>{formatUse(metrics?.vramUsedBytes, metrics?.vramTotalBytes)}</td>
                  <td className={cell}>{formatUse(metrics?.ramUsedBytes, metrics?.ramTotalBytes)}</td>
                  <td className={cell}>{formatBytes(metrics?.diskFreeBytes)}</td>
                  <td className={cell}>{typeof metrics?.gpuTemperatureC === 'number' ? `${metrics.gpuTemperatureC} °C` : '—'}</td>
                  <td className={cell}>{worker.lastSeenAt ? time(worker.lastSeenAt) : 'Jamais'}</td>
                </tr>
              );
            })} />
          <Table title="Activité récente" empty="Aucun job." headings={['Job', 'Application', 'Opération', 'État', 'Mis à jour']}
            rows={data.recent.map((job) => (
              <tr key={job.id}>
                <th scope="row" className={`${cell} font-mono`} title={job.id}>{job.id.slice(0, 8)}</th>
                <td className={cell}>{job.application}</td>
                <td className={cell}>{job.operationId} {job.operationVersion}</td>
                <td className={cell}>{JOB_STATE[job.state] ?? job.state}{job.errorCode ? ` (${job.errorCode})` : ''}</td>
                <td className={cell}>{time(job.updatedAt)}</td>
              </tr>
            ))} />
          <p className="text-sm text-slate-600">Serveur {data.version}</p>
        </div>
      )}
    </div>
  );
}
