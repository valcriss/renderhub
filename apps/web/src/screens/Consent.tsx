import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api.ts';
import { button, field, refusal } from '../ui.tsx';

type Request = { clientName: string; redirectUri: string; resource: string; scopes: string[] };
type Application = { id: string; name: string; enabled: boolean; internal: boolean };
type Props = { uid: string; csrf: string; onExpired: () => void };

/** The administrator links an OAuth client to one application, or refuses. */
export function ConsentScreen({ uid, csrf, onExpired }: Props) {
  const path = `/oauth/interactions/${encodeURIComponent(uid)}`;
  const [request, setRequest] = useState<Request>();
  const [applications, setApplications] = useState<Application[]>([]);
  const [applicationId, setApplicationId] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let stopped = false;
    Promise.all([api<Request>('GET', path), api<{ items: Application[] }>('GET', '/applications')]).then(
      ([found, list]) => {
        if (stopped) return;
        setRequest(found);
        setApplications(list.items.filter((item) => item.enabled && !item.internal));
      },
      (failed) => {
        if (stopped) return;
        if (failed instanceof ApiError && failed.status === 401) return onExpired();
        setError(failed instanceof ApiError && failed.status === 404
          ? 'Cette demande a expiré. Relancez la connexion depuis le client.' : refusal(failed));
      },
    );
    return () => { stopped = true; };
  }, [path, onExpired]);

  async function decide(decision: 'allow' | 'deny') {
    setSending(true);
    setError('');
    try {
      const answer = await api<{ redirectTo: string }>('POST', path, {
        csrf, body: { decision, ...(decision === 'allow' && { applicationId }) },
      });
      window.location.assign(answer.redirectTo);
    } catch (failed) {
      setError(refusal(failed));
      setSending(false);
    }
  }

  const allow = (event: FormEvent) => { event.preventDefault(); void decide('allow'); };

  return (
    <section className="max-w-xl space-y-3 rounded border border-slate-200 bg-white p-4 text-sm">
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {request && (
        <form onSubmit={allow} className="space-y-3">
          <p>Un client demande à créer et lire les jobs et les assets d’une application. Il n’aura aucun droit d’administration.</p>
          <dl>
            <dt className="font-semibold">Retour vers</dt>
            <dd className="font-mono break-all">{request.redirectUri}</dd>
            <dt className="font-semibold">Nom annoncé par le client (non vérifié)</dt>
            <dd>{request.clientName || '—'}</dd>
          </dl>
          <label className="block">Application
            <select required value={applicationId} onChange={(event) => setApplicationId(event.target.value)} className={`${field} block w-full`}>
              <option value="">Choisir…</option>
              {applications.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          {applications.length === 0 && <p>Aucune application disponible : <a href="#/applications" className="underline">créez-en une</a>, puis relancez la connexion.</p>}
          <div className="flex gap-2">
            <button type="submit" disabled={sending} className={button}>Autoriser</button>
            <button type="button" disabled={sending} onClick={() => void decide('deny')} className={button}>Refuser</button>
          </div>
        </form>
      )}
    </section>
  );
}
