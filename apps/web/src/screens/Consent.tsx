import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '@valcriss/backoffice-ds-ui';
import { api, ApiError } from '../api.ts';
import { Choice, Problem, refusal, Section } from '../ui.tsx';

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
    <Section>
      <Problem>{error}</Problem>
      {request && (
        <form onSubmit={allow} className="stack">
          <p>Un client demande à créer et lire les jobs et les assets d’une application. Il n’aura aucun droit d’administration.</p>
          <dl className="details">
            <dt>Retour vers</dt>
            <dd className="mono">{request.redirectUri}</dd>
            <dt>Nom annoncé par le client (non vérifié)</dt>
            <dd className="wrap">{request.clientName || '—'}</dd>
          </dl>
          <Choice label="Application" description="Le client agira au nom de cette application, et ne verra que ses jobs et ses fichiers." isRequired placeholder="Choisir…" value={applicationId} change={setApplicationId}
            options={applications.map((item) => ({ id: item.id, label: item.name }))} />
          {applications.length === 0 && <p>Aucune application disponible : <a href="#/applications">créez-en une</a>, puis relancez la connexion.</p>}
          <div className="row">
            <Button type="submit" variant="primary" isDisabled={sending || !applicationId}>Autoriser</Button>
            <Button isDisabled={sending} onPress={() => void decide('deny')}>Refuser</Button>
          </div>
        </form>
      )}
    </Section>
  );
}
