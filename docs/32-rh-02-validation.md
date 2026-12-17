# RH-02 — validation du démarrage initial

État : terminé. Le serveur et les trois services de données démarrent sous Linux, et le serveur crée son bucket. Le portail web, MCP et l'authentification relèvent d'autres tickets.

## Réalisation du 17 décembre 2026

- `compose.yaml` contient PostgreSQL 18.6, Redis 7.2.12 et RustFS 1.0.7 avec images épinglées au digest, volumes nommés, réseau interne et contrôles de santé. Le serveur Fastify utilise la même version produit `0.1.0` que les autres espaces de travail.
- Redis 7.2 a été choisi pour ce socle conformément à la décision Redis. L'[éditeur confirme que la série 7.2.x reste sous BSD-3-Clause](https://redis.io/legal/licenses/). PostgreSQL utilise la [licence PostgreSQL](https://www.postgresql.org/about/licence/). La revue des images complètes se poursuit dans SP-12.
- Le serveur lance `prisma migrate deploy` avant d'écouter. La migration initiale crée `admin_accounts` avec une contrainte PostgreSQL imposant un seul compte. `seed:admin` lit le mot de passe depuis l'entrée standard, stocke un hash scrypt salé et refuse un second administrateur.
- `/health` vérifie que le processus répond. `/ready` vérifie PostgreSQL, Redis et le bucket S3 via `HeadBucket`.
- Au démarrage, le serveur crée le bucket `S3_BUCKET` (`renderhub` par défaut) s'il manque. Il ne le recrée pas en cours d'exécution : un bucket supprimé rend `/ready` indisponible jusqu'au redémarrage.

## Vérifications exécutées

- `npm run check` (huit tests Node) et `npm audit --audit-level=high` ont réussi.
- `docker compose ... up -d --build` sur volumes neufs a démarré les quatre services. Tous étaient `healthy` et `/ready` renvoyait 200.
- Une seule migration a été appliquée. Après redémarrage du serveur, `/ready` renvoyait 200 et le nombre de migrations appliquées restait à un.
- L'amorçage a créé un seul compte `admin` dont le hash commence par `scrypt$`. Un second amorçage a échoué. Une insertion SQL avec `id = 2` a été refusée par la contrainte `admin_accounts_singleton`.
- Redis arrêté, `/health` répondait 200 et `/ready` 503. Après son redémarrage, `/ready` répondait 200.
- En Compose de base, aucun port des services de données n'est publié. L'overlay local de test publie le serveur et PostgreSQL uniquement sur `127.0.0.1`.

## Validation sur hôte Linux

Essai du 17 décembre 2026 sur Ubuntu 22.04.5 (noyau 5.15.0), Docker 29.9.3 et Compose 5.7.0, avec `compose.yaml` seul, des volumes neufs et des secrets aléatoires créés sur l'hôte. Le code testé était la copie de travail contenant la création du bucket.

- `npm run check` (douze tests Node, exécutés sur le poste Windows) a réussi.
- Les quatre services étaient `healthy`, sans redémarrage ni port publié, sur un réseau `internal`. `/health` et `/ready` répondaient 200.
- Le bucket `renderhub` et la migration unique ont été créés. Le second amorçage et une insertion `id = 2` ont été refusés.
- Après `down` puis `up`, l'objet témoin, le compte et la migration étaient conservés.
- Redis arrêté : `/health` 200, `/ready` 503, puis 200 après redémarrage.
- Bucket supprimé : `/ready` 503. Après redémarrage du serveur, le bucket était recréé et `/ready` répondait 200.
- Un multipart de 11 MiB en trois parties a été relu avec le même SHA-256, sur volume Docker nommé.
- Les conteneurs, volumes, réseau, images, cache de build et fichiers de l'essai ont été supprimés ensuite.

## Limites

- AC-01 n'est pas acquis dans son ensemble : l'interface web, REST métier et MCP manquent.
- Le redémarrage de l'hôte Linux n'a pas été testé, l'hôte étant partagé avec d'autres services.
- L'image du serveur s'exécute en `root`. À corriger avant la release.
- Le serveur, le portail web et MCP ne fournissent encore aucune fonction métier. Les routes et la sécurité d'administration relèvent des tickets suivants.
- La configuration d'environnement utilise une URL PostgreSQL construite depuis `POSTGRES_PASSWORD`. Le mot de passe doit être encodé pour l'URL s'il contient des caractères réservés. Le test utilisait une valeur hexadécimale aléatoire. Le traitement robuste des secrets de déploiement reste à finaliser avant la release.
- Les images tierces sont épinglées. La revue de licence et des composants de leurs couches reste suivie dans SP-12.
