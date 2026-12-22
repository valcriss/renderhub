# Backlog MVP

66 tickets, dont 14 prototypes. Importables via backlog/tickets.json et tickets.csv. Les IDs sont locaux, pas des issues GitHub créées. Priorités P0 socle/risques bloquants, P1 périmètre MVP. RH-01, RH-02, RH-03, RH-04, RH-05, RH-06, RH-07, RH-08, RH-09, RH-10, RH-11, RH-12, RH-13, RH-14, RH-15, RH-16, RH-18, RH-19, RH-20, RH-21, RH-22, RH-23, RH-24, RH-25, RH-26, RH-27, RH-28, RH-29, RH-30, RH-31, RH-32, RH-33, RH-34, RH-35, RH-36, RH-37, RH-38, RH-39, RH-40, RH-41, RH-43, RH-44, RH-47, RH-48, RH-49, SP-01, SP-02, SP-03, SP-05, SP-06, SP-07, SP-08, SP-09, SP-10, SP-11, SP-12 et SP-14 sont terminés. SP-04 est abandonné.

## Reste à faire

Statuts revus le 22 décembre 2026 à partir des documents de validation et des commits. Un ticket n’est terminé que si son critère est prouvé.

| Ticket | Ce qui manque |
|---|---|
| RH-17 | Essai manuel de l’icône : ouvrir les journaux, quitter ([validation](44-rh-17-validation.md)). |
| SP-13 | Démarrage à l’ouverture de session de l’agent installé par le MSI ([rapport](66-sp-13-mise-a-jour.md)). |
| RH-45 | Clé de signature du projet (`apps/agent/release-key.pub` est vide) ; retour arrière après une session coupée pendant une mise à jour. Dépend de RH-17 et SP-13. |
| RH-46 | Réalisé. Attend RH-45. |
| RH-42 | Essai d’une version en brouillon depuis le Playground, prévu par [docs/09](09-gestion-des-operations.md). |
| RH-50 | Recette manuelle de bout en bout. Attend RH-42 et RH-46 parmi ses dépendances. |
| RH-51 | Release publique. Attend RH-50. |
| RH-52 | Optionnel. Non commencé. |

## Ordre suggéré
1. Spikes P0 + socle en parallèle logique ; documenter les décisions avant dépendances irréversibles.
2. API/stockage/jobs, authentification, worker mock et réconciliation.
3. Providers réels, interfaces, moteur Remotion, MCP réel.
4. Tests de recette, mise à jour, docs et release.

