import { useState } from 'react';
import { api } from '../api.ts';
import { formatBytes } from '../dashboard-data.ts';
import { usePolling } from '../usePolling.ts';
import { button, cell, ConfirmButton, field, Live, refusal, Table } from '../ui.tsx';
import { keyOf, type CatalogItem } from '../worker-data.ts';

type Kind = 'providers' | 'models';
type Manifest = { license?: string; licenseEvidence?: string; source?: string; files: { url: string; sizeBytes: number }[] };
const STATUS = { draft: 'Brouillon', approved: 'Publié', deprecated: 'Obsolète' } as const;
const address = (kind: Kind, item: CatalogItem) => `/${kind}/${encodeURIComponent(item.id)}/versions/${encodeURIComponent(item.version)}`;

/** A manifest with what has to be read before publishing: licence, sources and size. */
function Review({ kind, item, csrf, done }: { kind: Kind; item: CatalogItem; csrf: string; done: () => void }) {
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [error, setError] = useState('');
  const [accepted, setAccepted] = useState(false);

  async function open() {
    setError('');
    try {
      setManifest(await api<Manifest>('GET', address(kind, item)));
    } catch (failed) {
      setError(refusal(failed));
    }
  }

  if (!manifest) {
    return (
      <>
        <button type="button" className={button} onClick={open}>Examiner</button>
        {error && <span role="alert" className="ml-2 text-red-700">{error}</span>}
      </>
    );
  }
  return (
    <div className="max-w-xl space-y-2 text-sm whitespace-normal">
      <p><strong>Licence :</strong> {manifest.license ?? '—'}</p>
      {manifest.licenseEvidence && <p className="break-all"><strong>Preuve :</strong> {manifest.licenseEvidence}</p>}
      <p>
        <strong>À télécharger :</strong> {manifest.files.length} fichier(s),{' '}
        {formatBytes(manifest.files.reduce((total, file) => total + file.sizeBytes, 0))}
      </p>
      <details>
        <summary>Manifeste complet</summary>
        <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(manifest, null, 2)}</pre>
      </details>
      {item.status === 'draft' && (
        <>
          <label className="block">
            <input type="checkbox" checked={accepted} onChange={(event) => setAccepted(event.target.checked)} className="mr-2" />
            J’ai lu la licence et je l’accepte pour mes workers.
          </label>
          {accepted && (
            <ConfirmButton label="Publier" question="Publier cette version ? Elle ne sera plus modifiable."
              act={async () => { await api('POST', `${address(kind, item)}/publish`, { csrf, body: { licenseAccepted: true } }); done(); }} />
          )}
        </>
      )}
      {item.status === 'approved' && (
        <ConfirmButton label="Rendre obsolète" question="Plus aucun nouveau choix de cette version ?"
          act={async () => { await api('POST', `${address(kind, item)}/deprecate`, { csrf }); done(); }} />
      )}
      <button type="button" className={button} onClick={() => setManifest(null)}>Fermer</button>
    </div>
  );
}

function Import({ csrf, done }: { csrf: string; done: () => void }) {
  const [kind, setKind] = useState<Kind>('providers');
  const [text, setText] = useState('');
  const [message, setMessage] = useState('');

  async function send() {
    setMessage('');
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return setMessage('Le texte n’est pas du JSON.');
    }
    try {
      await api('POST', `/${kind}`, { csrf, body });
      setText('');
      setMessage('Brouillon enregistré. Examinez-le avant de le publier.');
      done();
    } catch (failed) {
      setMessage(refusal(failed));
    }
  }

  return (
    <section className="space-y-2 rounded border border-slate-200 bg-white p-4 text-sm">
      <h2 className="text-base font-semibold">Importer un manifeste</h2>
      <label>Type{' '}
        <select value={kind} onChange={(event) => setKind(event.target.value as Kind)} className={field}>
          <option value="providers">Provider</option>
          <option value="models">Modèle</option>
        </select>
      </label>
      <label className="block">Manifeste JSON
        <textarea value={text} onChange={(event) => setText(event.target.value)} rows={8} spellCheck={false}
          className={`${field} mt-1 block w-full font-mono`} />
      </label>
      <button type="button" className={button} disabled={!text.trim()} onClick={send}>Enregistrer en brouillon</button>
      {message && <p role="status">{message}</p>}
    </section>
  );
}

export function CatalogScreen({ csrf, onExpired }: { csrf: string; onExpired: () => void }) {
  const providers = usePolling<{ items: CatalogItem[] }>('/providers', onExpired, 15_000);
  const models = usePolling<{ items: CatalogItem[] }>('/models', onExpired, 15_000);
  const refresh = () => {
    providers.refresh();
    models.refresh();
  };
  const lists = [['providers', 'Providers', providers.data], ['models', 'Modèles', models.data]] as const;

  return (
    <div className="space-y-4">
      <Live at={models.at} lost={providers.lost || models.lost} refresh={refresh} />
      {lists.map(([kind, title, data]) => data && (
        <Table key={kind} title={title} empty="Aucun manifeste." headings={['Identifiant', 'État', 'Détail']}
          rows={data.items.map((item) => (
            <tr key={keyOf(item.id, item.version)}>
              <th scope="row" className={cell}>{keyOf(item.id, item.version)}</th>
              <td className={cell}>{STATUS[item.status]}</td>
              <td className={cell}><Review key={item.status} kind={kind} item={item} csrf={csrf} done={refresh} /></td>
            </tr>
          ))} />
      ))}
      <Import csrf={csrf} done={refresh} />
    </div>
  );
}
