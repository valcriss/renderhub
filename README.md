# RenderHub

**Cahier des charges consolidé — version documentaire 1.0.0 — 17 décembre 2026**

RenderHub est une plateforme open source de calcul multimédia déporté. Elle permet à des applications hébergées sur un serveur de demander la génération d'images, de vidéos, de voix, de sous-titres ou de compositions vidéo, puis de récupérer les résultats par API ou MCP. Les traitements locaux utilisent des agents Windows connectés au serveur, sans exposer de port entrant sur le PC.

Premier cas d'usage : ContentShip, pour la production de contenus de promotion de Le Budget. RenderHub est indépendant de ContentShip, de ses LLM, de ses scénarios, de son planning éditorial et de Postiz.

## Lecture et utilisation

1. Lire [vision](docs/01-vision-et-objectifs.md), [périmètre](docs/02-perimetre-mvp.md) et [décisions](docs/00-decisions.md).
2. Lire [architecture](docs/03-architecture-technique.md) et [phase 0](docs/26-phase-0-prototypes.md) avant de coder.
3. Utiliser [contrats](contracts/README.md), [exemples](examples/README.md), [critères](docs/23-criteres-acceptation.md) et [backlog](docs/24-backlog-mvp.md).
4. Suivre [AGENTS.md](AGENTS.md) pour l'implémentation assistée par IA.

## Statut

Le MVP est implémenté, en version `1.0.0` : serveur, console web, API REST, MCP avec OAuth, agent Windows et moteurs ComfyUI, Qwen3-TTS, Chatterbox, Whisper, Remotion et FFmpeg. La [recette de bout en bout](docs/89-rh-50-validation.md) a été exécutée sur un serveur et un PC. **Aucune release n’est publiée** ([préparation](docs/92-rh-51-preparation.md)). Les compatibilités et les limites mesurées sont dans les fiches de validation de `docs/` ; rien n’est garanti au-delà.

Pour installer et utiliser RenderHub : [guide utilisateur](docs/91-guide-utilisateur.md).

Le code original est publié sous [Apache-2.0](LICENSE). Les composants tiers restent soumis à leurs propres licences. Aucun poids de modèle ou profil vocal tiers n'est redistribué dans le dépôt.

## Organisation

- `docs/` : spécifications fonctionnelles et techniques, ADR, tests, roadmap.
- `contracts/` : OpenAPI 3.1 et JSON Schemas de référence pour le MVP.
- `examples/` : demandes et manifestes illustratifs, composition Remotion de démonstration.
- `backlog/` : tickets importables (JSON et CSV), dépendances, critères.
- `AGENTS.md` : règles de travail pour agents de développement.

Version documentaire et version future du produit sont indépendantes. La première release publique du produit sera décidée après recette.

## Développement initial

`npm ci` installe les dépendances. `npm run test:db` teste le modèle de données sur un PostgreSQL jetable (Docker requis, voir [RH-03](docs/33-rh-03-validation.md)). `npm run check` vérifie TypeScript, ESLint, les métadonnées du lockfile et les contrats. Le workspace Rust se vérifie avec `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings` et `cargo fmt --all -- --check`.

`compose.yaml` attend les variables `POSTGRES_PASSWORD`, `S3_ACCESS_KEY` et `S3_SECRET_KEY`, sans valeurs par défaut. [.env.example](.env.example) en liste les noms. Créer des valeurs uniques hors Git avant `docker compose up -d --build`. Les trois services de données restent privés au réseau Docker. L'overlay [compose.local.yaml](prototypes/rh02/compose.local.yaml) sert seulement aux tests locaux et publie le serveur et PostgreSQL sur l'interface de boucle locale. Le serveur crée le bucket `S3_BUCKET` (`renderhub` par défaut) au démarrage. Le [rapport RH-02](docs/32-rh-02-validation.md) précise les preuves et limites actuelles.
