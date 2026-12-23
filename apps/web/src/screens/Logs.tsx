import { useState } from 'react';
import { Badge, Button, Radio, TextInput } from '@valcriss/backoffice-ds-ui';
import { LEVEL, logQuery, logsPath, NO_LOG_FILTER, type LogFilters } from '../log-data.ts';
import { usePolling } from '../usePolling.ts';
import { Choice, DataTable, Help, JobLink, Live, time } from '../ui.tsx';

const LEVEL_TONE = { info: 'secondary', warn: 'warning', error: 'danger' } as const;

type Entry = {
  id: string; at: string; level: string; source: string; code: string; message: string | null;
  jobId: string | null; attemptId: string | null; workerId: string | null;
};
type Action = { id: string; at: string; type: string; targetId: string | null; admin: string | null; ip: string | null };
type Page<T> = { items: T[]; nextCursor: string | null };

/** Previous and next page. The cursors passed are kept; the last one is the page shown. */
function Pages({ pages, next, setPages }: { pages: string[]; next: string | null; setPages: (pages: string[]) => void }) {
  return (
    <div className="row">
      {pages.length > 0 && <Button onPress={() => setPages(pages.slice(0, -1))}>Page précédente</Button>}
      {next && <Button onPress={() => setPages([...pages, next])}>Page suivante</Button>}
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
  const identifier = (name: 'jobId' | 'attemptId' | 'workerId', label: string, description: string) => (
    <TextInput label={label} description={description} value={filters[name]} onChange={(value) => filter({ [name]: value })} placeholder="identifiant complet" />
  );

  return (
    <div className="stack">
      <Live at={at} lost={lost} refresh={refresh} />
      <div className="fields">
        <Choice label="Niveau" description="Gravité de l’événement." blank="Tous" value={filters.level} change={(value) => filter({ level: value })}
          options={Object.entries(LEVEL).map(([id, label]) => ({ id, label }))} />
        <Choice label="Source" description="Ce qui a écrit la ligne." blank="Toutes" value={filters.source} change={(value) => filter({ source: value })}
          options={[{ id: 'job', label: 'Jobs' }, { id: 'attempt', label: 'Tentatives' }, { id: 'webhook', label: 'Webhooks' }, { id: 'server', label: 'Serveur' }]} />
        {identifier('jobId', 'Job', 'Identifiant d’une demande.')}
        {identifier('attemptId', 'Tentative', 'Identifiant d’un essai du job.')}
        {identifier('workerId', 'Worker', 'Identifiant d’un PC.')}
      </div>
      <div className="row">
        <a href={`/api/v1/admin/logs/export?${logQuery(filters)}`} download>Exporter</a>
        <Help about="Exporter" text="Télécharge les lignes qui correspondent aux filtres." />
      </div>
      {data && (
        <>
          <DataTable title="Entrées, les plus récentes d’abord" help="Journal technique. Événement : nom de ce qui s’est passé ; Code : message associé." empty="Aucune entrée."
            headings={['Date', 'Niveau', 'Événement', 'Job', 'Tentative', 'Worker', 'Code']}
            rows={data.items.map((entry) => ({
              id: entry.id,
              cells: [
                time(entry.at),
                <Badge variant={LEVEL_TONE[entry.level as keyof typeof LEVEL_TONE] ?? 'secondary'} isFullWidth>{LEVEL[entry.level] ?? entry.level}</Badge>,
                entry.code,
                entry.jobId ? <JobLink id={entry.jobId} /> : '—',
                <span className="mono" title={entry.attemptId ?? ''}>{entry.attemptId?.slice(0, 8) ?? '—'}</span>,
                entry.workerId ? <a href={`#/workers/${entry.workerId}`} className="mono">{entry.workerId.slice(0, 8)}</a> : '—',
                entry.message ?? '—',
              ],
            }))} />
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
    <div className="stack">
      <Live at={at} lost={lost} refresh={refresh} />
      {data && (
        <>
          <DataTable title="Actions d’administration" help="Qui a changé quoi dans la console, et depuis quelle adresse réseau." empty="Aucune action." headings={['Date', 'Action', 'Cible', 'Administrateur', 'Adresse']}
            rows={data.items.map((action) => ({
              id: action.id,
              cells: [time(action.at), action.type, <span className="mono">{action.targetId ?? '—'}</span>, action.admin ?? '—', action.ip ?? '—'],
            }))} />
          <Pages pages={pages} next={data.nextCursor} setPages={setPages} />
        </>
      )}
    </div>
  );
}

export function LogsScreen({ jobId, onExpired }: { jobId: string; onExpired: () => void }) {
  const [tab, setTab] = useState('journal');
  return (
    <div className="stack">
      <Radio label="Contenu" description="Journal : ce que font les jobs. Audit : ce que font les administrateurs." value={tab} onChange={setTab}
        options={[{ value: 'journal', label: 'Journal des jobs' }, { value: 'audit', label: 'Audit' }]} />
      {tab === 'journal' ? <Journal jobId={jobId} onExpired={onExpired} /> : <Audit onExpired={onExpired} />}
    </div>
  );
}
