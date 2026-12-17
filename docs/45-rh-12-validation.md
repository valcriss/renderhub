# RH-12 — notifications, réconciliation et redémarrage

État : terminé côté serveur. Aucun abonné ne consomme encore les notifications.

## Réalisation du 17 décembre 2026

- Chaque changement d'un job écrit un événement dans la même transaction (outbox, déjà en place). Le serveur le publie désormais dans une file BullMQ chaque seconde.
- L'identifiant de l'événement est celui de la tâche BullMQ : une copie encore en attente n'est pas doublée.
- Le consommateur relit l'événement en base, appelle l'abonné puis note `delivered_at`.
- Un événement publié et toujours non traité après une minute est renvoyé. Cela couvre un Redis vidé, un abonné en échec et un serveur arrêté entre-temps. BullMQ ne conserve rien : la base décide.
- Sans Redis, les événements restent dus en base et partent à son retour. Les erreurs sont journalisées au plus une fois toutes les 30 s.
- Les baux, nouveaux essais et nettoyages sont pilotés par la base ([RH-11](40-rh-11-validation.md)) : aucune tâche interne n'est à reconstruire dans Redis.
- Dépendance ajoutée : BullMQ 6.7 (MIT). Migration `20261217235000_outbox_delivery`.

## Vérification

`npm run check` et `npm run test:db` réussissent : livraison unique, Redis vidé entre publication et traitement, Redis vidé en marche, abonné en échec, Redis absent, aucun job créé par la reprise.

Un Compose local jetable a soumis un job, arrêté puis relancé Redis, puis vidé Redis et redémarré le serveur : tous les événements ont été livrés et un seul job existe.

## Limites et suites

- La livraison est « au moins une fois » : tout abonné doit dédupliquer par identifiant d'événement.
- L'abonné actuel ne fait qu'un journal de niveau `debug`. RH-18 (réveil des workers) et les webhooks s'y brancheront. Les événements livrés avant leur arrivée ne seront pas rejoués.
- Un seul horodatage de livraison : plusieurs abonnés indépendants demanderont un suivi chacun.
- L'ordre de livraison n'est pas garanti après une reprise.
- Les événements livrés ne sont pas purgés.
