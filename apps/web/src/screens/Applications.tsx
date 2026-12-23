import { useEffect, useState, type FormEvent } from 'react';
import { Badge, Button, Checkbox, InfoPanel, TextInput } from '@valcriss/backoffice-ds-ui';
import { api, ApiError } from '../api.ts';
import { usePolling } from '../usePolling.ts';
import { ConfirmButton, DataTable, DialogButton, Form, JobLink, Live, Problem, refusal, Section, Status, time } from '../ui.tsx';

type Application = { id: string; name: string; enabled: boolean; internal: boolean; createdAt: string };
type Key = { id: string; prefix: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null };
type Webhook = { url: string; enabled: boolean; statusChanges: boolean; updatedAt: string };
type Delivery = {
  id: string; jobId: string | null; type: string; status: 'pending' | 'delivered' | 'dead'; attempts: number;
  lastStatusCode: number | null; lastError: string | null; createdAt: string;
};
type Props = { csrf: string; onExpired: () => void };
const DELIVERY = { pending: 'En attente', delivered: 'Livrée', dead: 'Abandonnée' } as const;
const DELIVERY_TONE = { pending: 'warning', delivered: 'success', dead: 'danger' } as const;

/** Shown once, at its creation: the server does not give it again. */
function Secret({ label, value, close }: { label: string; value: string; close: () => void }) {
  return (
    <InfoPanel variant="warning" announce title={`${label} — à copier maintenant, il ne sera plus affiché.`}>
      <div className="stack-tight">
        <code aria-label={label}>{value}</code>
        <div className="row"><Button onPress={close}>J’ai copié, masquer</Button></div>
      </div>
    </InfoPanel>
  );
}

function Keys({ application, csrf, onExpired }: Props & { application: Application }) {
  const base = `/applications/${application.id}/keys`;
  const { data, refresh } = usePolling<{ items: Key[] }>(base, onExpired, 15_000);
  const [created, setCreated] = useState('');

  return (
    <div className="stack-tight">
      <DataTable title="Clés API" help="Une clé est le mot de passe d’un programme. Seul son début (préfixe) reste visible." empty="Aucune clé." headings={['Préfixe', 'Créée', 'Dernière utilisation', 'État', 'Action']}
        rows={(data?.items ?? []).map((key) => ({
          id: key.id,
          cells: [
            <span className="mono">{key.prefix}</span>, time(key.createdAt), time(key.lastUsedAt),
            key.revokedAt ? <Status tone="secondary" label="Révoquée" detail={`Révoquée le ${time(key.revokedAt)}`} />
              : <Status tone="success" label="Active" />,
            key.revokedAt ? '' : (
              <ConfirmButton label="Révoquer" question="Refuser cette clé dès maintenant ? C’est définitif." variant="danger"
                act={async () => { await api('DELETE', `${base}/${key.id}`, { csrf }); refresh(); }} />
            ),
          ],
        }))} />
      <div className="row">
        <ConfirmButton label="Créer une clé" help="Code secret que l’application présente à chaque demande." question="Créer une nouvelle clé pour cette application ?"
          act={async () => { setCreated((await api<{ key: string }>('POST', base, { csrf })).key); refresh(); }} />
      </div>
      {created && <Secret label="Clé API" value={created} close={() => setCreated('')} />}
    </div>
  );
}

type Grant = { id: string; clientName: string; redirectHost: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null };

function Grants({ application, csrf, onExpired }: Props & { application: Application }) {
  const base = `/applications/${application.id}/oauth-grants`;
  const { data, refresh } = usePolling<{ enabled: boolean; items: Grant[] }>(base, onExpired, 15_000);

  return (
    <div className="stack-tight">
      <DataTable title="Accès OAuth" help="Assistants (ChatGPT, Claude…) que vous avez autorisés à se connecter sans clé." empty="Aucun client connecté." headings={['Client', 'Retour vers', 'Autorisé', 'Dernière utilisation', 'État', 'Action']}
        rows={(data?.items ?? []).map((grant) => ({
          id: grant.id,
          cells: [
            grant.clientName || '—', <span className="mono">{grant.redirectHost}</span>, time(grant.createdAt), time(grant.lastUsedAt),
            grant.revokedAt ? <Status tone="secondary" label="Révoqué" detail={`Révoqué le ${time(grant.revokedAt)}`} />
              : <Status tone="success" label="Actif" />,
            grant.revokedAt ? '' : (
              <ConfirmButton label="Révoquer" question="Couper cet accès dès maintenant ? C’est définitif." variant="danger"
                act={async () => { await api('DELETE', `${base}/${encodeURIComponent(grant.id)}`, { csrf }); refresh(); }} />
            ),
          ],
        }))} />
      {data && !data.enabled && <p>OAuth est désactivé sur ce serveur : PUBLIC_BASE_URL et SECRETS_ENCRYPTION_KEY sont nécessaires.</p>}
    </div>
  );
}

