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

Ce ZIP est un dossier de spécifications, non une application prête à exécuter. Les choix explicitement validés sont normatifs. Les détails d'implémentation proposés (identifiants, schémas, routes, valeurs par défaut) servent de base de développement ; ils ne sont pas des décisions utilisateur supplémentaires. Les hypothèses techniques font l'objet de prototypes et ne constituent pas des résultats de tests.

Licence retenue pour le futur code original : Apache-2.0. Les composants tiers restent soumis à leurs propres licences ; aucune redistribution de poids, de binaires tiers ou de voix n'est incluse dans cette archive.

## Organisation

- `docs/` : spécifications fonctionnelles et techniques, ADR, tests, roadmap.
- `contracts/` : OpenAPI 3.1 et JSON Schemas de référence pour le MVP.
- `examples/` : demandes et manifestes illustratifs, composition Remotion de démonstration.
- `backlog/` : tickets importables (JSON et CSV), dépendances, critères.
- `AGENTS.md` : règles de travail pour agents de développement.

Version documentaire et version future du produit sont indépendantes. La première release publique du produit sera décidée après recette.
