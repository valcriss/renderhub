import { useCallback, useEffect, useState } from 'react';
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
      <main className="mx-auto mt-24 max-w-sm px-4 text-center">
        <p role="alert" className="mb-4">Le serveur ne répond pas.</p>
        <button type="button" onClick={load} className="rounded border border-slate-400 px-4 py-2">Réessayer</button>
      </main>
    );
  }
  if (session === undefined) return <p className="p-8">Chargement…</p>;
  if (session === null) {
    return <Login notice={notice} onSignedIn={(opened) => { setNotice(''); setSession(opened); }} />;
  }
  return <Layout session={session} onExpired={expired} onSignedOut={() => setSession(null)} />;
}
