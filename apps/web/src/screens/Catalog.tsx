import { useEffect, useState } from 'react';
import { Checkbox, TextArea } from '@valcriss/backoffice-ds-ui';
import { api } from '../api.ts';
import { formatBytes } from '../dashboard-data.ts';
import { usePolling } from '../usePolling.ts';
import { Choice, ConfirmButton, DataTable, DialogButton, Form, invalid, Live, Problem, refusal, Status } from '../ui.tsx';
import { keyOf, type CatalogItem } from '../worker-data.ts';

type Kind = 'providers' | 'models';
type Manifest = { license?: string; licenseEvidence?: string; source?: string; files: { url: string; sizeBytes: number }[] };
const STATUS = { draft: 'Brouillon', approved: 'Publié', deprecated: 'Obsolète' } as const;
const TONE = { draft: 'warning', approved: 'success', deprecated: 'secondary' } as const;
const address = (kind: Kind, item: CatalogItem) => `/${kind}/${encodeURIComponent(item.id)}/versions/${encodeURIComponent(item.version)}`;

/** A manifest with what has to be read before publishing: licence, sources and size. */
function Review({ kind, item, csrf, done }: { kind: Kind; item: CatalogItem; csrf: string; done: () => void }) {
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [error, setError] = useState('');
  const [accepted, setAccepted] = useState(false);

  useEffect(() => {
    let stopped = false;
    api<Manifest>('GET', address(kind, item)).then(
      (found) => { if (!stopped) setManifest(found); },
      (failed) => { if (!stopped) setError(refusal(failed)); },
    );
    return () => { stopped = true; };
  }, [kind, item.id, item.version]);

  if (!manifest) return error ? <Problem>{error}</Problem> : <p role="status">Chargement…</p>;
  return (
    <div className="stack-tight">
      <p><strong>Licence :</strong> {manifest.license ?? '—'}</p>
      {manifest.licenseEvidence && <p><strong>Preuve :</strong> {manifest.licenseEvidence}</p>}
      <p>
        <strong>À télécharger :</strong> {manifest.files.length} fichier(s),{' '}
        {formatBytes(manifest.files.reduce((total, file) => total + file.sizeBytes, 0))}
      </p>
      <details>
        <summary>Manifeste complet</summary>
        <pre>{JSON.stringify(manifest, null, 2)}</pre>
      </details>
      {item.status === 'draft' && <Checkbox label="J’ai lu la licence et je l’accepte pour mes workers." isSelected={accepted} onChange={setAccepted} />}
      <div className="row">
        {item.status === 'draft' && accepted && (
          <ConfirmButton label="Publier" question="Publier cette version ? Elle ne sera plus modifiable." variant="primary"
            act={async () => { await api('POST', `${address(kind, item)}/publish`, { csrf, body: { licenseAccepted: true } }); done(); }} />
        )}
        {item.status === 'approved' && (
          <ConfirmButton label="Rendre obsolète" question="Plus aucun nouveau choix de cette version ?"
            act={async () => { await api('POST', `${address(kind, item)}/deprecate`, { csrf }); done(); }} />
        )}
      </div>
    </div>
  );
}

function Import({ csrf, done, close }: { csrf: string; done: () => void; close: () => void }) {
  const [kind, setKind] = useState<Kind>('providers');
  const [text, setText] = useState('');

  return (
    <Form action="Enregistrer en brouillon" isDisabled={!text.trim()} close={close} submit={async () => {
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw invalid('Le texte n’est pas du JSON.');
      }
      await api('POST', `/${kind}`, { csrf, body });
      done();
      close();
    }}>
      <Choice label="Type" description="Provider : un moteur de calcul. Modèle : les fichiers qu’il utilise." value={kind} change={(value) => setKind(value as Kind)}
        options={[{ id: 'providers', label: 'Provider' }, { id: 'models', label: 'Modèle' }]} />
      <TextArea label="Manifeste JSON" description="Fiche technique : fichiers à télécharger, empreintes et licence." value={text} onChange={setText} rows={12} isCode />
    </Form>
  );
}

export function CatalogScreen({ csrf, onExpired }: { csrf: string; onExpired: () => void }) {
  const providers = usePolling<{ items: CatalogItem[] }>('/providers', onExpired, 15_000);
  const models = usePolling<{ items: CatalogItem[] }>('/models', onExpired, 15_000);
  const [message, setMessage] = useState('');
  const refresh = () => {
    providers.refresh();
    models.refresh();
  };
  const lists = [['providers', 'Providers', providers.data], ['models', 'Modèles', models.data]] as const;

  return (
    <div className="stack">
      <Live at={models.at} lost={providers.lost || models.lost} refresh={refresh} />
      <div className="row">
        <DialogButton label="Importer un manifeste" help="Un manifeste est la fiche d’un moteur ou d’un modèle. Il reste en brouillon tant que vous ne le publiez pas." variant="primary" size="large">
          {(close) => <Import csrf={csrf} close={close}
            done={() => { setMessage('Brouillon enregistré. Examinez-le avant de le publier.'); refresh(); }} />}
        </DialogButton>
        {message && <span role="status">{message}</span>}
      </div>
      {/* The two tables share their column widths. */}
      <div className="stack aligned">
      {lists.map(([kind, title, data]) => data && (
        <DataTable key={kind} title={title}
          help={kind === 'providers' ? 'Les moteurs qui font le calcul. Seule une version publiée peut être installée.'
            : 'Les fichiers d’intelligence artificielle des moteurs. « Examiner » montre leur licence et leur taille.'} empty="Aucun manifeste." headings={['Identifiant', 'État', 'Détail']}
          rows={data.items.map((item) => ({
            id: keyOf(item.id, item.version),
            cells: [
              keyOf(item.id, item.version), <Status tone={TONE[item.status]} label={STATUS[item.status]} />,
              <DialogButton label="Examiner" title={keyOf(item.id, item.version)} size="large">
                {() => <Review key={item.status} kind={kind} item={item} csrf={csrf} done={refresh} />}
              </DialogButton>,
            ],
          }))} />
      ))}
      </div>
    </div>
  );
}
