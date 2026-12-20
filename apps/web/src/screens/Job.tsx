import { useState } from 'react';
import { api } from '../api.ts';
import { blockMessage, formatBytes, JOB_STATE } from '../dashboard-data.ts';
import { canCancel, canRetry, type Job, type JobDetail } from '../job-data.ts';
import { usePolling } from '../usePolling.ts';
import { button, cell, ConfirmButton, JobLink, Live, Table, time } from '../ui.tsx';

const ATTEMPT: Record<string, string> = {
  active: 'En cours', succeeded: 'Réussi', failed: 'Échoué', cancelled: 'Annulé', expired: 'Bail expiré',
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
      <>
        <button type="button" className={button} onClick={prepare}>Obtenir les liens</button>
        {error && <span role="alert" className="ml-2 text-red-700">Lien indisponible.</span>}
      </>
    );
  }
  return (
    <span className="space-x-3">
      <a href={links.download} rel="noreferrer" className="text-sky-800 underline">Télécharger</a>
      {links.preview && <a href={links.preview} target="_blank" rel="noreferrer" className="text-sky-800 underline">Aperçu</a>}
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
    <div className="space-y-4">
      <p className="text-sm"><a href="#/history" className="text-sky-800 underline">← Historique</a></p>
      <Live at={at} lost={lost} refresh={refresh} />
      {job && (
        <>
          <section className="rounded border border-slate-200 bg-white p-4">
            <h2 className="font-mono text-sm break-all">{job.id}</h2>
            <a href={`#/logs/${job.id}`} className="text-sm text-sky-800 underline">Journal de ce job</a>
            <p className="text-xl font-semibold">
              {JOB_STATE[job.status] ?? job.status}
              {job.progress !== null && !canRetry(job) ? ` — ${Math.round(job.progress)} %` : ''}
              {job.cancelRequested && !canRetry(job) ? ' — annulation demandée' : ''}
            </p>
            <dl className="mt-2 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
              <dt className="text-slate-600">Application</dt><dd>{job.application}</dd>
              <dt className="text-slate-600">Opération</dt><dd>{job.operationId}, version {job.version}</dd>
              <dt className="text-slate-600">Créé</dt><dd>{time(job.createdAt)}</dd>
              <dt className="text-slate-600">Terminé</dt><dd>{time(job.completedAt)}</dd>
              {job.queuePosition !== null && <><dt className="text-slate-600">Position</dt><dd>{job.queuePosition}</dd></>}
              {job.blockedReason && (
                <><dt className="text-slate-600">Attente</dt>
                  <dd>{job.blockedReason === 'queue_head_blocked' ? 'Derrière un job bloqué' : blockMessage(job.blockedReason)}</dd></>
              )}
              {job.retryAt && <><dt className="text-slate-600">Nouvel essai après</dt><dd>{time(job.retryAt)}</dd></>}
              {job.retryOf && <><dt className="text-slate-600">Relance de</dt><dd><JobLink id={job.retryOf} /></dd></>}
              {job.retries.length > 0 && (
                <><dt className="text-slate-600">Relancé par</dt>
                  <dd className="space-x-2">{job.retries.map((id) => <JobLink key={id} id={id} />)}</dd></>
              )}
              {job.error && (
                <><dt className="text-slate-600">Erreur</dt>
                  <dd className="text-red-800">{job.error.code} : {job.error.message}</dd></>
              )}
            </dl>
            <div className="mt-3 flex flex-wrap gap-3">
              {canCancel(job) && <ConfirmButton label="Annuler le job" question="Annuler ce job ?" act={cancel} />}
              {canRetry(job) && (job.operationId === 'elevenlabs.text-to-speech'
                ? <p>Pour relancer cette synthèse payante, soumettez une nouvelle demande et confirmez son coût.</p>
                : <ConfirmButton label="Relancer" question="Créer un nouveau job avec la même demande ?" act={retry} />)}
            </div>
          </section>
          <section className="rounded border border-slate-200 bg-white p-4">
            <h2 className="font-semibold">Paramètres</h2>
            <pre className="mt-2 max-h-80 overflow-auto text-sm whitespace-pre-wrap break-all">{JSON.stringify(job.parameters, null, 2)}</pre>
          </section>
          <Table title="Entrées" empty="Aucun fichier en entrée." headings={['Nom', 'Fichier', 'Taille', 'Liens']}
            rows={job.inputs.map((input, index) => (
              <tr key={`${input.name}-${index}`}>
                <th scope="row" className={cell}>{input.name}</th>
                <td className={cell}>{input.fileName}</td>
                <td className={cell}>{formatBytes(input.sizeBytes)}</td>
                <td className={cell}>
                  {input.state === 'ready'
                    ? <FileLinks jobId={job.id} assetId={input.assetId} contentType={input.contentType} onExpired={onExpired} />
                    : 'Fichier supprimé'}
                </td>
              </tr>
            ))} />
          <Table title="Sorties" empty="Aucun résultat." headings={['Nom', 'Type', 'Taille', 'Liens']}
            rows={job.outputs.map((output) => (
              <tr key={output.assetId}>
                <th scope="row" className={cell}>{output.name}</th>
                <td className={cell}>{output.contentType}</td>
                <td className={cell}>{formatBytes(output.sizeBytes)}</td>
                <td className={cell}>
                  <FileLinks jobId={job.id} assetId={output.assetId} contentType={output.contentType} onExpired={onExpired} />
                </td>
              </tr>
            ))} />
          <Table title="Essais" empty="Aucun worker n’a encore pris ce job."
            headings={['Numéro', 'Worker', 'État', 'Début', 'Fin', 'Erreur']}
            rows={job.attempts.map((attempt) => (
              <tr key={attempt.ordinal}>
                <th scope="row" className={cell}>{attempt.ordinal}</th>
                <td className={cell}>{attempt.worker}</td>
                <td className={cell}>{ATTEMPT[attempt.status] ?? attempt.status}</td>
                <td className={cell}>{time(attempt.startedAt)}</td>
                <td className={cell}>{time(attempt.endedAt)}</td>
                <td className={cell}>{attempt.errorCode ?? ''}</td>
              </tr>
            ))} />
        </>
      )}
    </div>
  );
}