function WebhookForm({ base, csrf, initial, saved }: {
  base: string; csrf: string; initial: Webhook | null; saved: (secret: string) => void;
}) {
  const [url, setUrl] = useState(initial?.url ?? '');
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [statusChanges, setStatusChanges] = useState(initial?.statusChanges ?? false);
  const [message, setMessage] = useState('');

  async function save(event: FormEvent) {
    event.preventDefault();
    setMessage('');
    try {
      const answer = await api<{ secret?: string }>('PUT', base, { csrf, body: { url, enabled, statusChanges } });
      setMessage('Enregistré.');
      saved(answer.secret ?? '');
    } catch (failed) {
      setMessage(refusal(failed));
    }
  }

  return (
    <form onSubmit={save} className="stack">
      <TextInput label="Adresse" description="Adresse web de l’application, qui recevra les notifications." type="url" isRequired value={url} onChange={setUrl} />
      <Checkbox label="Actif" description="Décoché, rien n’est envoyé." isSelected={enabled} onChange={setEnabled} />
      <Checkbox label="Envoyer aussi les changements d’état" description="Un message à chaque étape du job, pas seulement à la fin." isSelected={statusChanges} onChange={setStatusChanges} />
      <div className="row"><Button type="submit" variant="primary">Enregistrer</Button></div>
      {message && <p role="status">{message}</p>}
    </form>
  );
}

function Webhooks({ application, csrf, onExpired }: Props & { application: Application }) {
  const base = `/applications/${application.id}/webhook`;
  // Read once per change, not polled: the form would be typed over.
  const [config, setConfig] = useState<Webhook | null | undefined>();
  const [round, setRound] = useState(0);
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const deliveries = usePolling<{ items: Delivery[] }>(`${base}/deliveries?limit=20`, onExpired, 15_000);

  useEffect(() => {
    let stopped = false;
    api<Webhook>('GET', base).then(
      (found) => { if (!stopped) setConfig(found); },
      (failed) => {
        if (stopped) return;
        if (failed instanceof ApiError && failed.status === 404) return setConfig(null);
        if (failed instanceof ApiError && failed.status === 401) return onExpired();
        setError(refusal(failed));
      },
    );
    return () => { stopped = true; };
  }, [base, round, onExpired]);

  return (
    <div className="stack">
      <Section title="Webhook" help="Message que RenderHub envoie à l’application quand un job avance. Le secret prouve qu’il vient bien de RenderHub.">
        <Problem>{error}</Problem>
        {config === null && <p>Aucun webhook : l’application lit l’état de ses jobs par l’API.</p>}
        {config !== undefined && (
          <WebhookForm key={config?.updatedAt ?? 'none'} base={base} csrf={csrf} initial={config}
            saved={(made) => { if (made) setSecret(made); setRound((value) => value + 1); }} />
        )}
        {secret && <Secret label="Secret de signature" value={secret} close={() => setSecret('')} />}
        {config && (
          <div className="row">
            <ConfirmButton label="Renouveler le secret" help="Remplace le code qui signe les messages." question="L’ancien secret ne signera plus rien. Continuer ?"
              act={async () => setSecret((await api<{ secret: string }>('POST', `${base}/secret`, { csrf })).secret)} />
            <ConfirmButton label="Supprimer le webhook" question="Supprimer et abandonner les envois en attente ?" variant="danger"
              act={async () => { await api('DELETE', base, { csrf }); setSecret(''); setRound((value) => value + 1); deliveries.refresh(); }} />
          </div>
        )}
      </Section>
      <DataTable title="Derniers envois" help="Notifications envoyées. Réponse : code renvoyé par l’application, 200 quand tout va bien." empty="Aucun envoi." headings={['Date', 'Événement', 'Job', 'État', 'Essais', 'Réponse', 'Action']}
        rows={(deliveries.data?.items ?? []).map((delivery) => ({
          id: delivery.id,
          cells: [
            time(delivery.createdAt), delivery.type, delivery.jobId ? <JobLink id={delivery.jobId} /> : '—',
            <Status tone={DELIVERY_TONE[delivery.status]} label={DELIVERY[delivery.status]} />, delivery.attempts, delivery.lastStatusCode ?? delivery.lastError ?? '—',
            <ConfirmButton label="Renvoyer" question="Renvoyer le même événement ?"
              act={async () => { await api('POST', `${base}/deliveries/${delivery.id}/replay`, { csrf }); deliveries.refresh(); }} />,
          ],
        }))} />
    </div>
  );
}

