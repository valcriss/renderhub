# RenderHub

**Cahier des charges consolidé — version documentaire 1.0.0 — 17 décembre 2026**

RenderHub est une plateforme open source de calcul multimédia déporté. Elle permet à des applications hébergées sur un serveur de demander la génération d'images, de vidéos, de voix, de sous-titres ou de compositions vidéo, puis de récupérer les résultats par API ou MCP. Les traitements locaux utilisent des agents Windows connectés au serveur, sans exposer de port entrant sur le PC.

Premier cas d'usage : ContentShip, pour la production de contenus de promotion de Le Budget. RenderHub est indépendant de ContentShip, de ses LLM, de ses scénarios, de son planning éditorial et de Postiz.

## Lecture et utilisation

1. Lire [vision](docs/01-vision-et-objectifs.md), [périmètre](docs/02-perimetre-mvp.md) et [décisions](docs/00-decisions.md).
2. Lire [architecture](docs/03-architecture-technique.md) et [phase 0](docs/26-phase-0-prototypes.md) avant de coder.
3. Utiliser [contrats](contracts/README.md), [exemples](examples/README.md), [critères](docs/23-criteres-acceptation.md) et [backlog](docs/24-backlog-mvp.md).
4. Suivre [AGENTS.md](AGENTS.md) pour l'implémentation assistée par IA.

## Statut du dossier

Le dépôt contient les spécifications et un début d'implémentation `0.1.0`. Le Compose démarre le serveur et les services de données, avec une API limitée à `/health`, `/ready`, à la [connexion administrateur](docs/34-rh-04-validation.md), à la [gestion des applications et clés](docs/35-rh-05-validation.md), avec des [webhooks signés](docs/59-rh-36-validation.md) et une première [console web](docs/60-rh-39-validation.md) avec [file et historique des jobs](docs/61-rh-40-validation.md), [workers et catalogue](docs/62-rh-41-validation.md), [opérations et Playground](docs/63-rh-42-validation.md), [assets et applications](docs/64-rh-43-validation.md), [journaux et audit](docs/65-rh-44-validation.md), [mise à jour signée de l’agent](docs/67-rh-45-validation.md) et [son déploiement depuis la console](docs/68-rh-46-validation.md), au [catalogue d'opérations](docs/36-rh-07-validation.md), à la [soumission et au suivi des jobs](docs/37-rh-08-validation.md), à la [file d'attente](docs/38-rh-09-validation.md), à [l'annulation et aux nouveaux essais](docs/39-rh-10-validation.md), à la [reprise après coupure](docs/40-rh-11-validation.md) et à l'[import d'assets](docs/41-rh-13-validation.md), puis à leur [aperçu, téléchargement et suppression](docs/57-rh-15-validation.md). Les workers peuvent [s'enrôler et être révoqués](docs/43-rh-16-validation.md). La [fin d'un job par un worker](docs/42-rh-14-validation.md) existe côté serveur, sans route. Les [notifications survivent à une perte de Redis](docs/45-rh-12-validation.md). Le [cœur de l'agent Windows](docs/44-rh-17-validation.md) tourne en arrière-plan et [se relie au serveur](docs/46-rh-18-validation.md), et [exécute des jobs](docs/47-rh-19-validation.md), dans les limites de [plages horaires, seuils et pauses](docs/58-rh-20-validation.md), avec un [moteur de test](docs/50-rh-23-validation.md) seulement, refusé en production. Une [CI et un MSI non signé](docs/51-rh-48-validation.md) sont en place. Les compositions vidéo sont [validées à la soumission](docs/52-rh-33-validation.md), sans moteur de rendu pour l'instant. Un [adaptateur ComfyUI et quatre workflows image](docs/53-rh-24-validation.md) sont installés par l'agent et essayés sur GPU, ainsi que [deux workflows vidéo Wan en 480p](docs/54-rh-25-validation.md), de qualité limitée, et [deux workflows LTX-Video](docs/55-rh-26-validation.md), bien plus rapides mais au mouvement faible, puis [l'interpolation d'images et l'agrandissement de vidéo](docs/56-rh-27-validation.md). Le serveur tient le [catalogue des providers et modèles](docs/48-rh-21-validation.md), que [l'agent installe](docs/49-rh-22-validation.md) ; les moteurs réels fournis sont ComfyUI, Qwen3-TTS, [Remotion](docs/73-rh-34-validation.md) et [FFmpeg](docs/76-rh-32-validation.md), avec des [profils de rendu](docs/77-rh-35-validation.md). La [transcription et les sous-titres](docs/78-rh-31-validation.md) passent par Whisper. La [voix française de Kokoro a été évaluée](docs/69-sp-07-kokoro.md) et n'est pas retenue comme voix par défaut. Le [rendu Remotion a été essayé](docs/72-sp-09-remotion.md) sur le PC cible, comme l'[encodage NVENC](docs/74-sp-10-nvenc.md) et la [transcription avec Whisper](docs/75-sp-14-whisper-ffmpeg.md). Une [comparaison de voix clonées](docs/70-sp-08-voix.md) place Qwen3-TTS nettement en tête . Des [profils de voix et la synthèse avec Qwen3-TTS](docs/71-rh-28-validation.md) sont intégrés. [Chatterbox Multilingual](docs/85-rh-29-validation.md) utilise les mêmes profils pour la narration française. Le portail web, MCP, les autres moteurs et l'agent opérationnel restent à développer. Les choix explicitement validés sont normatifs. Les hypothèses techniques font l'objet de prototypes documentés.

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
