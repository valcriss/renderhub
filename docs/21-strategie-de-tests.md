# Stratégie de tests

## MVP
CI automatisée sans GPU. Tests unitaires + intégration + E2E simulés obligatoires. Générations réelles manuelles sur PC, aucun runner GPU personnel. Provider mock réservé au test : deterministic image/audio/video minimal, délais, progression, panne, OOM, coupure, upload interruption, version mismatch.

## Matrice
| Niveau | Cibles |
|---|---|
| Unit TS | Validation JSON Schema, machine état, idempotency, FIFO, calendrier/zone, OAuth access mapper, HMAC, propriété |
| Unit Rust | SQLite, reconnect/backoff, états agent, ressources simulées, secure paths, checksums, updater |
| Intégration | PostgreSQL/Redis/S3 réels sous Compose test, migrations, CRUD, outbox, lease/fencing, upload multipart, OAuth metadata |
| E2E sans GPU | UI login, enroll mock, install fake catalogue, soumettre/rest/MCP, claim, progress, upload, download, preview, erreur/retry, pause, revoke |
| Sécurité | Isolation A/B, IDOR, DCR/redirect/audience/scopes, replay webhook, tokens expirés, SSRF, injection prompt/workflow, path traversal |
| Compatibilité | Build Windows MSI/Rust/Tauri, server Linux Docker, version mismatch, migration/rollback |
| Manuel Phase 0 | CUDA session, modèles vidéo, TTS français, Remotion, NVENC, OAuth réel |
| Manuel release | Installation propre, update/rollback, PC offline/reboot/session lock, workflow chaîne Le Budget fictive |

## Scénarios concurrence critiques
- Deux workers réservent simultanément le même job : un seul succès.
- Un worker réclame deux jobs : deuxième refusé.
- Job tête incompatible : plus récent ne contourne pas (P01), UI explique.
- Redis effacé après insertion DB : job réapparaît sans doublon.
- Worker A déconnecté puis bail expiré, B termine : commit tardif A refusé.
- Upload incomplet puis retry : aucun recalcul si outputs présents.
- Annulation simultanée avec completion : transition atomique ; seul terminal autorisé selon événement arbitré en DB.
- Même clé d'idempotence/payload : même ID ; payload différent 409.
- Application A utilise asset B : refus sans divulgation.
- Révocation OAuth/worker/API : aucune nouvelle action autorisée.

## Artefacts et recette
Fixtures fictives, résultats structurés, logs redigés, coverage proposé à définir par module critique plutôt qu'un chiffre artificiel. Chaque PR indique tests exécutés et résultats. Avant release, critères docs/23 et preuves prototypes docs/26 ; aucune affirmation de benchmark non effectué.
