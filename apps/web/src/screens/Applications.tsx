import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api.ts';
import { usePolling } from '../usePolling.ts';
import { button, cell, ConfirmButton, field, JobLink, Live, refusal, Table, time } from '../ui.tsx';

type Application = { id: string; name: string; enabled: boolean; internal: boolean; createdAt: string };
type Key = { id: string; prefix: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null };
type Webhook = { url: string; enabled: boolean; statusChanges: boolean; updatedAt: string };
type Delivery = {
  id: string; jobId: string | null; type: string; status: 'pending' | 'delivered' | 'dead'; attempts: number;
  lastStatusCode: number | null; lastError: string | null; createdAt: string;
};
type Props = { csrf: string; onExpired: () => void };
const card = 'space-y-3 rounded border border-slate-200 bg-white p-4 text-sm';
const DELIVERY = { pending: 'En attente', delivered: 'Livrée', dead: 'Abandonnée' } as const;

/** Shown once, at its creation: the server does not give it again. */
function Secret({ label, value, close }: { label: string; value: string; close: () => void }) {
  return (
    <div role="status" className="space-y-2 rounded border border-amber-500 bg-amber-50 p-3">
      <p className="font-semibold">{label} — à copier maintenant, il ne sera plus affiché.</p>
      <input readOnly value={value} aria-label={label} onFocus={(event) => event.target.select()} className={`${field} w-full font-mono`} />
      <button type="button" className={button} onClick={close}>J’ai copié, masquer</button>
    </div>
  );
}

function Keys({ application, csrf, onExpired }: Props & { application: Application }) {
  const base = `/applications/${application.id}/keys`;
  const { data, refresh } = usePolling<{ items: Key[] }>(base, onExpired, 15_000);
  const [created, setCreated] = useState('');

  return (
    <div className="space-y-2">
      <Table title="Clés API" empty="Aucune clé." headings={['Préfixe', 'Créée', 'Dernière utilisation', 'État']}
        rows={(data?.items ?? []).map((key) => (
          <tr key={key.id}>
            <th scope="row" className={`${cell} font-mono`}>{key.prefix}</th>
            <td className={cell}>{time(key.createdAt)}</td>
            <td className={cell}>{time(key.lastUsedAt)}</td>
            <td className={cell}>
              {key.revokedAt ? `Révoquée le ${time(key.revokedAt)}` : (
                <ConfirmButton label="Révoquer" question="Refuser cette clé dès maintenant ? C’est définitif."
                  act={async () => { await api('DELETE', `${base}/${key.id}`, { csrf }); refresh(); }} />
              )}
            </td>
          </tr>
        ))} />
      <ConfirmButton label="Créer une clé" question="Créer une nouvelle clé pour cette application ?"
        act={async () => { setCreated((await api<{ key: string }>('POST', base, { csrf })).key); refresh(); }} />
      {created && <Secret label="Clé API" value={created} close={() => setCreated('')} />}
    </div>
  );
}

type Grant = { id: string; clientName: string; redirectHost: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null };

function Grants({ application, csrf, onExpired }: Props & { application: Application }) {
  const base = `/applications/${application.id}/oauth-grants`;
  const { data, refresh } = usePolling<{ enabled: boolean; items: Grant[] }>(base, onExpired, 15_000);

  return (
    <div className="space-y-2">
      <Table title="Accès OAuth" empty="Aucun client connecté." headings={['Client', 'Retour vers', 'Autorisé', 'Dernière utilisation', 'État']}
        rows={(data?.items ?? []).map((grant) => (
          <tr key={grant.id}>
            <th scope="row" className={cell}>{grant.clientName || '—'}</th>
            <td className={`${cell} font-mono`}>{grant.redirectHost}</td>
            <td className={cell}>{time(grant.createdAt)}</td>
            <td className={cell}>{time(grant.lastUsedAt)}</td>
            <td className={cell}>
              {grant.revokedAt ? `Révoqué le ${time(grant.revokedAt)}` : (
                <ConfirmButton label="Révoquer" question="Couper cet accès dès maintenant ? C’est définitif."
                  act={async () => { await api('DELETE', `${base}/${encodeURIComponent(grant.id)}`, { csrf }); refresh(); }} />
              )}
            </td>
          </tr>
        ))} />
      {data && !data.enabled && <p className="text-sm">OAuth est désactivé sur ce serveur : PUBLIC_BASE_URL et SECRETS_ENCRYPTION_KEY sont nécessaires.</p>}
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
    <form onSubmit={save} className="space-y-2">
      <label className="block">Adresse
        <input type="url" required maxLength={2048} value={url} onChange={(event) => setUrl(event.target.value)} className={`${field} block w-full`} />
      </label>
      <label className="block"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /> Actif</label>
      <label className="block">
        <input type="checkbox" checked={statusChanges} onChange={(event) => setStatusChanges(event.target.checked)} /> Envoyer aussi les changements d’état
      </label>
      <button type="submit" className={button}>Enregistrer</button>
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
    <div className="space-y-3">
      <section className={card}>
        <h3 className="text-base font-semibold">Webhook</h3>
        {error && <p role="alert" className="text-red-700">{error}</p>}
        {config === null && <p>Aucun webhook : l’application lit l’état de ses jobs par l’API.</p>}
        {config !== undefined && (
          <WebhookForm key={config?.updatedAt ?? 'none'} base={base} csrf={csrf} initial={config}
            saved={(made) => { if (made) setSecret(made); setRound((value) => value + 1); }} />
        )}
        {secret && <Secret label="Secret de signature" value={secret} close={() => setSecret('')} />}
        {config && (
          <div className="flex flex-wrap gap-2">
            <ConfirmButton label="Renouveler le secret" question="L’ancien secret ne signera plus rien. Continuer ?"
              act={async () => setSecret((await api<{ secret: string }>('POST', `${base}/secret`, { csrf })).secret)} />
            <ConfirmButton label="Supprimer le webhook" question="Supprimer et abandonner les envois en attente ?"
              act={async () => { await api('DELETE', base, { csrf }); setSecret(''); setRound((value) => value + 1); deliveries.refresh(); }} />
          </div>
        )}
      </section>
      <Table title="Derniers envois" empty="Aucun envoi." headings={['Date', 'Événement', 'Job', 'État', 'Essais', 'Réponse', 'Action']}
        rows={(deliveries.data?.items ?? []).map((delivery) => (
          <tr key={delivery.id}>
            <td className={cell}>{time(delivery.createdAt)}</td>
            <td className={cell}>{delivery.type}</td>
            <td className={cell}>{delivery.jobId ? <JobLink id={delivery.jobId} /> : '—'}</td>
            <td className={cell}>{DELIVERY[delivery.status]}</td>
            <td className={cell}>{delivery.attempts}</td>
            <td className={cell}>{delivery.lastStatusCode ?? delivery.lastError ?? '—'}</td>
            <td className={cell}>
              <ConfirmButton label="Renvoyer" question="Renvoyer le même événement ?"
                act={async () => { await api('POST', `${base}/deliveries/${delivery.id}/replay`, { csrf }); deliveries.refresh(); }} />
            </td>
          </tr>
        ))} />
    </div>
  );
}

