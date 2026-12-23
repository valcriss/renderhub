import { useState } from 'react';
import { Checkbox, FileInput } from '@valcriss/backoffice-ds-ui';
import { api, upload } from '../api.ts';
import { usePolling } from '../usePolling.ts';
import { ConfirmButton, DataTable, DialogButton, Form, invalid, Live, Problem, refusal, Status, time } from '../ui.tsx';
import type { Tone } from '../dashboard-data.ts';
import type { Worker } from '../worker-data.ts';

type Release = { version: string; complete: boolean; createdAt: string };
type Deployment = { id: string; worker: string; version: string; status: string; errorCode: string | null; updatedAt: string };

const STATUS: Record<string, string> = {
  pending: 'En attente de l’agent', downloading: 'Téléchargement', installing: 'Installation', succeeded: 'Réussie',
  rolled_back: 'Annulée par l’agent', failed: 'Échouée', cancelled: 'Annulée',
};
const TONE: Record<string, Tone> = {
  pending: 'warning', downloading: 'primary', installing: 'primary', succeeded: 'success',
  rolled_back: 'danger', failed: 'danger', cancelled: 'secondary',
};
const OPEN = ['pending', 'downloading', 'installing'];
const PROGRAMS = ['renderhub-agent.exe', 'renderhub-agentw.exe'];
const FILES = ['release.json', 'release.sig', ...PROGRAMS];

function Import({ csrf, done, close }: { csrf: string; done: () => void; close: () => void }) {
  const [selected, setSelected] = useState<File[]>([]);
  return (
    <Form action="Importer" isDisabled={selected.length === 0} close={close} submit={async () => {
      const files = new Map(selected.map((file) => [file.name, file]));
      const missing = FILES.filter((name) => !files.has(name));
      if (missing.length > 0) throw invalid(`Fichiers manquants : ${missing.join(', ')}.`);
      try {
        const { version } = await api<{ version: string }>('POST', '/releases', {
          csrf, body: { manifest: await files.get('release.json')!.text(), signature: (await files.get('release.sig')!.text()).trim() },
        });
        for (const name of PROGRAMS) await upload(`/releases/${version}/files/${name}`, files.get(name)!, csrf);
        await api('POST', `/releases/${version}/complete`, { csrf });
        close();
      } finally {
        // A release left incomplete is shown as such.
        done();
      }
    }}>
      <FileInput label="Version signée" description={`Sélectionnez ensemble les fichiers ${FILES.join(', ')}. La signature prouve leur origine.`} multiple onChange={setSelected} />
    </Form>
  );
}

export function ReleasesScreen({ csrf, onExpired }: { csrf: string; onExpired: () => void }) {
  const releases = usePolling<{ serverVersion: string; items: Release[] }>('/releases', onExpired);
  const deployments = usePolling<{ items: Deployment[] }>('/deployments', onExpired);
  const workers = usePolling<{ items: Worker[] }>('/workers', onExpired);
  const [error, setError] = useState('');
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

  return (
    <div className="stack">
      <Live at={releases.at} lost={releases.lost} refresh={refresh} />
      {server && <p>Version du serveur : <strong>{server}</strong>. Seule cette version peut être déployée.</p>}
      <div className="row">
        <DialogButton label="Importer une version" help="Ajoute au serveur une nouvelle version de l’agent, le programme installé sur les PC." variant="primary">
          {(close) => <Import csrf={csrf} done={refresh} close={close} />}
        </DialogButton>
      </div>
      <Problem>{error}</Problem>
      {releases.data && (
        <DataTable title="Versions importées" help="Une version est « prête » quand tous ses fichiers ont été reçus." empty="Aucune version importée." headings={['Version', 'État', 'Importée le']}
          rows={releases.data.items.map((release) => ({
            id: release.version,
            cells: [
              release.version,
              release.complete ? <Status tone="success" label="Prête" />
                : <Status tone="danger" label="Incomplète" detail="À importer de nouveau" />,
              time(release.createdAt),
            ],
          }))} />
      )}
      {workers.data && (
        <>
          <DataTable title="Workers à mettre à jour" help="PC dont l’agent n’a pas la version du serveur : ils ne reçoivent plus de job." empty="Tous les agents connus ont la version du serveur."
            headings={['Worker', 'Version', 'Mettre à jour']}
            rows={late.map((worker) => ({
              id: worker.id,
              cells: [
                worker.label, worker.version,
                updating.has(worker.label) ? <Status tone="primary" label="En cours" /> : (
                  <Checkbox label={`Mettre à jour ${worker.label}`} description="Décochez pour le laisser tel quel." isSelected={!excluded.includes(worker.id)}
                    onChange={(checked) => setExcluded(checked ? excluded.filter((id) => id !== worker.id) : [...excluded, worker.id])} />
                ),
              ],
            }))} />
          {late.length > 0 && !ready && <p>Importez d’abord la version {server}.</p>}
          {ready && chosen.length > 0 && (
            <div className="row">
              <ConfirmButton label={`Mettre à jour ${chosen.length} worker(s) vers ${server}`} variant="primary"
                question={`Ne plus donner de tâche à ${chosen.map((worker) => worker.label).join(', ')}, puis mettre à jour ?`}
                act={deploy} />
            </div>
          )}
        </>
      )}
      {deployments.data && (
        <DataTable title="Mises à jour" help="Suivi de chaque mise à jour. En cas d’échec, l’agent reprend l’ancienne version. Code : cause de l’échec." empty="Aucune mise à jour demandée." headings={['Worker', 'Version', 'État', 'Code', 'Dernière nouvelle', 'Action']}
          rows={deployments.data.items.map((deployment) => ({
            id: deployment.id,
            cells: [
              deployment.worker, deployment.version,
              <Status tone={TONE[deployment.status]} label={STATUS[deployment.status] ?? deployment.status}
                detail={deployment.status === 'rolled_back' ? 'Ancienne version restaurée' : undefined} />,
              deployment.errorCode ?? '—', time(deployment.updatedAt),
              OPEN.includes(deployment.status) ? (
                <ConfirmButton label="Annuler" question="Rendre les tâches à ce worker sans le mettre à jour ?"
                  act={async () => { await api('DELETE', `/deployments/${deployment.id}`, { csrf }); refresh(); }} />
              ) : '',
            ],
          }))} />
      )}
    </div>
  );
}
