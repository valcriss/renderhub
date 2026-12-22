/** The screens of the console, grouped as in the navigation. */
export const GROUPS = [
  { id: 'production', label: 'Production', screens: [
    { path: '', label: 'Tableau de bord', icon: 'house' },
    { path: 'queue', label: 'File d’attente', icon: 'clipboard-list' },
    { path: 'history', label: 'Historique', icon: 'chart-column' },
    { path: 'playground', label: 'Playground', icon: 'circle-info' },
  ] },
  { id: 'catalog', label: 'Catalogue', screens: [
    { path: 'catalog', label: 'Catalogue', icon: 'clipboard-list' },
    { path: 'operations', label: 'Opérations', icon: 'gear' },
    { path: 'assets', label: 'Assets', icon: 'clipboard-list' },
    { path: 'voices', label: 'Voix', icon: 'user' },
  ] },
  { id: 'administration', label: 'Administration', screens: [
    { path: 'workers', label: 'Workers', icon: 'gear' },
    { path: 'releases', label: 'Versions de l’agent', icon: 'chart-column' },
    { path: 'applications', label: 'Applications', icon: 'user' },
    { path: 'logs', label: 'Journaux', icon: 'clipboard-list' },
  ] },
] as const;

export const SCREENS = GROUPS.flatMap((group) => [...group.screens]);

const parts = (hash: string) => hash.replace(/^#\/?/, '').split('/');

/** Reached from an OAuth client only: not part of the navigation. */
export const consentOf = (hash: string) => (parts(hash)[0] === 'consent' ? parts(hash)[1] ?? '' : '');

export const screenOf = (hash: string) => SCREENS.find((screen) => screen.path === parts(hash)[0]) ?? SCREENS[0]!;

/** What follows the screen in the address: the job of a detail, or nothing. */
export const targetOf = (hash: string) => parts(hash)[1] ?? '';
