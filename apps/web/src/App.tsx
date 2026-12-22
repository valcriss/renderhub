import { useCallback, useEffect, useState } from 'react';
import { Button, InfoPanel } from '@valcriss/backoffice-ds-ui';
import { api, ApiError, type Session } from './api.ts';
import { Layout } from './Layout.tsx';
import { Login } from './screens/Login.tsx';

export function App() {
  // undefined: not asked yet. null: not signed in.
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [notice, setNotice] = useState('');
  const [unreachable, setUnreachable] = useState(false);

  const load = useCallback(() => {
    setUnreachable(false);
    api<Session>('GET', '/auth/session').then(setSession, (error: unknown) => {
      if (error instanceof ApiError && error.status === 401) setSession(null);
      else setUnreachable(true);
    });
  }, []);
  useEffect(load, [load]);

  const expired = useCallback(() => {
    setNotice('Votre session a expiré. Reconnectez-vous.');
    setSession(null);
  }, []);

  if (unreachable) {
    return (
      <main className="centered">
        <InfoPanel variant="danger" announce>Le serveur ne répond pas.</InfoPanel>
        <Button variant="primary" onPress={load}>Réessayer</Button>
      </main>
    );
  }
  if (session === undefined) return <p className="centered">Chargement…</p>;
  if (session === null) {
    return <Login notice={notice} onSignedIn={(opened) => { setNotice(''); setSession(opened); }} />;
  }
  return <Layout session={session} onExpired={expired} onSignedOut={() => setSession(null)} />;
}
