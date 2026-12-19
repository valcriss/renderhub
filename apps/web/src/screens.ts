/** The screens of the console, in the order of the navigation. `ticket` names the work still to come. */
export const SCREENS = [
  { path: '', label: 'Tableau de bord', icon: '▦' },
  { path: 'queue', label: 'File d’attente', icon: '≡', ticket: 'RH-40' },
  { path: 'history', label: 'Historique', icon: '↺', ticket: 'RH-40' },
  { path: 'workers', label: 'Workers', icon: '▣', ticket: 'RH-41' },
  { path: 'operations', label: 'Opérations', icon: '⚙', ticket: 'RH-42' },
  { path: 'playground', label: 'Playground', icon: '▷', ticket: 'RH-42' },
  { path: 'assets', label: 'Assets', icon: '▤', ticket: 'RH-43' },
  { path: 'applications', label: 'Applications', icon: '⬡', ticket: 'RH-43' },
] as const;

export const screenOf = (hash: string) => SCREENS.find((screen) => screen.path === hash.replace(/^#\/?/, '')) ?? SCREENS[0];
