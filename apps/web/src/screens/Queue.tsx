import { useState } from 'react';
import { Badge, Search } from '@valcriss/backoffice-ds-ui';
import { api } from '../api.ts';
import { blockMessage } from '../dashboard-data.ts';
import { canCancel, matching, type Job } from '../job-data.ts';
import { usePolling } from '../usePolling.ts';
import { ConfirmButton, DataTable, Help, JobLink, JobProgress, JobStatus, Live, time } from '../ui.tsx';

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
    <div className="stack">
      <Live at={at} lost={lost} refresh={refresh} />
      {data && (
        <>
          <div className="row">
            <p>
              <Badge variant={data.paused || data.blocked ? 'warning' : 'success'}>
                {data.paused ? 'File en pause' : data.blocked ? 'File bloquée' : 'File active'}
              </Badge>
              {' '}{data.paused ? 'Aucun nouveau job n’est distribué ; les jobs en cours continuent.' : ''}
              {!data.paused && data.reason ? blockMessage(data.reason) : ''}
            </p>
            <Help about="File" text="Les jobs passent un par un, dans l’ordre d’arrivée. En pause, aucun nouveau job n’est distribué." />
            {data.paused
              ? <ConfirmButton key="resume" label="Reprendre la file" question="Reprendre la distribution des jobs ?" act={() => post('/queue/resume')} />
              : <ConfirmButton key="pause" label="Mettre en pause" question="Ne plus distribuer de nouveau job ?" act={() => post('/queue/pause')} />}
          </div>
          <Search label="Filtrer par application ou opération" description="Ne montre que les lignes qui contiennent ce texte." value={filter} onChange={setFilter} />
          <DataTable title="En cours et en reprise" help="Jobs qu’un PC traite, ou qui seront retentés après une panne. Essai : combien de fois le job a été tenté." empty="Aucun job en cours."
            headings={['Job', 'Application', 'Opération', 'État', 'Progression', 'Essai', 'Action']}
            rows={matching(data.active, filter).map((job) => ({
              id: job.id,
              cells: [
                <JobLink id={job.id} />, job.application, `${job.operationId} ${job.version}`,
                <JobStatus state={job.status} detail={job.retryAt ? `après ${time(job.retryAt)}` : undefined} />,
                job.progress === null ? '—' : <JobProgress id={job.id} value={job.progress} />, job.attempt, cancel(job),
              ],
            }))} />
          <DataTable title={`En attente (${data.total})`} help="Position : rang dans la file. Attente : ce qui empêche le job de démarrer." empty="Aucun job en attente."
            headings={['Position', 'Job', 'Application', 'Opération', 'Créé', 'Attente', 'Action']}
            rows={matching(data.queued, filter).map((job) => ({
              id: job.id,
              cells: [
                job.queuePosition, <JobLink id={job.id} />, job.application, `${job.operationId} ${job.version}`, time(job.createdAt),
                job.blockedReason === 'queue_head_blocked' ? 'Derrière un job bloqué'
                  : job.blockedReason ? blockMessage(job.blockedReason) : '',
                cancel(job),
              ],
            }))} />
          {data.total > data.queued.length && <p className="muted">Seuls les {data.queued.length} premiers jobs sont listés.</p>}
        </>
      )}
    </div>
  );
}
