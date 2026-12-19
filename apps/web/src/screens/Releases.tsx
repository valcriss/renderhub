import { useState, type FormEvent } from 'react';
import { api, upload } from '../api.ts';
import { usePolling } from '../usePolling.ts';
import { button, cell, ConfirmButton, field, Live, refusal, Table, time } from '../ui.tsx';
import type { Worker } from '../worker-data.ts';

type Release = { version: string; complete: boolean; createdAt: string };
type Deployment = { id: string; worker: string; version: string; status: string; errorCode: string | null; updatedAt: string };

const STATUS: Record<string, string> = {
  pending: 'En attente de l’agent', downloading: 'Téléchargement', installing: 'Installation', succeeded: 'Réussie',
  rolled_back: 'Annulée par l’agent : ancienne version restaurée', failed: 'Échouée', cancelled: 'Annulée',
};
const OPEN = ['pending', 'downloading', 'installing'];
const PROGRAMS = ['renderhub-agent.exe', 'renderhub-agentw.exe'];
const FILES = ['release.json', 'release.sig', ...PROGRAMS];

export function ReleasesScreen({ csrf, onExpired }: { csrf: string; onExpired: () => void }) {
  const releases = usePolling<{ serverVersion: string; items: Release[] }>('/releases', onExpired);
  const deployments = usePolling<{ items: Deployment[] }>('/deployments', onExpired);
  const workers = usePolling<{ items: Worker[] }>('/workers', onExpired);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const refresh = () => { releases.refresh(); deployments.refresh(); workers.refresh(); };

  const server = releases.data?.serverVersion;
  const ready = releases.data?.items.some((release) => release.version === server && release.complete);
  const late = (workers.data?.items ?? []).filter((worker) => worker.kind === 'agent' && worker.version && worker.version !== server);
  const updating = new Set(deployments.data?.items.filter((item) => OPEN.includes(item.status)).map((item) => item.worker));
  const [excluded, setExcluded] = useState<string[]>([]);
  const chosen = late.filter((worker) => !updating.has(worker.label) && !excluded.includes(worker.id));

  // One after the other, so that a refusal names its worker and leaves the others done.
  async function deploy() {
    const refused: string[] = [];
    for (const worker of chosen) {
      await api('POST', '/deployments', { csrf, body: { version: server, workerId: worker.id } })
        .catch((failed: unknown) => refused.push(`${worker.label} : ${refusal(failed)}`));
    }
    setError(refused.join(' '));
    refresh();
  }

  async function load(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const chosen = [...(new FormData(form).getAll('files') as File[])];
    const files = new Map(chosen.map((file) => [file.name, file]));
    const missing = FILES.filter((name) => !files.has(name));
    if (missing.length > 0) return setError(`Fichiers manquants : ${missing.join(', ')}.`);
    setError('');
    setSending(true);
    try {
      const { version } = await api<{ version: string }>('POST', '/releases', {
        csrf, body: { manifest: await files.get('release.json')!.text(), signature: (await files.get('release.sig')!.text()).trim() },
      });
      for (const name of PROGRAMS) await upload(`/releases/${version}/files/${name}`, files.get(name)!, csrf);
      await api('POST', `/releases/${version}/complete`, { csrf });
      form.reset();
    } catch (failed) {
      setError(refusal(failed));
    }
    setSending(false);
    refresh();
  }

  return (
    <div className="space-y-4">
      <Live at={releases.at} lost={releases.lost} refresh={refresh} />
      {server && <p className="text-sm">Version du serveur : <strong>{server}</strong>. Seule cette version peut être déployée.</p>}
      <form onSubmit={load} className="flex flex-wrap items-center gap-3 text-sm">
        <label>Version signée ({FILES.join(', ')}){' '}
          <input name="files" type="file" multiple required className={field} />
        </label>
        <button type="submit" className={button} disabled={sending}>{sending ? 'Envoi…' : 'Importer'}</button>
        {error && <span role="alert" className="text-red-700">{error}</span>}
      </form>
      {releases.data && (
        <Table title="Versions importées" empty="Aucune version importée." headings={['Version', 'État', 'Importée le']}
          rows={releases.data.items.map((release) => (
            <tr key={release.version}>
              <th scope="row" className={cell}>{release.version}</th>
              <td className={cell}>{release.complete ? 'Prête' : 'Incomplète : à importer de nouveau'}</td>
              <td className={cell}>{time(release.createdAt)}</td>
            </tr>
          ))} />
      )}
      {workers.data && (
        <>
          <Table title="Workers à mettre à jour" empty="Tous les agents connus ont la version du serveur."
            headings={['Mettre à jour', 'Worker', 'Version']}
            rows={late.map((worker) => (
              <tr key={worker.id}>
                <td className={cell}>
                  {updating.has(worker.label) ? 'En cours' : (
                    <input type="checkbox" aria-label={`Mettre à jour ${worker.label}`} checked={!excluded.includes(worker.id)}
                      onChange={(event) => setExcluded(event.target.checked
                        ? excluded.filter((id) => id !== worker.id) : [...excluded, worker.id])} />
                  )}
                </td>
                <th scope="row" className={cell}>{worker.label}</th>
                <td className={cell}>{worker.version}</td>
              </tr>
            ))} />
          {late.length > 0 && !ready && <p className="text-sm">Importez d’abord la version {server}.</p>}
          {ready && chosen.length > 0 && (
            <ConfirmButton label={`Mettre à jour ${chosen.length} worker(s) vers ${server}`}
              question={`Ne plus donner de tâche à ${chosen.map((worker) => worker.label).join(', ')}, puis mettre à jour ?`}
              act={deploy} />
          )}
        </>
      )}
      {deployments.data && (
        <Table title="Mises à jour" empty="Aucune mise à jour demandée." headings={['Worker', 'Version', 'État', 'Code', 'Dernière nouvelle', '']}
          rows={deployments.data.items.map((deployment) => (
            <tr key={deployment.id}>
              <th scope="row" className={cell}>{deployment.worker}</th>
              <td className={cell}>{deployment.version}</td>
              <td className={cell}>{STATUS[deployment.status] ?? deployment.status}</td>
              <td className={cell}>{deployment.errorCode ?? '—'}</td>
              <td className={cell}>{time(deployment.updatedAt)}</td>
              <td className={cell}>
                {OPEN.includes(deployment.status) && (
                  <ConfirmButton label="Annuler" question="Rendre les tâches à ce worker sans le mettre à jour ?"
                    act={async () => {
                      await api('DELETE', `/deployments/${deployment.id}`, { csrf });
                      refresh();
                    }} />
                )}
              </td>
            </tr>
          ))} />
      )}
    </div>
  );
}
