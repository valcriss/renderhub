import { useEffect, useState } from 'react';
import { api, ApiError, type Session } from './api.ts';
import { consentOf, screenOf, SCREENS, targetOf } from './screens.ts';
import { ConsentScreen } from './screens/Consent.tsx';
import { ApplicationsScreen } from './screens/Applications.tsx';
import { AssetsScreen } from './screens/Assets.tsx';
import { CatalogScreen } from './screens/Catalog.tsx';
import { DashboardScreen } from './screens/Dashboard.tsx';
import { HistoryScreen } from './screens/History.tsx';
import { JobScreen } from './screens/Job.tsx';
import { ReleasesScreen } from './screens/Releases.tsx';
import { LogsScreen } from './screens/Logs.tsx';
import { OperationsScreen } from './screens/Operations.tsx';
import { PlaygroundScreen } from './screens/Playground.tsx';
import { QueueScreen } from './screens/Queue.tsx';
import { WorkerScreen } from './screens/Worker.tsx';
import { WorkersScreen } from './screens/Workers.tsx';
import { VoicesScreen } from './screens/Voices.tsx';

type Props = { session: Session; onExpired: () => void; onSignedOut: () => void };

export function Layout({ session, onExpired, onSignedOut }: Props) {
  const [hash, setHash] = useState(window.location.hash);
  const [error, setError] = useState('');
  useEffect(() => {
    const changed = () => setHash(window.location.hash);
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);
  const current = screenOf(hash);

  const consent = consentOf(hash);

  async function signOut() {
    setError('');
    try {
      await api<void>('POST', '/auth/logout', { csrf: session.csrfToken });
      onSignedOut();
    } catch (failed) {
      // Saying "signed out" before the server did would leave an open session behind.
      if (failed instanceof ApiError && failed.status === 401) onSignedOut();
      else setError('La déconnexion a échoué. Réessayez.');
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900 md:flex-row">
      <nav aria-label="Navigation principale" className="bg-slate-900 text-slate-100 md:w-56 md:shrink-0">
        <p className="px-4 py-3 text-lg font-semibold">RenderHub</p>
        <ul className="flex overflow-x-auto pb-2 md:block">
          {SCREENS.map((screen) => (
            <li key={screen.path}>
              <a href={`#/${screen.path}`} aria-current={screen === current ? 'page' : undefined}
                className="flex gap-2 px-4 py-2 whitespace-nowrap hover:bg-slate-700 aria-[current=page]:bg-slate-700 aria-[current=page]:font-semibold">
                <span aria-hidden="true">{screen.icon}</span>{screen.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <div className="min-w-0 flex-1">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-3">
          <h1 className="text-xl font-semibold">{consent ? 'Autoriser un client' : current.label}</h1>
          <div className="flex items-center gap-3 text-sm">
            {error && <span role="alert" className="text-red-700">{error}</span>}
            <span>{session.email}</span>
            <button type="button" onClick={signOut} className="rounded border border-slate-400 px-3 py-1">Se déconnecter</button>
          </div>
        </header>
        <main className="p-4">
          {consent && <ConsentScreen key={consent} uid={consent} csrf={session.csrfToken} onExpired={onExpired} />}
          {!consent && current.path === '' && <DashboardScreen onExpired={onExpired} />}
          {current.path === 'queue' && <QueueScreen csrf={session.csrfToken} onExpired={onExpired} />}
          {current.path === 'catalog' && <CatalogScreen csrf={session.csrfToken} onExpired={onExpired} />}
          {current.path === 'workers' && (targetOf(hash)
            ? <WorkerScreen key={targetOf(hash)} workerId={targetOf(hash)} csrf={session.csrfToken} onExpired={onExpired} />
            : <WorkersScreen csrf={session.csrfToken} onExpired={onExpired} />)}
          {current.path === 'operations' && <OperationsScreen csrf={session.csrfToken} onExpired={onExpired} />}
          {current.path === 'playground' && <PlaygroundScreen csrf={session.csrfToken} onExpired={onExpired} />}
          {current.path === 'assets' && <AssetsScreen csrf={session.csrfToken} onExpired={onExpired} />}
          {current.path === 'voices' && <VoicesScreen csrf={session.csrfToken} onExpired={onExpired} />}
          {current.path === 'applications' && <ApplicationsScreen applicationId={targetOf(hash)} csrf={session.csrfToken} onExpired={onExpired} />}
          {current.path === 'releases' && <ReleasesScreen csrf={session.csrfToken} onExpired={onExpired} />}
          {current.path === 'logs' && <LogsScreen key={targetOf(hash)} jobId={targetOf(hash)} onExpired={onExpired} />}
          {current.path === 'history' && (targetOf(hash)
            // A new key for each job: nothing of the previous one stays on screen.
            ? <JobScreen key={targetOf(hash)} jobId={targetOf(hash)} csrf={session.csrfToken} onExpired={onExpired} />
            : <HistoryScreen onExpired={onExpired} />)}
        </main>
      </div>
    </div>
  );
}