function Detail({ application, csrf, onExpired, changed }: Props & { application: Application; changed: () => void }) {
  const [name, setName] = useState(application.name);
  const change = async (body: object) => {
    await api('PATCH', `/applications/${application.id}`, { csrf, body });
    changed();
  };

  return (
    <div className="space-y-4">
      <section className={card}>
        <h2 className="text-base font-semibold">{application.name}</h2>
        <p><code>{application.id}</code></p>
        <div className="flex flex-wrap items-center gap-2">
          <label>Nom <input value={name} maxLength={128} onChange={(event) => setName(event.target.value)} className={field} /></label>
          {name !== application.name && (
            <ConfirmButton label="Renommer" question="Renommer l’application ?" act={() => change({ name })} />
          )}
          <ConfirmButton key={String(application.enabled)} label={application.enabled ? 'Désactiver' : 'Réactiver'}
            question={application.enabled ? 'Refuser toutes les demandes de cette application ?' : 'Accepter de nouveau ses demandes ?'}
            act={() => change({ enabled: !application.enabled })} />
        </div>
      </section>
      {application.internal
        ? <p className="text-sm">Application interne du Playground : elle n’a pas de clé API.</p>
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

export function ApplicationsScreen({ applicationId, csrf, onExpired }: Props & { applicationId: string }) {
  const { data, at, lost, refresh } = usePolling<{ items: Application[] }>('/applications', onExpired, 15_000);
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const selected = data?.items.find((item) => item.id === applicationId);

  async function create(event: FormEvent) {
    event.preventDefault();
    setMessage('');
    try {
      const created = await api<Application>('POST', '/applications', { csrf, body: { name: name.trim() } });
      setName('');
      refresh();
      window.location.hash = `#/applications/${created.id}`;
    } catch (failed) {
      setMessage(refusal(failed));
    }
  }

  return (
    <div className="space-y-4">
      <Live at={at} lost={lost} refresh={refresh} />
      {data && (
        <Table title="Applications" empty="Aucune application." headings={['Nom', 'État', 'Créée']}
          rows={data.items.map((item) => (
            <tr key={item.id}>
              <th scope="row" className={cell}>
                <a href={`#/applications/${item.id}`} aria-current={item.id === applicationId ? 'true' : undefined}
                  className="text-sky-800 underline aria-[current=true]:font-bold">{item.name}</a>
                {item.internal ? ' (interne)' : ''}
              </th>
              <td className={cell}>{item.enabled ? 'Active' : 'Désactivée'}</td>
              <td className={cell}>{time(item.createdAt)}</td>
            </tr>
          ))} />
      )}
      <form onSubmit={create} className="flex flex-wrap items-center gap-2 text-sm">
        <label>Nouvelle application <input value={name} required maxLength={128} onChange={(event) => setName(event.target.value)} className={field} /></label>
        <button type="submit" className={button}>Créer</button>
        {message && <span role="alert" className="text-red-700">{message}</span>}
      </form>
      {/* A new key for each application: no secret or field of the previous one stays on screen. */}
      {selected && <Detail key={selected.id} application={selected} csrf={csrf} onExpired={onExpired} changed={refresh} />}
    </div>
  );
}
