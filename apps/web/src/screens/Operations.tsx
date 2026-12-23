import { useEffect, useState } from 'react';
import { Badge, TextArea } from '@valcriss/backoffice-ds-ui';
import { api, ApiError } from '../api.ts';
import { usePolling } from '../usePolling.ts';
import { operationName } from '../playground-data.ts';
import { ConfirmButton, DataTable, DialogButton, Form, invalid, Live, Problem, refusal, Status } from '../ui.tsx';

type Status = 'draft' | 'published' | 'disabled';
type Operation = {
  id: string; providerId: string; enabled: boolean; defaultVersion: string | null; displayName: string | null;
  versions: { version: string; status: Status }[];
};
const STATUS = { draft: 'Brouillon', published: 'Publiée', disabled: 'Désactivée' } as const;
const TONE = { draft: 'warning', published: 'success', disabled: 'secondary' } as const;
const address = (id: string, version: string) => `/operations/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}`;

/** The manifest of one version. A draft is edited in place; anything else starts a new version. */
function Manifest({ operation, version, status, csrf, done, close }: {
  operation: string; version: string; status: Status; csrf: string; done: (message: string) => void; close: () => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let stopped = false;
    api<object>('GET', address(operation, version)).then(
      (found) => { if (!stopped) setText(JSON.stringify({ ...found, status: 'draft' }, null, 2)); },
      (failed) => { if (!stopped) setError(refusal(failed)); },
    );
    return () => { stopped = true; };
  }, [operation, version]);

  async function save() {
    let body: { version?: string };
    try {
      body = JSON.parse(text!) as { version?: string };
    } catch {
      throw invalid('Le texte n’est pas du JSON.');
    }
    // The same number edits the draft; another one creates a version.
    const inPlace = status === 'draft' && body.version === version;
    try {
      await api(inPlace ? 'PUT' : 'POST', inPlace ? address(operation, version) : '/operations', { csrf, body });
    } catch (failed) {
      if (failed instanceof ApiError && failed.code === 'draft_in_use') {
        throw invalid('Un essai de ce brouillon n’est pas terminé : attendez sa fin ou annulez-le dans la file.');
      }
      throw failed;
    }
    done(inPlace ? 'Brouillon enregistré.' : 'Nouvelle version enregistrée en brouillon.');
    close();
  }

  if (text === null) return error ? <Problem>{error}</Problem> : <p role="status">Chargement…</p>;
  return (
    <Form action="Enregistrer" close={close} submit={save}>
      <p className="muted">
        {status === 'draft' ? 'Modifier ce brouillon, ou changer « version » pour en créer un autre.'
          : 'Une version publiée ne change plus : donnez un autre numéro de « version ».'}
      </p>
      <TextArea label={`Manifeste de ${operation} ${version}`} description="Fiche technique de l’opération : réglages acceptés, fichiers attendus et produits." value={text} onChange={setText} rows={16} isCode />
    </Form>
  );
}

function Import({ csrf, done, close }: { csrf: string; done: (message: string) => void; close: () => void }) {
  const [text, setText] = useState('');

  return (
    <Form action="Enregistrer en brouillon" isDisabled={!text.trim()} close={close} submit={async () => {
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw invalid('Le texte n’est pas du JSON.');
      }
      await api('POST', '/operations', { csrf, body });
      done('Brouillon enregistré.');
      close();
    }}>
      <TextArea label="Manifeste JSON" description="Fiche technique de l’opération : réglages acceptés, fichiers attendus et produits." value={text} onChange={setText} rows={12} isCode />
    </Form>
  );
}

export function OperationsScreen({ csrf, onExpired }: { csrf: string; onExpired: () => void }) {
  const { data, at, lost, refresh } = usePolling<{ items: Operation[] }>('/operations', onExpired, 15_000);
  const [message, setMessage] = useState('');
  const saved = (said: string) => {
    setMessage(said);
    refresh();
  };

  const change = async (id: string, body: object) => {
    await api('PATCH', `/operations/${encodeURIComponent(id)}`, { csrf, body });
    refresh();
  };
  const post = async (path: string) => {
    await api('POST', path, { csrf });
    refresh();
  };

  return (
    <div className="stack">
      <Live at={at} lost={lost} refresh={refresh} />
      <div className="row">
        <DialogButton label="Importer une opération" help="Une opération est un service proposé aux applications, par exemple « texte vers image »." variant="primary" size="large">
          {(close) => <Import csrf={csrf} done={saved} close={close} />}
        </DialogButton>
        {message && <span role="status">{message}</span>}
      </div>
      {data && (
        <DataTable title="Opérations" help="Version « par défaut » : servie quand la demande n’en précise pas. Désactiver refuse les nouveaux jobs." empty="Aucune opération."
          headings={['Opération', 'Moteur', 'Version', 'État', 'Actions sur la version', 'Actions sur l’opération']}
          rows={data.items.flatMap((operation) => operation.versions.map(({ version, status }, index) => ({
            id: `${operation.id}@${version}`,
            cells: [
              <div className="stack-tight wrap">
                <span>{operationName(operation.displayName, operation.id)}</span>
                <code className="muted">{operation.id}</code>
              </div>,
              operation.providerId,
              <span className="row">{version}{operation.defaultVersion === version ? <Badge variant="primary">par défaut</Badge> : null}</span>,
              <Status tone={operation.enabled ? TONE[status] : 'secondary'} label={STATUS[status]}
                detail={operation.enabled ? undefined : 'Opération désactivée'} />,
              <div className="row">
                <DialogButton label="Manifeste" title={`${operation.id} ${version}`} size="large">
                  {(close) => <Manifest key={status} operation={operation.id} version={version} status={status} csrf={csrf} done={saved} close={close} />}
                </DialogButton>
                {status === 'draft' && (
                  <ConfirmButton label="Publier" question="Publier ? La version ne sera plus modifiable." variant="primary"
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
              </div>,
              // Once for the operation, on its first version.
              index === 0 ? (
                <ConfirmButton key={String(operation.enabled)} label={operation.enabled ? 'Désactiver l’opération' : 'Réactiver l’opération'}
                  question={operation.enabled ? `Refuser tout nouveau job de ${operation.id} ?` : `Accepter de nouveau des jobs de ${operation.id} ?`}
                  act={() => change(operation.id, { enabled: !operation.enabled })} />
              ) : '',
            ],
          })))} />
      )}
    </div>
  );
}
