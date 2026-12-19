import { useState } from 'react';
import { api } from '../api.ts';
import { blockMessage, JOB_STATE } from '../dashboard-data.ts';
import { canCancel, matching, type Job } from '../job-data.ts';
import { usePolling } from '../usePolling.ts';
import { cell, ConfirmButton, field, JobLink, Live, Table, time } from '../ui.tsx';

type Queue = { paused: boolean; blocked: boolean; reason: string | null; total: number; queued: Job[]; active: Job[] };

export function QueueScreen({ csrf, onExpired }: { csrf: string; onExpired: () => void }) {
  const { data, at, lost, refresh } = usePolling<Queue>('/queue', onExpired);
  const [filter, setFilter] = useState('');

  const post = async (path: string) => {
    await api('POST', path, { csrf });
    refresh();
  };
  const cancel = (job: Job) => canCancel(job)
    ? <ConfirmButton label="Annuler" question="Annuler ce job ?" act={() => post(`/jobs/${job.id}/cancel`)} />
    : job.cancelRequested ? 'Annulation demandée' : null;

  return (
    <div className="space-y-4">
      <Live at={at} lost={lost} refresh={refresh} />
      {data && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <p>
              <strong>{data.paused ? 'File en pause.' : 'File active.'}</strong>
              {' '}{data.paused ? 'Aucun nouveau job n’est distribué ; les jobs en cours continuent.' : ''}
              {!data.paused && data.reason ? `${data.blocked ? 'Bloquée : ' : ''}${blockMessage(data.reason)}` : ''}
            </p>
            {data.paused
              ? <ConfirmButton key="resume" label="Reprendre la file" question="Reprendre la distribution des jobs ?" act={() => post('/queue/resume')} />
              : <ConfirmButton key="pause" label="Mettre en pause" question="Ne plus distribuer de nouveau job ?" act={() => post('/queue/pause')} />}
          </div>
          <label className="block text-sm">Filtrer par application ou opération{' '}
            <input type="search" value={filter} onChange={(event) => setFilter(event.target.value)} className={field} />
          </label>
          <Table title={`En attente (${data.total})`} empty="Aucun job en attente."
            headings={['Position', 'Job', 'Application', 'Opération', 'Créé', 'Attente', 'Action']}
            rows={matching(data.queued, filter).map((job) => (
              <tr key={job.id}>
                <td className={cell}>{job.queuePosition}</td>
                <th scope="row" className={cell}><JobLink id={job.id} /></th>
                <td className={cell}>{job.application}</td>
                <td className={cell}>{job.operationId} {job.version}</td>
                <td className={cell}>{time(job.createdAt)}</td>
                <td className={cell}>
                  {job.blockedReason === 'queue_head_blocked' ? 'Derrière un job bloqué'
                    : job.blockedReason ? blockMessage(job.blockedReason) : ''}
                </td>
                <td className={cell}>{cancel(job)}</td>
              </tr>
            ))} />
          {data.total > data.queued.length && (
            <p className="text-sm text-slate-600">Seuls les {data.queued.length} premiers jobs sont listés.</p>
          )}
          <Table title="En cours et en reprise" empty="Aucun job en cours."
            headings={['Job', 'Application', 'Opération', 'État', 'Progression', 'Essai', 'Action']}
            rows={matching(data.active, filter).map((job) => (
              <tr key={job.id}>
                <th scope="row" className={cell}><JobLink id={job.id} /></th>
                <td className={cell}>{job.application}</td>
                <td className={cell}>{job.operationId} {job.version}</td>
                <td className={cell}>{JOB_STATE[job.status] ?? job.status}{job.retryAt ? ` après ${time(job.retryAt)}` : ''}</td>
                <td className={cell}>{job.progress === null ? '—' : `${Math.round(job.progress)} %`}</td>
                <td className={cell}>{job.attempt}</td>
                <td className={cell}>{cancel(job)}</td>
              </tr>
            ))} />
        </>
      )}
    </div>
  );
}