function Renaming({ application, change, close }: {
  application: Application; change: (body: object) => Promise<void>; close: () => void;
}) {
  const [name, setName] = useState(application.name);
  return (
    <Form action="Enregistrer" close={close} isDisabled={!name.trim() || name === application.name}
      submit={async () => { await change({ name }); close(); }}>
      <TextInput label="Nom" isRequired value={name} onChange={setName} />
    </Form>
  );
}

function Detail({ application, csrf, onExpired, changed }: Props & { application: Application; changed: () => void }) {
  const change = async (body: object) => {
    await api('PATCH', `/applications/${application.id}`, { csrf, body });
    changed();
  };

  return (
    <div className="stack">
      <Section title={application.name}>
        <p><code>{application.id}</code></p>
        <div className="row">
          <DialogButton label="Renommer" title="Renommer l’application">
            {(close) => <Renaming application={application} change={change} close={close} />}
          </DialogButton>
          <ConfirmButton key={String(application.enabled)} label={application.enabled ? 'Désactiver' : 'Réactiver'}
            question={application.enabled ? 'Refuser toutes les demandes de cette application ?' : 'Accepter de nouveau ses demandes ?'}
            act={() => change({ enabled: !application.enabled })} />
        </div>
      </Section>
      {application.internal
        ? <p>Application interne du Playground : elle n’a pas de clé API.</p>
        : (
          <>
            <Keys application={application} csrf={csrf} onExpired={onExpired} />
            <Grants application={application} csrf={csrf} onExpired={onExpired} />
            <Webhooks application={application} csrf={csrf} onExpired={onExpired} />
          </>
        )}
    </div>
  );
}

function Creation({ csrf, done, close }: { csrf: string; done: () => void; close: () => void }) {
  const [name, setName] = useState('');
  return (
    <Form action="Créer" close={close} submit={async () => {
      const created = await api<Application>('POST', '/applications', { csrf, body: { name: name.trim() } });
      done();
      close();
      window.location.hash = `#/applications/${created.id}`;
    }}>
      <TextInput label="Nom de la nouvelle application" description="Le logiciel qui enverra des demandes." isRequired value={name} onChange={setName} />
    </Form>
  );
}

export function ApplicationsScreen({ applicationId, csrf, onExpired }: Props & { applicationId: string }) {
  const { data, at, lost, refresh } = usePolling<{ items: Application[] }>('/applications', onExpired, 15_000);
  const selected = data?.items.find((item) => item.id === applicationId);

  return (
    <div className="stack">
      <Live at={at} lost={lost} refresh={refresh} />
      <div className="row">
        <DialogButton label="Nouvelle application" help="Une application est un logiciel autorisé à demander des générations." variant="primary">
          {(close) => <Creation csrf={csrf} done={refresh} close={close} />}
        </DialogButton>
      </div>
      {data && (
        <DataTable title="Applications" help="Cliquez sur un nom pour gérer ses clés, ses accès et ses notifications." empty="Aucune application." headings={['Nom', 'État', 'Créée']}
          rows={data.items.map((item) => ({
            id: item.id,
            cells: [
              <span className="row">
                <a href={`#/applications/${item.id}`} aria-current={item.id === applicationId ? 'true' : undefined}>{item.name}</a>
                {item.internal ? <Badge>interne</Badge> : null}
              </span>,
              <Status tone={item.enabled ? 'success' : 'secondary'} label={item.enabled ? 'Active' : 'Désactivée'} />,
              time(item.createdAt),
            ],
          }))} />
      )}
      {/* A new key for each application: no secret or field of the previous one stays on screen. */}
      {selected && <Detail key={selected.id} application={selected} csrf={csrf} onExpired={onExpired} changed={refresh} />}
    </div>
  );
}
