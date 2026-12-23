import { useState } from 'react';
import { Button } from '@valcriss/backoffice-ds-ui';
import { api } from '../api.ts';
import { blockMessage, formatBytes, type Tone } from '../dashboard-data.ts';
import { canCancel, canRetry, type Job, type JobDetail } from '../job-data.ts';
import { usePolling } from '../usePolling.ts';
import { ConfirmButton, DataTable, JobHeadline, JobLink, Live, Problem, Section, Status, time } from '../ui.tsx';

const ATTEMPT: Record<string, string> = {
  active: 'En cours', succeeded: 'Réussi', failed: 'Échoué', cancelled: 'Annulé', expired: 'Bail expiré',
};
const ATTEMPT_TONE: Record<string, Tone> = {
  active: 'primary', succeeded: 'success', failed: 'danger', cancelled: 'secondary', expired: 'danger',
};
const PREVIEWABLE = /^(image|audio|video)\//;

/** The links are asked for when wanted: they expire after a few minutes. */
function FileLinks({ jobId, assetId, contentType, onExpired }: {
  jobId: string; assetId: string; contentType: string; onExpired: () => void;
}) {
  const [links, setLinks] = useState<{ download: string; preview: string | null } | null>(null);
  const [error, setError] = useState(false);

  async function prepare() {
    setError(false);
    const link = (disposition: string) =>
      api<{ url: string }>('GET', `/jobs/${jobId}/assets/${assetId}/download?disposition=${disposition}`);
    try {
      const [download, preview] = await Promise.all([
        link('attachment'), PREVIEWABLE.test(contentType) ? link('inline') : null,
      ]);
      setLinks({ download: download.url, preview: preview?.url ?? null });
    } catch (failed) {
      if ((failed as { status?: number }).status === 401) onExpired();
      else setError(true);
    }
  }

  if (!links) {
    return (
      <span className="row">
        <Button variant="ghost" onPress={prepare}>Obtenir les liens</Button>
        <Problem>{error ? 'Lien indisponible.' : ''}</Problem>
      </span>
    );
  }
  return (
    <span className="row">
      <a href={links.download} rel="noreferrer">Télécharger</a>
      {links.preview && <a href={links.preview} target="_blank" rel="noreferrer">Aperçu</a>}
    </span>
  );
}

export function JobScreen({ jobId, csrf, onExpired }: { jobId: string; csrf: string; onExpired: () => void }) {
  const { data: job, at, lost, refresh } = usePolling<JobDetail>(`/jobs/${encodeURIComponent(jobId)}`, onExpired);
  // One key per visit: a confirmation sent twice creates one job.
  const [retryKey, setRetryKey] = useState(() => crypto.randomUUID?.() ?? `console-${Date.now()}-${Math.random()}`);

  async function cancel() {
    await api('POST', `/jobs/${jobId}/cancel`, { csrf });
    refresh();
  }
  async function retry() {
    const created = await api<Job>('POST', `/jobs/${jobId}/retry`, { csrf, idempotencyKey: retryKey });
    setRetryKey(`${retryKey}+`);
    window.location.hash = `#/history/${created.id}`;
  }

  return (
    <div className="stack">
      <p><a href="#/history">← Historique</a></p>
      <Live at={at} lost={lost} refresh={refresh} />
      {job && (
        <>
          <Section>
            <h2 className="mono">{job.id}</h2>
            <p><a href={`#/logs/${job.id}`}>Journal de ce job</a></p>
            <JobHeadline job={job} note={job.cancelRequested && !canRetry(job) ? 'Annulation demandée' : undefined} />
            <dl className="details">
              <dt>Application</dt><dd>{job.application}</dd>
              <dt>Opération</dt><dd>{job.operationId}, version {job.version}</dd>
              <dt>Créé</dt><dd>{time(job.createdAt)}</dd>
              <dt>Terminé</dt><dd>{time(job.completedAt)}</dd>
              {job.queuePosition !== null && <><dt>Position</dt><dd>{job.queuePosition}</dd></>}
              {job.blockedReason && (
                <><dt>Attente</dt>
                  <dd>{job.blockedReason === 'queue_head_blocked' ? 'Derrière un job bloqué' : blockMessage(job.blockedReason)}</dd></>
              )}
              {job.retryAt && <><dt>Nouvel essai après</dt><dd>{time(job.retryAt)}</dd></>}
              {job.retryOf && <><dt>Relance de</dt><dd><JobLink id={job.retryOf} /></dd></>}
              {job.retries.length > 0 && (
                <><dt>Relancé par</dt>
                  <dd className="row">{job.retries.map((id) => <JobLink key={id} id={id} />)}</dd></>
              )}
              {job.error && <><dt>Erreur</dt><dd>{job.error.code} : {job.error.message}</dd></>}
            </dl>
            <div className="row">
              {canCancel(job) && <ConfirmButton label="Annuler le job" question="Annuler ce job ?" variant="danger" act={cancel} />}
              {canRetry(job) && (job.operationId === 'elevenlabs.text-to-speech'
                ? <p>Pour relancer cette synthèse payante, soumettez une nouvelle demande et confirmez son coût.</p>
                : <ConfirmButton label="Relancer" question="Créer un nouveau job avec la même demande ?" act={retry} />)}
            </div>
          </Section>
          <Section title="Paramètres" help="Les réglages envoyés avec la demande, au format technique JSON.">
            <pre>{JSON.stringify(job.parameters, null, 2)}</pre>
          </Section>
          <DataTable title="Entrées" help="Les fichiers fournis au job. Les liens de téléchargement expirent après quelques minutes." empty="Aucun fichier en entrée." headings={['Nom', 'Fichier', 'Taille', 'Liens']}
            rows={job.inputs.map((input, index) => ({
              id: `${input.name}-${index}`,
              cells: [
                input.name, input.fileName, formatBytes(input.sizeBytes),
                input.state === 'ready'
                  ? <FileLinks jobId={job.id} assetId={input.assetId} contentType={input.contentType} onExpired={onExpired} />
                  : 'Fichier supprimé',
              ],
            }))} />
          <DataTable title="Sorties" help="Les fichiers produits par le job." empty="Aucun résultat." headings={['Nom', 'Type', 'Taille', 'Liens']}
            rows={job.outputs.map((output) => ({
              id: output.assetId,
              cells: [
                output.name, output.contentType, formatBytes(output.sizeBytes),
                <FileLinks jobId={job.id} assetId={output.assetId} contentType={output.contentType} onExpired={onExpired} />,
              ],
            }))} />
          <DataTable title="Essais" help="Chaque tentative par un PC. « Bail expiré » : le PC n’a plus donné de nouvelles à temps." empty="Aucun worker n’a encore pris ce job."
            headings={['Numéro', 'Worker', 'État', 'Début', 'Fin', 'Erreur']}
            rows={job.attempts.map((attempt) => ({
              id: String(attempt.ordinal),
              cells: [
                attempt.ordinal, attempt.worker,
                <Status tone={ATTEMPT_TONE[attempt.status]} label={ATTEMPT[attempt.status] ?? attempt.status} />,
                time(attempt.startedAt), time(attempt.endedAt), attempt.errorCode ?? '',
              ],
            }))} />
        </>
      )}
    </div>
  );
}
