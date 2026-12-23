/** The screens of the console, grouped as in the navigation. */
export const GROUPS = [
  { id: 'production', label: 'Production', screens: [
    { path: '', label: 'Tableau de bord', icon: 'house',
      purpose: 'Voyez d’un coup d’œil si les PC sont disponibles, ce qui tourne, les alertes et l’activité récente.' },
    { path: 'queue', label: 'File d’attente', icon: 'clipboard-list',
      purpose: 'Suivez le job en cours et ceux qui attendent ; annulez un job ou mettez la distribution en pause.' },
    { path: 'history', label: 'Historique', icon: 'chart-column',
      purpose: 'Retrouvez les jobs terminés, échoués ou annulés, consultez leur détail et relancez-les.' },
    { path: 'playground', label: 'Playground', icon: 'circle-info',
      purpose: 'Essayez une opération à la main, avec la même file et les mêmes contrôles que les applications.' },
  ] },
  { id: 'catalog', label: 'Catalogue', screens: [
    { path: 'catalog', label: 'Catalogue', icon: 'clipboard-list',
      purpose: 'Importez, examinez et publiez les moteurs et les modèles que vos PC peuvent installer.' },
    { path: 'operations', label: 'Opérations', icon: 'gear',
      purpose: 'Gérez ce que les applications peuvent demander : versions, publication et désactivation.' },
    { path: 'assets', label: 'Assets', icon: 'clipboard-list',
      purpose: 'Retrouvez les fichiers importés ou produits ; prévisualisez-les, téléchargez-les ou supprimez-les.' },
    { path: 'voices', label: 'Voix', icon: 'user',
      purpose: 'Créez des voix à partir d’un enregistrement autorisé, écoutez-les et désactivez-les.' },
  ] },
  { id: 'administration', label: 'Administration', screens: [
    { path: 'workers', label: 'Workers', icon: 'gear',
      purpose: 'Associez vos PC, choisissez ce qu’ils installent et fixez quand et comment ils travaillent.' },
    { path: 'releases', label: 'Versions de l’agent', icon: 'chart-column',
      purpose: 'Importez les versions signées de l’agent et déployez-les sur vos PC.' },
    { path: 'applications', label: 'Applications', icon: 'user',
      purpose: 'Déclarez les applications clientes, leurs clés d’API et leurs notifications.' },
    { path: 'logs', label: 'Journaux', icon: 'clipboard-list',
      purpose: 'Consultez le journal technique des jobs et la trace des actions d’administration.' },
  ] },
] as const;

export const SCREENS = GROUPS.flatMap((group) => [...group.screens]);

const parts = (hash: string) => hash.replace(/^#\/?/, '').split('/');

/** Reached from an OAuth client only: not part of the navigation. */
export const consentOf = (hash: string) => (parts(hash)[0] === 'consent' ? parts(hash)[1] ?? '' : '');

export const screenOf = (hash: string) => SCREENS.find((screen) => screen.path === parts(hash)[0]) ?? SCREENS[0]!;

/** What follows the screen in the address: the job of a detail, or nothing. */
export const targetOf = (hash: string) => parts(hash)[1] ?? '';
