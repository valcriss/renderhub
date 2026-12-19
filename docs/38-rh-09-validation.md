# RH-09 — réservation FIFO et occupation

État : terminé côté serveur. La réservation est un service interne : aucun worker ne peut encore l'appeler, faute d'identité (RH-16) et de protocole (RH-18).

## Réalisation du 17 décembre 2026

- `claimJob` réserve le plus ancien job en file pour un worker : tentative, jeton de bail de 256 bits dont seul le SHA-256 est stocké, bail de 60 s, état `assigned` et événement `job.status_changed`, dans une seule transaction.
- FIFO stricte (P01) : si le worker ne peut pas exécuter la tête de file, il ne reçoit rien, même s'il pourrait exécuter le job suivant.
- Un worker est éligible s'il a été vu depuis moins de 60 s, porte la version exacte du produit, est déclaré prêt, annonce l'opération et sa version, et n'a aucune tentative active.
- Les réservations et la pause passent l'une après l'autre. Après la réponse à une pause, aucune réservation ne peut encore aboutir.
- `POST /api/v1/admin/queue/pause` et `/resume`, audités. La pause laisse entrer les jobs et ne touche pas aux tâches en cours.
- `GET /api/v1/queue` : pause, nombre de jobs en file de l'application, blocage.
- Migration `20261217200000_queue` : `workers.ready`, `workers.ready_operations` et la table `queue_settings`.

## Motifs de blocage

`blockedReason` d'un job en file :

| Valeur | Sens |
|---|---|
| `queue_paused` | La file est en pause (tous les jobs en file) |
| `no_worker` | Aucun worker enregistré |
| `no_worker_online` | Aucun worker vu récemment |
| `version_mismatch` | Aucun worker connecté à la bonne version |
| `worker_not_ready` | Aucun worker prêt |
| `worker_paused` | Worker mis en pause par l'administrateur ([RH-20](58-rh-20-validation.md)) |
| `worker_unavailable` | Worker hors plage, seuil dépassé ou pause locale ([RH-20](58-rh-20-validation.md)) |
| `operation_not_supported` | Aucun worker prêt n'a cette opération |
| `workers_busy` | Les workers compatibles sont occupés (attente normale) |
| `queue_head_blocked` | Un job plus ancien bloque la file |

Seule la tête de file porte un motif propre. Les autres jobs ne révèlent rien sur elle.

## Vérification

`npm run check` et `npm run test:db` réussissent, dont douze réservations simultanées par trois workers simulés sur deux jobs. Les workers sont créés directement en base : aucun agent réel n'a été essayé.

## Limites et suites

- Pas de route `/worker/claim` : RH-16 et RH-18, qui rempliront aussi `ready`, `readyOperations` et `lastSeenAt`.
- Un bail expiré n'est pas repris : le worker reste occupé et le job `assigned` jusqu'à RH-11.
- Rien ne termine encore une tentative : RH-10 et RH-14.
- Un job en tête qu'aucun worker ne peut exécuter bloque la file sans moyen de l'annuler avant RH-10.
- Plages horaires, seuils et pause par worker ne sont pas modélisés ; `ready` devra les refléter.
- Essai Compose et redéploiement Linux non faits pour ce ticket.
