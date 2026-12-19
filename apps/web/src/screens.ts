/** The screens of the console, in the order of the navigation. `ticket` names the work still to come. */
export const SCREENS = [
  { path: '', label: 'Tableau de bord', icon: '▦' },
  { path: 'queue', label: 'File d’attente', icon: '≡' },
  { path: 'history', label: 'Historique', icon: '↺' },
  { path: 'workers', label: 'Workers', icon: '▣' },
  { path: 'catalog', label: 'Catalogue', icon: '◫' },
  { path: 'operations', label: 'Opérations', icon: '⚙', ticket: 'RH-42' },
  { path: 'playground', label: 'Playground', icon: '▷', ticket: 'RH-42' },
  { path: 'assets', label: 'Assets', icon: '▤', ticket: 'RH-43' },
  { path: 'applications', label: 'Applications', icon: '⬡', ticket: 'RH-43' },
] as const;

const parts = (hash: string) => hash.replace(/^#\/?/, '').split('/');

export const screenOf = (hash: string) => SCREENS.find((screen) => screen.path === parts(hash)[0]) ?? SCREENS[0];

/** What follows the screen in the address: the job of a detail, or nothing. */
export const targetOf = (hash: string) => parts(hash)[1] ?? '';
