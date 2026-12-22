# Registre des décisions consolidées

**Légende** : V = validée par Daniel ; P = proposition d'implémentation ; T = à vérifier par prototype. Les décisions les plus récentes remplacent les précédentes.

| ID | Décision | Statut |
|---|---|---|
| D01 | RenderHub, produit indépendant de ContentShip ; Apache-2.0, dépôt et distributions publics | V |
| D02 | Plateforme multimédia extensible ; ComfyUI, Kokoro, Chatterbox, Whisper, FFmpeg, Remotion ; ElevenLabs optionnel | V |
| D03 | Agent installe et maintient automatiquement les providers et dépendances | V |
| D04 | Administration complète depuis le serveur | V |
| D05 | Modèles installés au préalable ; aucun téléchargement déclenché par un job | V |
| D06 | File FIFO globale, une seule tâche simultanée par worker, plusieurs workers supportés | V |
| D07 | Assets centralisés, conservés en permanence jusqu'à suppression explicite | V |
| D08 | Identité et clés API par application, isolation des assets et des jobs | V |
| D09 | Catalogue d'opérations prédéfinies ; pas de workflows ou code arbitraires venant des clients | V |
| D10 | REST + WSS, connexions initiées par le worker | V |
| D11 | Reprise intelligente selon le type d'incident, persistance des outputs locaux | V |
| D12 | Mise à jour de l'agent pilotée par le serveur avec vérification et rollback | V |
| D13 | Compte administrateur unique au MVP | V |
| D14 | Stack React/TS/Tailwind/shadcn, Fastify/Prisma/PostgreSQL, Redis/BullMQ, S3, Rust/Tokio/Tauri/SQLite, GitHub Actions/GHCR. Le 22/12/2026, la console passe de Tailwind/shadcn au [Backoffice Design System](87-console-design-system.md) de l’exploitant | V |
| D15 | Sentry exclu ; journaux et supervision natifs | V |
| D16 | Console complète + Playground générique issu des contrats | V |
| D17 | Catalogue initial préconfiguré et testé, sans marketplace | V |
| D18 | MCP production (jobs et assets), pas d'administration ; isolation par application | V |
| D19 | Moteur Remotion JSON déclaratif, pas de code React libre | V |
| D20 | Tâches unitaires : toute orchestration est externe | V |
| D21 | CI tests sans GPU ; tests réels manuels, pas de runner GPU au MVP | V |
| D22 | Catalogue extensible par l'administrateur via manifestes contrôlés | V |
| D23 | Sauvegarde/restauration externes, documentées ; pas d'interface de sauvegarde | V |
| D24 | Docker Compose autonome, infrastructure embarquée ; support d'infra externe post-MVP | V |
| D25 | Ressources : gestion manuelle + plages horaires et seuils ; pas de détection jeux/batterie/inactivité | V |
| D26 | Enregistrement worker par jeton temporaire à usage unique et identité révocable | V |
| D27 | Version produit unique ; worker de version différente ne prend aucune nouvelle tâche | V |
| D28 | Windows 11 x64 et GPU NVIDIA au MVP ; Linux seulement pour serveur | V |
| D29 | **Dernier arbitrage : application Windows en arrière-plan, dans la session utilisateur, Tauri facultatif ; aucun service Windows** | V |
| D30 | Wan 2.2 TI2V 5B et LTX-Video 2B 0.9.8, sous réserve des tests ; FramePack écarté ([ADR 0002](adr/0002-moteurs-et-licences.md)) | V/T |
| D31 | Kokoro + Chatterbox Multilingual + ElevenLabs facultatif ; profils vocaux. Comparaison élargie à d'autres moteurs à la demande de l'exploitant ([SP-08](70-sp-08-voix.md)) ; le 19/12/2026, Qwen3-TTS devient le moteur vocal principal, Kokoro est laissé de côté ([RH-28](71-rh-28-validation.md)) | V/T |
| D32 | Remotion Preview/Standard/Haute qualité, cache, concurrence interne configurable, NVENC si compatible, benchmark | V/T |
| D33 | MCP : OAuth intégré et clés API ; bibliothèque oidc-provider préférée à confirmer | V/T |

## Arbitrages non explicitement confirmés

- P01 : FIFO stricte sans saut d'une tâche incompatible ni priorité manuelle pour le MVP ; afficher le blocage. Cette baseline conservatrice respecte D06. Un saut au premier job compatible ou une priorité serait une modification à faire valider.
- P02 : version immuable d'une opération publiée ; défaut explicite fixé par admin, résolution épinglée à la soumission.
- P03 : PostgreSQL source de vérité, séquence globale d'admission, transaction de réservation, outbox, fencing et URL signées ; Redis/BullMQ pour exécution asynchrone/réconciliation.
- P04 : 3 tentatives calcul, 10 transfert, heartbeat 15 s, hors ligne après 60 s, grâce 30 min, jeton enrollment 15 min ; valeurs proposées et configurables.
- P05 : moteur S3 embarqué à sélectionner (licence, compatibilité, sauvegarde), reverse proxy TLS fourni par l'exploitant ; pas d'infrastructure externe officiellement supportée.
- P06 : conventions REST/OpenAPI, codes d'erreur, noms d'opérations, structures de données, limites par défaut : baseline proposée.
- P07 : ElevenLabs s'exécute côté serveur dans un exécuteur distant logique, une tâche à la fois, sans PC ; soumis à la même file FIFO, désactivé sans configuration. Aucun abonnement imposé.
- P08 : admin unique conserve possibilité de consulter l'ensemble, Playground rattaché à une application dédiée interne.
- P09 : interface française par défaut, conception responsive desktop-first ; internationalisation future possible.
- P10 : logs internes structurés, pas de télémétrie externe obligatoire ; Pino et tracing proposés.
- P11 : release SemVer tag sans v ; procédure de mise à jour agent à valider avec MSI et signature ; compatible uniquement même version pour jobs. Décidé le 19 décembre 2026 : les versions de l'agent sont signées en Ed25519 par une clé du projet (pas de certificat Authenticode au MVP) ; voir [SP-13](66-sp-13-mise-a-jour.md).
- P12 : seuils de ressources sont des conditions d'admission/sécurité, non une garantie de limitation physique de mémoire ou température.
- P13 : pas de gestion d'automatisation éditoriale, de LLM CLI ni de publication Postiz dans RenderHub ; cela relève de ContentShip.

## Preuves à obtenir
Consulter [phase 0](26-phase-0-prototypes.md). RAM du PC non renseignée, TGP et pilotes inconnus. Les modèles, voix, versions, compatibilités et licences ne sont pas certifiés à ce stade. Le catalogue ne doit publier en « prêt » que les opérations effectivement validées.
