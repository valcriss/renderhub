# Architecture technique

```mermaid
flowchart TD
  C[ContentShip / n8n / autres] -->|HTTPS REST| API[Fastify API]
  AI[ChatGPT / Claude] -->|Streamable HTTP MCP + OAuth| MCP[Serveur MCP]
  UI[React admin] --> API
  MCP --> API
  API --> PG[(PostgreSQL / Prisma)]
  API --> Q[(Redis / BullMQ)]
  API --> S3[(Stockage S3 embarqué)]
  API --> AUTH[Autorisation OAuth intégrée]
  A[Agent Rust session Windows] -->|HTTPS + WSS sortants| API
  A -->|URL signées| S3
  A --> E[Provider isolé, un job]
  API --> X[Exécuteur ElevenLabs facultatif]
  X --> S3
```

## Choix de stack validés
React, TypeScript, Tailwind CSS et shadcn/ui ; Fastify, Prisma, PostgreSQL ; Redis/BullMQ ; S3 compatible ; OpenAPI/Swagger, SDK TypeScript MCP ; Rust/Tokio/Reqwest/Tungstenite, SQLite, Tauri/React, Sysinfo/NVML ; Python isolé selon provider ; Docker Compose, GitHub Actions, GHCR/GitHub Releases. Pas de Sentry.

## Frontières et modules
- Control plane : admin, auth, catalogue, desired state, orchestration technique des tâches unitaires, réservation, historique, notifications.
- Data plane : transferts d'assets, exécution locale, cache, logs, stockage. Aucun accès DB/Redis direct depuis un worker ou client.
- MCP : façade mince sur les mêmes services métier et contrôles d'accès que REST ; pas de duplication des règles.
- OAuth : composant intégré, pas de serveur d'identité externe imposé ; secrets/clients/consentements persistants.
- Agent : connexion persistante WSS utilisée pour notification ; état durable synchronisé via REST. Exécution dans la session interactive, même si fenêtre Tauri fermée. Pas de service.
- ElevenLabs optionnel : exécuteur serveur logique (P07), soumis à l'admission FIFO, conserve la clé chiffrée, aucun transfert de secret au PC.

## Source de vérité et garanties
PostgreSQL conserve demandes, état, tentatives, dépendances d'assets, index FIFO et jetons de réservation. Une transaction unique crée job + outbox ; consommateur BullMQ idempotent. Redis ne décide pas seul de l'état. Un processus de réconciliation recrée les notifications et les tâches internes manquantes. La file d'admission est ordonnée par une séquence monotone.

La réservation compare atomiquement état, disponibilité, compatibilité, version et occupation ; fournit un ID de tentative et un bail opaque. Toutes les mutations vérifient le bail/tentative actif. Aucune promesse de calcul exactly-once sur réseau coupé ; publication canonique du résultat au plus une fois.

## Monorepo cible
```
apps/{server,web,mcp,agent,agent-desktop}
packages/{contracts,api-client,ui,provider-sdk-internal}
providers/{comfyui,kokoro,chatterbox,whisper,ffmpeg,remotion,elevenlabs}
infrastructure/{docker,installers,migrations}
tests/{unit,integration,e2e,fixtures}
docs/
```
Le SDK interne n'est pas un SDK public de plugins au MVP. Les versions produit sont synchronisées ; les versions de contrats, modèles, opérations et logiciels tiers sont indépendantes.

## Flux réseau
HTTPS/WSS derrière reverse proxy TLS, authentification séparée par type d'acteur, URL S3 signées de courte durée exposées via endpoint accessible aux workers. Les workers n'ouvrent aucun port public ; providers locaux sur loopback. Websocket de l'admin ou SSE pour la supervision, distinct du canal worker. Le serveur ne considère jamais une notification comme un accusé durable.

## Paramètres ouverts
S3 embarqué, politique stricte de blocage en tête FIFO, valeurs de timeout, méthode d'installation et fiabilité GPU sont documentés dans le registre des décisions.
