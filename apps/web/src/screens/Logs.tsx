import { useState } from 'react';
import { LEVEL, logQuery, logsPath, NO_LOG_FILTER, type LogFilters } from '../log-data.ts';
import { usePolling } from '../usePolling.ts';
import { button, cell, field, JobLink, Live, Table, time } from '../ui.tsx';

type Entry = {
  id: string; at: string; level: string; source: string; code: string; message: string | null;
  jobId: string | null; attemptId: string | null; workerId: string | null;
};
type Action = { id: string; at: string; type: string; targetId: string | null; admin: string | null; ip: string | null };
type Page<T> = { items: T[]; nextCursor: string | null };

/** Previous and next page. The cursors passed are kept; the last one is the page shown. */
function Pages({ pages, next, setPages }: { pages: string[]; next: string | null; setPages: (pages: string[]) => void }) {
  return (
    <div className="flex gap-2">
      {pages.length > 0 && <button type="button" className={button} onClick={() => setPages(pages.slice(0, -1))}>Page précédente</button>}
      {next && <button type="button" className={button} onClick={() => setPages([...pages, next])}>Page suivante</button>}
    </div>
  );
}

function Journal({ jobId, onExpired }: { jobId: string; onExpired: () => void }) {
  const [filters, setFilters] = useState<LogFilters>({ ...NO_LOG_FILTER, jobId });
  const [pages, setPages] = useState<string[]>([]);
  const { data, at, lost, refresh } = usePolling<Page<Entry>>(logsPath(filters, pages.at(-1)), onExpired);
  const filter = (changes: Partial<LogFilters>) => {
    setFilters((previous) => ({ ...previous, ...changes }));
    setPages([]);
  };
  const identifier = (name: 'jobId' | 'attemptId' | 'workerId', label: string) => (
    <label>{label}{' '}
      <input value={filters[name]} onChange={(event) => filter({ [name]: event.target.value })} placeholder="identifiant complet"
        className={`${field} w-80 max-w-full font-mono`} />
    </label>
  );

  return (
    <div className="space-y-4">
      <Live at={at} lost={lost} refresh={refresh} />
      <div className="flex flex-wrap gap-3 text-sm">
        <label>Niveau{' '}
          <select value={filters.level} onChange={(event) => filter({ level: event.target.value })} className={field}>
            <option value="">Tous</option>
            {Object.entries(LEVEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label>Source{' '}
          <select value={filters.source} onChange={(event) => filter({ source: event.target.value })} className={field}>
            <option value="">Toutes</option>
            <option value="job">Jobs</option>
            <option value="attempt">Tentatives</option>
            <option value="webhook">Webhooks</option>
            <option value="server">Serveur</option>
          </select>
        </label>
        {identifier('jobId', 'Job')}
        {identifier('attemptId', 'Tentative')}
        {identifier('workerId', 'Worker')}
        <a href={`/api/v1/admin/logs/export?${logQuery(filters)}`} download className={button}>Exporter</a>
      </div>
      {data && (
        <>
          <Table title="Entrées, les plus récentes d’abord" empty="Aucune entrée."
            headings={['Date', 'Niveau', 'Événement', 'Job', 'Tentative', 'Worker', 'Code']}
            rows={data.items.map((entry) => (
              <tr key={entry.id}>
                <td className={cell}>{time(entry.at)}</td>
                <td className={`${cell} ${entry.level === 'error' ? 'text-red-800' : ''}`}>{LEVEL[entry.level] ?? entry.level}</td>
                <td className={cell}>{entry.code}</td>
                <td className={cell}>{entry.jobId ? <JobLink id={entry.jobId} /> : '—'}</td>
                <td className={`${cell} font-mono`} title={entry.attemptId ?? ''}>{entry.attemptId?.slice(0, 8) ?? '—'}</td>
                <td className={cell}>
                  {entry.workerId ? <a href={`#/workers/${entry.workerId}`} className="font-mono text-sky-800 underline">{entry.workerId.slice(0, 8)}</a> : '—'}
                </td>
                <td className={cell}>{entry.message ?? '—'}</td>
              </tr>
            ))} />
          <Pages pages={pages} next={data.nextCursor} setPages={setPages} />
        </>
      )}
    </div>
  );
}

function Audit({ onExpired }: { onExpired: () => void }) {
  const [pages, setPages] = useState<string[]>([]);
  const cursor = pages.at(-1);
  const { data, at, lost, refresh } = usePolling<Page<Action>>(`/audit${cursor ? `?cursor=${cursor}` : ''}`, onExpired, 15_000);
  return (
    <div className="space-y-4">
      <Live at={at} lost={lost} refresh={refresh} />
      {data && (
        <>
          <Table title="Actions d’administration" empty="Aucune action." headings={['Date', 'Action', 'Cible', 'Administrateur', 'Adresse']}
            rows={data.items.map((action) => (
              <tr key={action.id}>
                <td className={cell}>{time(action.at)}</td>
                <td className={cell}>{action.type}</td>
                <td className={`${cell} font-mono`}>{action.targetId ?? '—'}</td>
                <td className={cell}>{action.admin ?? '—'}</td>
                <td className={cell}>{action.ip ?? '—'}</td>
              </tr>
            ))} />
          <Pages pages={pages} next={data.nextCursor} setPages={setPages} />
        </>
      )}
    </div>
  );
}

export function LogsScreen({ jobId, onExpired }: { jobId: string; onExpired: () => void }) {
  const [tab, setTab] = useState<'journal' | 'audit'>('journal');
  return (
    <div className="space-y-4">
      <div role="group" aria-label="Contenu" className="flex gap-2">
        {([['journal', 'Journal des jobs'], ['audit', 'Audit']] as const).map(([value, label]) => (
          <button key={value} type="button" aria-pressed={tab === value} onClick={() => setTab(value)}
            className={`${button} aria-pressed:border-slate-900 aria-pressed:font-semibold`}>{label}</button>
        ))}
      </div>
      {tab === 'journal' ? <Journal jobId={jobId} onExpired={onExpired} /> : <Audit onExpired={onExpired} />}
    </div>
  );
}
