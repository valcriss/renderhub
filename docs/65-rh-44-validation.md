# RH-44 — journaux natifs et audit

État : terminé. AC-24 est couvert (journaux natifs, rotation, santé, aucune dépendance Sentry) ; AC-23 reste partiel avec RH-42 et RH-43.

## Journaux du serveur

- Lignes JSON (Pino) sur la sortie standard, niveau `LOG_LEVEL` (`info` par défaut). Identifiant de requête unique (UUID), le même que `requestId` des réponses d'erreur.
- Les chaînes de requête ne sont pas écrites. Les signatures d'URL, jetons `Bearer`, clés API, jetons et identifiants de worker, secrets de webhook, mots de passe d'URL et champs `password`, `secret`, `token`, `cookie`, `authorization` sont masqués dans les messages et les erreurs.
- `/health` et `/ready` n'écrivent que leurs échecs.
- Rotation par Docker : `LOG_MAX_SIZE` (`10m`) et `LOG_MAX_FILES` (5), pour les quatre services.

## Journal des jobs

- Table `log_entries` (migration `20261219160000_log_entries`), remplie par des **déclencheurs PostgreSQL** : chaque changement d'état d'un job ou d'une tentative, et chaque envoi de webhook abandonné. Aucun chemin du code ne peut l'oublier.
- Elle ne contient que des identifiants et des codes d'erreur : ni paramètres, ni messages de provider, ni chemins.
- Les échecs des tâches de fond du serveur y ajoutent une entrée sans leur cause, qui reste dans la sortie du conteneur.
- Purge après `LOG_RETENTION_DAYS` jours (30). L'audit des administrateurs n'est pas purgé.
- Les jobs antérieurs à la migration n'ont pas d'entrées.

## Console et API

Écran **Journaux** : journal filtrable par niveau, source, job, tentative et worker ; export NDJSON des 10 000 entrées les plus récentes du filtre ; onglet **Audit** des actions d'administration. La page d'un job ouvre son journal.

Routes : `GET /api/v1/admin/logs`, `GET /api/v1/admin/logs/export` (journalisée), `GET /api/v1/admin/audit`. Session administrateur obligatoire.

## Vérification

- `npm run check` (47 tests) : masquage, lignes JSON sans secret ni chaîne de requête, rétention, absence de paquet Sentry dans `package-lock.json` et `Cargo.lock`.
- `npm run test:db` (116 tests) : entrées écrites par les déclencheurs, filtres, pagination, export, audit, purge, accès refusé sans session ; schéma Prisma et migrations concordants.
- `npm run test:compose-e2e` réussi.
- Essai manuel, pile Compose locale et données fictives : rotation configurée sur les quatre conteneurs, aucune valeur secrète de l'essai dans la sortie du serveur, journal, audit, export, lien depuis un job, largeur mobile.

## Limites

- Les journaux de l'agent restent sur le PC : le protocole ne les transporte pas. `agent.log` tourne à 5 Mio (un fichier précédent) ; `comfyui.log` est réécrit à chaque exécution ; `install.log` n'est pas tourné. L'agent n'est pas modifié par ce ticket.
- Les échecs d'installation d'un worker s'affichent sur sa page, pas dans le journal.
- Pas de traçage distribué (`tracing`) : la proposition n'a pas été retenue pour le MVP.
- Le masquage repose sur des motifs : un secret d'une forme inconnue ne serait pas reconnu.
