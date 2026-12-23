import { useState } from 'react';
import { Button, TextInput } from '@valcriss/backoffice-ds-ui';
import { JOB_STATE } from '../dashboard-data.ts';
import { historyPath, type Job } from '../job-data.ts';
import { usePolling } from '../usePolling.ts';
import { Choice, DataTable, JobLink, JobStatus, Live, time } from '../ui.tsx';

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
    <div className="stack">
      <Live at={at} lost={lost} refresh={refresh} />
      <div className="fields">
        <Choice label="État" description="Issue ou étape du job." blank="Tous" value={filters.status} change={(value) => change('status', value)}
          options={Object.entries(JOB_STATE).map(([id, label]) => ({ id, label }))} />
        <Choice label="Application" description="Le logiciel qui a fait la demande." blank="Toutes" value={filters.applicationId} change={(value) => change('applicationId', value)}
          options={(applications.data?.items ?? []).map((item) => ({ id: item.id, label: item.name }))} />
        <TextInput label="Opération (identifiant exact)" description="Nom technique, par exemple comfyui.text-to-image." value={filters.operationId}
          onChange={(value) => change('operationId', value.trim())} />
      </div>
      {data && (
        <>
          <DataTable title="Jobs, du plus récent au plus ancien" help="Job : une demande, désignée par le début de son identifiant. Essais : combien de fois elle a été tentée." empty="Aucun job ne correspond."
            headings={['Job', 'Application', 'Opération', 'État', 'Essais', 'Créé', 'Mis à jour']}
            rows={data.items.map((job) => ({
              id: job.id,
              cells: [
                <JobLink id={job.id} />, job.application, `${job.operationId} ${job.version}`,
                <JobStatus state={job.status} detail={job.error?.code} />,
                job.attempt, time(job.createdAt), time(job.updatedAt),
              ],
            }))} />
          <div className="row">
            <Button isDisabled={cursors.length === 0} onPress={() => setCursors((previous) => previous.slice(0, -1))}>Plus récents</Button>
            <Button isDisabled={!data.nextCursor} onPress={() => setCursors((previous) => [...previous, data.nextCursor!])}>Plus anciens</Button>
          </div>
        </>
      )}
    </div>
  );
}
