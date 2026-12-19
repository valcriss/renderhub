import { useState } from 'react';
import { JOB_STATE } from '../dashboard-data.ts';
import { historyPath, type Job } from '../job-data.ts';
import { usePolling } from '../usePolling.ts';
import { button, cell, field, JobLink, Live, Table, time } from '../ui.tsx';

export function HistoryScreen({ onExpired }: { onExpired: () => void }) {
  const [filters, setFilters] = useState({ status: '', applicationId: '', operationId: '' });
  // The cursors of the pages gone through; the last one is the page on screen.
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const { data, at, lost, refresh } = usePolling<{ items: Job[]; nextCursor: string | null }>(
    historyPath({ ...filters, ...(cursor && { cursor }) }), onExpired,
  );
  const applications = usePolling<{ items: { id: string; name: string }[] }>('/applications', onExpired, 60_000);

  const change = (name: keyof typeof filters, value: string) => {
    setFilters((previous) => ({ ...previous, [name]: value }));
    setCursors([]);
  };

  return (
    <div className="space-y-4">
      <Live at={at} lost={lost} refresh={refresh} />
      <div className="flex flex-wrap gap-3 text-sm">
        <label>État{' '}
          <select value={filters.status} onChange={(event) => change('status', event.target.value)} className={field}>
            <option value="">Tous</option>
            {Object.entries(JOB_STATE).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label>Application{' '}
          <select value={filters.applicationId} onChange={(event) => change('applicationId', event.target.value)} className={field}>
            <option value="">Toutes</option>
            {applications.data?.items.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <label>Opération (identifiant exact){' '}
          <input type="search" value={filters.operationId} maxLength={128}
            onChange={(event) => change('operationId', event.target.value.trim())} className={field} />
        </label>
      </div>
      {data && (
        <>
          <Table title="Jobs, du plus récent au plus ancien" empty="Aucun job ne correspond."
            headings={['Job', 'Application', 'Opération', 'État', 'Essais', 'Créé', 'Mis à jour']}
            rows={data.items.map((job) => (
              <tr key={job.id}>
                <th scope="row" className={cell}><JobLink id={job.id} /></th>
                <td className={cell}>{job.application}</td>
                <td className={cell}>{job.operationId} {job.version}</td>
                <td className={cell}>{JOB_STATE[job.status] ?? job.status}{job.error ? ` (${job.error.code})` : ''}</td>
                <td className={cell}>{job.attempt}</td>
                <td className={cell}>{time(job.createdAt)}</td>
                <td className={cell}>{time(job.updatedAt)}</td>
              </tr>
            ))} />
          <div className="flex gap-3">
            <button type="button" className={button} disabled={cursors.length === 0}
              onClick={() => setCursors((previous) => previous.slice(0, -1))}>Plus récents</button>
            <button type="button" className={button} disabled={!data.nextCursor}
              onClick={() => setCursors((previous) => [...previous, data.nextCursor!])}>Plus anciens</button>
          </div>
        </>
      )}
    </div>
  );
}
