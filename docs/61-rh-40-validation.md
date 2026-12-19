# RH-40 — file d'attente et historique des jobs

État : terminé. AC-23 reste partiel : RH-41 à RH-43 sont à faire.

## Écrans

- **File d'attente** : jobs en attente dans l'ordre FIFO avec leur position, motif de blocage du job de tête, jobs en cours ou en reprise avec progression et essai, pause et reprise globales, annulation. Le filtre par application ou opération ne change pas les positions. Aucune priorité.
- **Historique** : jobs de toutes les applications, filtres par état, application et identifiant d'opération, pages de 50.
- **Détail** : état, erreur, paramètres, entrées et sorties avec téléchargement et aperçu, essais (worker, état, dates, erreur), liens de relance, annulation et relance.

Toute action demande une confirmation et n'affiche que ce que le serveur renvoie ensuite. Un refus est affiché avec son code.

## API d'administration

`GET /queue`, `GET /jobs`, `GET /jobs/{id}`, `GET /jobs/{id}/assets/{assetId}/download`, `POST /jobs/{id}/cancel` et `/retry`, sous `/api/v1/admin`.

- Les listes ne portent ni paramètres ni prompt ; le détail les montre à l'administrateur. Le bail d'un essai n'est jamais rendu.
- Un lien n'est donné que pour un fichier **prêt** qui est une entrée ou une sortie **de ce job**. Il expire après 5 min et sa création est journalisée. L'aperçu s'ouvre dans un nouvel onglet : la console n'affiche aucun contenu d'un autre domaine, sa politique CSP reste inchangée.
- Annuler et relancer sont journalisés dans la transaction de l'action. La relance suit les règles d'un client (demande revalidée sur le catalogue actuel, nouveau job en fin de file) et est refusée pour une application désactivée. La clé `Idempotency-Key` de la console évite un doublon.

## Vérification

- `npm run check` (38 tests) et `npm run test:db` (109 tests, dont 6 nouveaux) : session et CSRF, ordre de la file, filtres et pages, détail sans bail, annulation et relance uniques et journalisées, liens limités aux fichiers du job.
- Essai manuel dans un navigateur, pile Compose locale et worker simulé : pause de la file, historique, détail d'un job terminé, liens du résultat (fichier récupéré), relance puis annulation.

## Limites

- La file n'affiche que les 200 premiers jobs en attente ; le filtre porte sur eux seuls.
- L'historique ne filtre ni par date ni par identifiant externe, et le filtre d'opération demande l'identifiant exact.
- La progression affichée dépend du rythme de lecture (5 s).
- Pas de test automatique de l'interface dans un navigateur ; l'essai manuel n'a comporté ni job en échec ni entrée.
