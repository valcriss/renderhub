# Déploiement et exploitation

## Docker Compose autonome
Services web, server, mcp, PostgreSQL, Redis/BullMQ, S3 compatible, et composant OAuth intégré à l'application (ou service interne si nécessaire au choix de bibliothèque). Aucun service externe PostgreSQL/Redis/S3 officiellement requis ou supporté au MVP. ElevenLabs optionnel. Service S3 exact à trancher après revue licence et tests compatibilité. Volumes persistants DB, Redis si utile, objets, configuration. Docker compose n'expose que les endpoints nécessaires ; DB/Redis/bucket interne non publics.

Le socle actuel utilise `compose.yaml` et `.env.example`. `prototypes/rh02/compose.local.yaml` publie des ports sur `127.0.0.1` pour les essais locaux. La console web est construite dans l’image du serveur et servie par lui, sur le même port ([RH-39](60-rh-39-validation.md)). Les images applicatives publiées et MCP sont encore à fournir. HTTPS/WSS via reverse proxy de l'exploitant (Traefik/Nginx/Caddy ; pas de proxy obligatoire embarqué proposé). Swagger et MCP accessibles aux audiences autorisées. Le reverse proxy relaie aussi le WebSocket `/ws/workers` des agents. URL signées doivent fonctionner depuis le PC distant, sans exposer console/bucket public. Voir [RH-13](41-rh-13-validation.md) pour `S3_ENDPOINT_PUBLIC`.

## Variables proposées
PUBLIC_BASE_URL, DATABASE_URL (interne), REDIS_URL (interne), S3_ENDPOINT_INTERNAL, S3_ENDPOINT_PUBLIC, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY, SESSION_SECRET, MASTER_KEY, OAUTH_ISSUER, JOB_LEASE_SECONDS, HEARTBEAT_SECONDS, RECOVERY_GRACE_SECONDS, LOG_LEVEL, LOG_RETENTION_DAYS, LOG_MAX_SIZE, LOG_MAX_FILES. Aucune valeur secrète réelle dans .env.example. Tests utilisent secrets factices. Générer les credentials initiaux et faire changer le password admin.

## Installation
1. Configurer .env, domaine/TLS, volumes et images version choisie.
2. Démarrer services, health checks et migrations, initialiser admin unique par commande/entrée protégée.
3. Créer application, enrollment, installer MSI Windows, ouvrir session, connecter agent.
4. Sélectionner providers et modèles, tests installation, publier opérations, Playground.
5. Configurer clé API ou OAuth et webhook (clé `SECRETS_ENCRYPTION_KEY` requise, sortie HTTPS du conteneur serveur, voir [RH-36](59-rh-36-validation.md)). Faire test de bout en bout.
6. Documenter accès, stockage, limites et maintenance.

## Supervision sans Sentry
Logs JSON Pino/tracing proposés, requestId, appId/jobId/attemptId/workerId (sans secrets), santé /health et /ready, métriques état/file, stockage, worker ; rotation bornée et interface journaux. Ne pas émettre télémétrie externe obligatoire.

## Sauvegarde externe
Pas de scheduler/écran intégré. Procédure documentée : drainer admissions et uploads ou utiliser snapshot cohérent DB+objets, dump PostgreSQL, snapshot/miroir S3, sauvegarder .env et clé maître/credentials sous chiffrement externe, versions de déploiement. Documenter exclusion des caches, modèles et runtimes locaux reconstruits. Retenir copies hors site et faire test de restauration.

Les scripts et la procédure sont décrits dans [RH-47](84-rh-47-sauvegarde-restauration.md).

Restauration : environnement isolé, restaurer clé/config, S3 et DB, appliquer migrations compatibles, reconstruire Redis/outbox à partir DB, vérifier checksums et références, invalider anciennes leases, reprendre jobs récupérables, vérifier OAuth/grants/credentials et ré-enregistrer si besoin, valider test job puis rouvrir accès. Pas de garantie de récupération si interruption avant commit asset.

## OAuth

OAuth est actif quand `PUBLIC_BASE_URL` (origine HTTPS publique, sans chemin ; elle sert d'émetteur, à la place du `OAUTH_ISSUER` envisagé) et `SECRETS_ENCRYPTION_KEY` sont renseignés. Le proxy doit transmettre `/oauth/*` et `/.well-known/*` au serveur. Voir [RH-06](80-rh-06-validation.md).
