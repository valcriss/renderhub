import { useEffect, useState } from 'react';
import { Button, Sidebar, UserMenu, type SidebarGroup } from '@valcriss/backoffice-ds-ui';
import { api, ApiError, type Session } from './api.ts';
import { consentOf, GROUPS, screenOf, targetOf } from './screens.ts';
import { Problem } from './ui.tsx';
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

const NAVIGATION: SidebarGroup[] = GROUPS.map((group) => ({
  id: group.id,
  label: group.label,
  items: group.screens.map((screen) => ({ id: screen.path || 'dashboard', label: screen.label, href: `#/${screen.path}`, icon: screen.icon })),
}));

type Props = { session: Session; onExpired: () => void; onSignedOut: () => void };

export function Layout({ session, onExpired, onSignedOut }: Props) {
  const [hash, setHash] = useState(window.location.hash);
  const [error, setError] = useState('');
  // On a narrow screen the navigation is folded until asked for.
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    const changed = () => {
      setHash(window.location.hash);
      setMenu(false);
    };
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
    <div className="shell">
      <div className="shell-nav" data-open={menu || undefined}>
        <Sidebar label="RenderHub" groups={NAVIGATION} activeId={current.path || 'dashboard'} />
      </div>
      <div className="shell-content">
        <header className="shell-header">
          <div className="shell-title">
          <div className="row">
            <span className="shell-toggle">
              <Button aria-label={menu ? 'Fermer le menu' : 'Ouvrir le menu'} onPress={() => setMenu(!menu)}>Menu</Button>
            </span>
            <h1>{consent ? 'Autoriser un client' : current.label}</h1>
          </div>
          <p className="muted">{consent ? 'Vérifiez ce qu’un client demande avant de lui donner accès.' : current.purpose}</p>
          </div>
          <div className="row">
            <Problem>{error}</Problem>
            <UserMenu name={session.email} label="Compte" onAction={() => void signOut()}
              items={[{ id: 'logout', label: 'Se déconnecter', icon: 'arrow-right-from-bracket' }]} />
          </div>
        </header>
        <main>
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
