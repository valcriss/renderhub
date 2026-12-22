import { useState } from 'react';
import { api, ApiError } from '../api.ts';
import { usePolling } from '../usePolling.ts';
import { button, cell, ConfirmButton, field, Live, refusal, Table } from '../ui.tsx';

type Status = 'draft' | 'published' | 'disabled';
type Operation = {
  id: string; providerId: string; enabled: boolean; defaultVersion: string | null;
  versions: { version: string; status: Status }[];
};
const STATUS = { draft: 'Brouillon', published: 'Publiée', disabled: 'Désactivée' } as const;
const address = (id: string, version: string) => `/operations/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}`;

/** The manifest of one version. A draft is edited in place; anything else starts a new version. */
function Manifest({ operation, version, status, csrf, done }: {
  operation: string; version: string; status: Status; csrf: string; done: () => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [message, setMessage] = useState('');

  async function open() {
    setMessage('');
    try {
      const found = await api<object>('GET', address(operation, version));
      setText(JSON.stringify({ ...found, status: 'draft' }, null, 2));
    } catch (failed) {
      setMessage(refusal(failed));
    }
  }

  async function save() {
    setMessage('');
    let body: { version?: string };
    try {
      body = JSON.parse(text!) as { version?: string };
    } catch {
      return setMessage('Le texte n’est pas du JSON.');
    }
    // The same number edits the draft; another one creates a version.
    const inPlace = status === 'draft' && body.version === version;
    try {
      await api(inPlace ? 'PUT' : 'POST', inPlace ? address(operation, version) : '/operations', { csrf, body });
      setMessage(inPlace ? 'Brouillon enregistré.' : 'Nouvelle version enregistrée en brouillon.');
      done();
    } catch (failed) {
      setMessage(failed instanceof ApiError && failed.code === 'draft_in_use'
        ? 'Un essai de ce brouillon n’est pas terminé : attendez sa fin ou annulez-le dans la file.'
        : refusal(failed));
    }
  }

  if (text === null) {
    return (
      <>
        <button type="button" className={button} onClick={open}>Manifeste</button>
        {message && <span role="alert" className="ml-2 text-red-700">{message}</span>}
      </>
    );
  }
  return (
    <div className="w-full max-w-2xl space-y-2 whitespace-normal">
      <p className="text-slate-600">
        {status === 'draft' ? 'Modifier ce brouillon, ou changer « version » pour en créer un autre.'
          : 'Une version publiée ne change plus : donnez un autre numéro de « version ».'}
      </p>
      <textarea value={text} onChange={(event) => setText(event.target.value)} rows={16} spellCheck={false}
        aria-label={`Manifeste de ${operation} ${version}`} className={`${field} block w-full font-mono`} />
      <div className="flex gap-2">
        <button type="button" className={button} onClick={save}>Enregistrer</button>
        <button type="button" className={button} onClick={() => setText(null)}>Fermer</button>
      </div>
      {message && <p role="status">{message}</p>}
    </div>
  );
}

function Import({ csrf, done }: { csrf: string; done: () => void }) {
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
      await api('POST', '/operations', { csrf, body });
      setText('');
      setMessage('Brouillon enregistré.');
      done();
    } catch (failed) {
      setMessage(refusal(failed));
    }
  }

  return (
    <section className="space-y-2 rounded border border-slate-200 bg-white p-4 text-sm">
      <h2 className="text-base font-semibold">Importer une opération</h2>
      <label className="block">Manifeste JSON
        <textarea value={text} onChange={(event) => setText(event.target.value)} rows={8} spellCheck={false}
          className={`${field} mt-1 block w-full font-mono`} />
      </label>
      <button type="button" className={button} disabled={!text.trim()} onClick={send}>Enregistrer en brouillon</button>
      {message && <p role="status">{message}</p>}
    </section>
  );
}

export function OperationsScreen({ csrf, onExpired }: { csrf: string; onExpired: () => void }) {
  const { data, at, lost, refresh } = usePolling<{ items: Operation[] }>('/operations', onExpired, 15_000);

  const change = async (id: string, body: object) => {
    await api('PATCH', `/operations/${encodeURIComponent(id)}`, { csrf, body });
    refresh();
  };
  const post = async (path: string) => {
    await api('POST', path, { csrf });
    refresh();
  };

  return (
    <div className="space-y-4">
      <Live at={at} lost={lost} refresh={refresh} />
      {data?.items.length === 0 && <p>Aucune opération.</p>}
      {data?.items.map((operation) => (
        <div key={operation.id} className="space-y-1">
          <Table title={`${operation.id} — ${operation.providerId}${operation.enabled ? '' : ' — désactivée'}`} empty="Aucune version."
            headings={['Version', 'État', 'Actions']}
            rows={operation.versions.map(({ version, status }) => (
              <tr key={version}>
                <th scope="row" className={cell}>{version}{operation.defaultVersion === version ? ' (par défaut)' : ''}</th>
                <td className={cell}>{STATUS[status]}</td>
                <td className={cell}>
                  <div className="flex flex-wrap items-start gap-2">
                    <Manifest key={status} operation={operation.id} version={version} status={status} csrf={csrf} done={refresh} />
                    {status === 'draft' && (
                      <ConfirmButton label="Publier" question="Publier ? La version ne sera plus modifiable."
                        act={() => post(`${address(operation.id, version)}/publish`)} />
                    )}
                    {status === 'published' && operation.defaultVersion !== version && (
                      <ConfirmButton label="Par défaut" question="Servir cette version aux demandes sans version ?"
                        act={() => change(operation.id, { defaultVersion: version })} />
                    )}
                    {status === 'published' && (
                      <ConfirmButton label="Désactiver" question="Refuser les nouveaux jobs sur cette version ?"
                        act={() => post(`${address(operation.id, version)}/disable`)} />
                    )}
                    {status === 'disabled' && (
                      <ConfirmButton label="Republier" question="Rendre cette version disponible ?"
                        act={() => post(`${address(operation.id, version)}/publish`)} />
                    )}
                  </div>
                </td>
              </tr>
            ))} />
          <ConfirmButton key={String(operation.enabled)} label={operation.enabled ? 'Désactiver l’opération' : 'Réactiver l’opération'}
            question={operation.enabled ? 'Refuser tout nouveau job de cette opération ?' : 'Accepter de nouveau des jobs ?'}
            act={() => change(operation.id, { enabled: !operation.enabled })} />
        </div>
      ))}
      <Import csrf={csrf} done={refresh} />
    </div>
  );
}
