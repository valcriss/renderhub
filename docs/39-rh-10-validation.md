# RH-10 — machine d'états, annulation et nouveaux essais

État : terminé côté serveur. Les comptes rendus des workers sont des services internes, sans route avant RH-16 et RH-18.

## Réalisation du 17 décembre 2026

- La base refuse toute transition absente du diagramme de [gestion des jobs](05-gestion-des-jobs.md) (migration `20261217220000_job_transitions`).
- `reportAttempt` fait avancer une tentative (`running`, `uploading`). La progression ne recule pas et reste sous 100 tant que les sorties manquent.
- `failAttempt` clôt une tentative et classe l'erreur selon [les catégories](17-gestion-des-incidents.md). Le serveur décide de réessayer. Le worker peut seulement y renoncer.
- Les deux exigent le worker et le jeton de bail d'une tentative active.
- Trois tentatives au plus. Délai de 30 s puis 60 s, à 20 % près. Le job en attente est `retrying`, puis revient en queue de file.
- `POST /api/v1/jobs/{id}/cancel` : immédiat pour un job `queued` ou `retrying`. Sinon `cancelRequested`, et le job n'est `cancelled` que lorsque son worker s'arrête, même sur une autre erreur.
- `POST /api/v1/jobs/{id}/retry` : nouveau job depuis un job terminé, échoué ou annulé, avec la même version, revalidé, `retryOf` renseigné, `Idempotency-Key` accepté.
- Le client ne lit que des messages fixes par catégorie, jamais le texte du worker. `retryOf` a été ajouté au contrat `job-status`.

## Catégories réessayées

| Réessayée | Définitive |
|---|---|
| PROVIDER_UNAVAILABLE, RESOURCE_EXHAUSTED, PROVIDER_CRASH, EXECUTION_TIMEOUT, TRANSFER_ERROR, LEASE_EXPIRED, EXTERNAL_RATE_LIMIT, INTERNAL_ERROR | VALIDATION_ERROR, MODEL_MISSING, MODEL_INTEGRITY, CANCELLED, EXTERNAL_AUTH |

Un code inconnu devient INTERNAL_ERROR. Les nombres et les délais sont des valeurs proposées (P04), pas encore configurables.

## Vérification

`npm run check` et `npm run test:db` réussissent. Les workers sont simulés en appelant les services : aucun agent réel, aucun essai Compose.

## Limites et suites

- Un retour de `retrying` en file se fait à la prochaine demande de réservation. Sans worker qui demande, le job reste `retrying` après son délai. RH-12 pourra le déclencher périodiquement.
- Un worker disparu laisse son job actif, ou son annulation en attente, jusqu'à l'expiration du bail (RH-11).
- La fin réussie d'une tentative et ses sorties relèvent de RH-14, qui devra la refuser si l'annulation est demandée.
- Le quota de 10 essais de transfert concerne la reprise d'un envoi dans une tentative (RH-14). Un échec TRANSFER_ERROR déclaré compte parmi les trois tentatives.
- Le détail technique d'une erreur n'est pas conservé (RH-44).
- Aucune route d'administration ne permet d'annuler le job d'une application.
