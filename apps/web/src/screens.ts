/** The screens of the console, in the order of the navigation. */
export const SCREENS = [
  { path: '', label: 'Tableau de bord', icon: '▦' },
  { path: 'queue', label: 'File d’attente', icon: '≡' },
  { path: 'history', label: 'Historique', icon: '↺' },
  { path: 'workers', label: 'Workers', icon: '▣' },
  { path: 'releases', label: 'Versions de l’agent', icon: '⇧' },
  { path: 'catalog', label: 'Catalogue', icon: '◫' },
  { path: 'operations', label: 'Opérations', icon: '⚙' },
  { path: 'playground', label: 'Playground', icon: '▷' },
  { path: 'assets', label: 'Assets', icon: '▤' },
  { path: 'voices', label: 'Voix', icon: '♪' },
  { path: 'applications', label: 'Applications', icon: '⬡' },
  { path: 'logs', label: 'Journaux', icon: '☰' },
] as const;

const parts = (hash: string) => hash.replace(/^#\/?/, '').split('/');

/** Reached from an OAuth client only: not part of the navigation. */
export const consentOf = (hash: string) => (parts(hash)[0] === 'consent' ? parts(hash)[1] ?? '' : '');

export const screenOf = (hash: string) => SCREENS.find((screen) => screen.path === parts(hash)[0]) ?? SCREENS[0];

/** What follows the screen in the address: the job of a detail, or nothing. */
export const targetOf = (hash: string) => parts(hash)[1] ?? '';