## Tickets
| ID | Epic | Titre | Priorité | Dépendances | Critères |
|---|---|---|---|---|---|
| SP-01 | E00 Phase 0 | Exécution Windows en session verrouillée | P0 | — | AC-02, AC-09 |
| SP-02 | E00 Phase 0 | Benchmark Wan 2.2 TI2V 5B 8 Go | P0 | — | AC-17 |
| SP-03 | E00 Phase 0 | Benchmark LTX-Video 2B 8 Go | P0 | — | AC-17 |
| SP-04 | E00 Phase 0 | Benchmark FramePack 8 Go (annulé, ADR 0002) | P0 | — | AC-17 |
| SP-05 | E00 Phase 0 | Prototype OAuth MCP ChatGPT | P0 | — | AC-16 |
| SP-06 | E00 Phase 0 | Prototype OAuth MCP Claude | P0 | — | AC-16 |
| SP-07 | E00 Phase 0 | Évaluer Kokoro en français | P1 | — | AC-18 |
| SP-08 | E00 Phase 0 | Évaluer Chatterbox / ElevenLabs | P1 | — | AC-18 |
| SP-09 | E00 Phase 0 | Benchmark Remotion 5 minutes | P1 | — | AC-20 |
| SP-10 | E00 Phase 0 | Tester NVENC / fallback CPU | P1 | — | AC-19, AC-20 |
| SP-11 | E00 Phase 0 | Choisir et valider S3 embarqué | P0 | — | AC-01, AC-10, AC-12, AC-25 |
| SP-12 | E00 Phase 0 | Revue des licences et provenance tierces | P0 | — | AC-05, AC-17, AC-18, AC-20, AC-26 |
| SP-13 | E00 Phase 0 | Prototype MSI et updater en session | P1 | — | AC-02, AC-22 |
| SP-14 | E00 Phase 0 | Tester Whisper/FFmpeg français | P1 | — | AC-19 |
| RH-01 | E01 Socle | Initialiser monorepo et contrats partagés | P0 | — | AC-01, AC-26 |
| RH-02 | E01 Socle | Docker Compose autonome + migrations | P0 | RH-01, SP-11 | AC-01 |
| RH-03 | E01 Socle | Modèle de données et outbox | P0 | RH-02 | AC-07, AC-08, AC-10 |
| RH-04 | E02 Auth | Admin unique, sessions et protection brute force | P0 | RH-02 | AC-01, AC-23 |
| RH-05 | E02 Auth | Applications, clés API, isolation | P0 | RH-03, RH-04 | AC-13, AC-15 |
| RH-06 | E02 Auth | OAuth intégré et consentement | P0 | RH-05, SP-05, SP-06 | AC-15, AC-16 |
| RH-07 | E03 Jobs | Catalogue d'opérations et validation contrat | P0 | RH-03, RH-05 | AC-06 |
| RH-08 | E03 Jobs | Soumission asynchrone/idempotence | P0 | RH-07 | AC-07 |
| RH-09 | E03 Jobs | Reservation atomique FIFO et occupation | P0 | RH-08 | AC-08 |
| RH-10 | E03 Jobs | Machine d'états, annulation, retry | P0 | RH-09 | AC-11 |
| RH-11 | E03 Jobs | Baux, fencing et recovery | P0 | RH-10 | AC-09, AC-10, AC-11 |
| RH-12 | E03 Jobs | Réconciliation BullMQ/outbox et reboot | P0 | RH-11 | AC-07, AC-10, AC-25 |
| RH-13 | E04 Assets | Import, stockage permanent et checksum | P0 | RH-03, RH-05, SP-11 | AC-12, AC-13 |
| RH-14 | E04 Assets | Uploads workers et commit outputs | P0 | RH-11, RH-13 | AC-10, AC-12 |
| RH-15 | E04 Assets | Preview, download, réutilisation et suppression | P1 | RH-13, RH-14 | AC-12, AC-13 |
| RH-16 | E05 Agent | Enrollment/token et identité worker | P0 | RH-03, RH-04 | AC-03 |
| RH-17 | E05 Agent | Core Rust, SQLite, fond Windows et tray | P0 | RH-01, SP-01 | AC-02, AC-09 |
| RH-18 | E05 Agent | REST/WSS, heartbeat et sync | P0 | RH-16, RH-17, RH-09 | AC-04, AC-09 |
| RH-19 | E05 Agent | Exécution jobs, workspace et reprise locale | P0 | RH-18, RH-14, RH-11 | AC-08, AC-10, AC-11 |
| RH-20 | E05 Agent | Ressources, planification et pause | P1 | RH-18, RH-19 | AC-21 |
| RH-21 | E06 Catalogue | Manifestes providers et modèle desired state | P0 | RH-18, RH-07, SP-12 | AC-04, AC-05 |
| RH-22 | E06 Catalogue | Installateur providers et modèles préalables | P0 | RH-21 | AC-05 |
| RH-23 | E06 Catalogue | Provider mock test-only | P0 | RH-19, RH-21 | AC-07, AC-10, AC-11 |
| RH-24 | E07 Providers | ComfyUI adaptateur et image workflows | P0 | RH-22, SP-12 | AC-05, AC-06, AC-17 |
| RH-25 | E07 Providers | Wan TI2V workflows vidéo | P0 | RH-24, SP-02 | AC-17 |
| RH-26 | E07 Providers | LTX-Video | P1 | RH-24, SP-03 | AC-17 |
| RH-27 | E07 Providers | Interpolation et transformations d'image/vidéo | P1 | RH-24 | AC-17, AC-19 |
| RH-28 | E07 Providers | Profils de voix et Kokoro | P0 | RH-22, RH-13, SP-07 | AC-18 |
| RH-29 | E07 Providers | Chatterbox synthèse/clonage autorisé | P1 | RH-28, SP-08 | AC-18 |
| RH-30 | E07 Providers | ElevenLabs optionnel côté serveur | P1 | RH-09, RH-28, SP-08 | AC-18 |
| RH-31 | E07 Providers | Whisper et sous-titres | P1 | RH-22, SP-14 | AC-19 |
| RH-32 | E07 Providers | FFmpeg opérations typées | P1 | RH-22, SP-10, SP-14 | AC-19, AC-20 |
| RH-33 | E08 Remotion | Contrat JSON et validation sémantique | P0 | RH-07 | AC-06, AC-20 |
| RH-34 | E08 Remotion | Renderer composants, audio et sous-titres | P1 | RH-33, RH-22, SP-09 | AC-20 |
| RH-35 | E08 Remotion | Profils, cache, encodeur et benchmark | P1 | RH-34, RH-32, SP-09, SP-10 | AC-20 |
| RH-36 | E09 Intégrations | Webhooks HMAC et polling | P1 | RH-12, RH-05 | AC-14 |
| RH-37 | E09 Intégrations | MCP tools jobs et assets | P0 | RH-06, RH-10, RH-15 | AC-15, AC-16 |
| RH-38 | E09 Intégrations | MCP recette réelle ChatGPT/Claude | P1 | RH-37, SP-05, SP-06 | AC-16 |
| RH-39 | E10 Web | Navigation, login, dashboard | P1 | RH-04, RH-18 | AC-23 |
| RH-40 | E10 Web | Queue et historique jobs | P1 | RH-39, RH-10, RH-12 | AC-08, AC-11, AC-23 |
| RH-41 | E10 Web | Workers, configurations et installations | P1 | RH-39, RH-20, RH-22 | AC-03, AC-04, AC-05, AC-21, AC-23 |
| RH-42 | E10 Web | Opérations, profils et Playground dynamique | P1 | RH-39, RH-07, RH-15, RH-28, RH-33 | AC-06, AC-18, AC-20, AC-23 |
| RH-43 | E10 Web | Assets, applications et OAuth/webhooks | P1 | RH-39, RH-15, RH-36, RH-06 | AC-12, AC-13, AC-14, AC-23 |
| RH-44 | E11 Maintenance | Logs natifs et audit | P1 | RH-03, RH-18 | AC-24 |
| RH-45 | E11 Maintenance | MSI et updater vérifié | P1 | RH-17, SP-13 | AC-02, AC-22 |
| RH-46 | E11 Maintenance | Déploiement centralisé version unique | P1 | RH-45, RH-18, RH-39 | AC-22, AC-23 |
| RH-47 | E11 Maintenance | Backup/restore externe documenté | P1 | RH-12, RH-13 | AC-25 |
| RH-48 | E12 Qualité | CI automatisée sans GPU et packaging | P0 | RH-01, RH-02 | AC-26 |
| RH-49 | E12 Qualité | E2E mock et tests sécurité complets | P1 | RH-23, RH-37, RH-40, RH-43, RH-44, RH-48 | AC-03, AC-06, AC-07, AC-08, AC-09, AC-10, AC-11, AC-12, AC-13, AC-14, AC-15, AC-23, AC-24 |
| RH-50 | E12 Qualité | Manuel chaîne Le Budget de bout en bout | P1 | RH-25, RH-26, RH-27, RH-29, RH-30, RH-31, RH-35, RH-38, RH-42, RH-46, RH-49 | AC-17, AC-18, AC-19, AC-20, AC-21, AC-27 |
| RH-51 | E12 Qualité | Release publique et documentation | P1 | RH-47, RH-48, RH-50, SP-12 | AC-25, AC-26, AC-27 |
| RH-52 | E12 Qualité | MiniMax H3 image vers vidéo (optionnel) | P1 | RH-24, RH-25 | AC-17 |

Chaque ticket JSON/CSV comprend des critères de réalisation spécifiques. Les tickets GPU sont manuels au MVP. Pas de release si critères non couverts, sauf arbitrage utilisateur documenté.
