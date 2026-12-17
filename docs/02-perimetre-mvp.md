# Périmètre MVP

| Domaine | Must-have |
|---|---|
| Serveur | Linux Docker Compose, portail web, REST, MCP, PostgreSQL, Redis, S3 embarqués |
| Agents | Windows 11 x64, NVIDIA CUDA, démarrage à l'ouverture de session, mode arrière-plan, Tauri/tray, installation MSI, pas de service |
| File | FIFO globale persistante, un job à la fois par worker, multi-workers, réservation, annulation, relance, pause |
| Résilience | Reprise uploads, coupure réseau, reprise après crash, requeue bornée, fencing |
| Catalogue | Opérations versionnées et prédéfinies, import workflow ComfyUI API administrateur, manifestes extensibles |
| Providers | ComfyUI, Kokoro, Chatterbox, Whisper, FFmpeg, Remotion, ElevenLabs optionnel |
| Modèles | Préinstallation centralisée, intégrité, provenance, dépendances, tests compatibilité et licences |
| Vidéo IA | Wan 2.2 TI2V 5B, LTX-Video 2B, FramePack : candidats initiaux à valider |
| Voix | Profils vocaux, synthèse française, clonage autorisé, alternative payante facultative |
| Remotion | JSON déclaratif versionné, preview/standard/HQ, cache, benchmark, NVENC si disponible |
| Assets | Stockage permanent, import, métadonnées, preview, download, réutilisation, suppression contrôlée |
| Clients | Applications isolées, clés révocables, webhooks signés, OAuth intégré MCP |
| Administration | Un compte admin, gestion des workers, modèles, providers, versions, jobs, médias, logs, Playground |
| Ressources | Planification manuelle et seuils GPU/RAM/disque, pause/arrêt local et centralisés |
| Distribution | Version produit commune, MSI signé/vérifiable, mise à jour ciblée et rollback, GHCR/GitHub Releases |
| Qualité | CI sans GPU, tests unitaires/intégration/E2E simulés, recette matérielle manuelle |

## Hors MVP
- Linux/macOS comme workers ; MSI Windows seul ; pas de service Windows ni GPU AMD/Intel.
- Orchestration de DAG, pipelines, automatisations métier, validations créatives et publication.
- Marketplace, SDK public extensible par des tiers, multi-utilisateurs/RBAC, fédération OIDC, permissions granulaires et partage interapplications.
- Gestion de rétention automatique des assets, sauvegarde intégrée et infrastructure externe officiellement supportée.
- Traitements parallèles par worker, optimisation automatique GPU, téléchargement de modèles à la demande, détection jeux/batterie/inactivité.
- Compatibilité job entre versions différentes du produit ; Sentry ; runner GPU.

## Règle de périmètre
Une opération candidate bloquée par un problème de licence ou matériel reste non publiée et fait l'objet d'une décision de remplacement ; ne pas masquer une limitation en la qualifiant de support complet.
