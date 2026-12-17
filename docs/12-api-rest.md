# API REST

Contrat OpenAPI de référence : [openapi.json](../contracts/openapi.json). Routes proposées versionnées /api/v1 ; TLS obligatoire en production. L'API est asynchrone, tous les jobs retournent 202 à la soumission. Les JSON sont validés strictement. Les endpoints admin/worker sont isolés par audience et contrôle d'accès, pas seulement par chemin.

## Routes production
| Méthode | Route | But |
|---|---|---|
| GET | /operations | Catalogue publié |
| GET | /operations/{operationId} | Version et schéma |
| GET | /providers | Providers visibles |
| POST | /jobs | Soumettre job |
| GET | /jobs | Historique paginé propriétaire |
| GET | /jobs/{jobId} | Statut, erreurs, outputs |
| POST | /jobs/{jobId}/cancel | Demander annulation |
| POST | /jobs/{jobId}/retry | Nouveau job depuis terminal |
| GET | /queue | État, positions et blocage sans divulgation interapp |
| POST | /assets/uploads | Préparer import |
| POST | /assets/uploads/{uploadId}/complete | Finaliser import |
| GET | /assets | Bibliothèque paginée |
| GET | /assets/{assetId} | Métadonnées |
| GET | /assets/{assetId}/download | URL signée |
| DELETE | /assets/{assetId} | Suppression contrôlée |

Base /api/v1 pour tous. Pour les clients, clé API via Authorization Bearer (format distinct des access tokens) ou OAuth selon configuration. Idempotency-Key recommandé pour chaque soumission mutation. Le serveur stocke l'empreinte et retourne l'ID existant en cas de replay identique ; 409 si payload différent. Liste avec cursor et limit, filtres état/application uniquement admin, timestamps UTC.

Exemple :
```bash
curl -X POST "$RH_URL/api/v1/jobs" \
  -H "Authorization: Bearer $RH_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: demo-scene-1" \
  -d '{"operationId":"comfyui.image-to-video","version":"1.0.0","parameters":{"positivePrompt":"Slow camera movement","durationSeconds":5},"inputs":{"sourceImage":"asset_demo"}}'
```
Retour 202, id/status/queuePosition. Le client suit GET, puis utilise outputs[].assetId. Paramètres exacts propres à la version ; valeurs exemple fictives. Les returns peuvent fournir blockedReason et retryAt.

## Contrat worker
Base /api/v1/worker, token worker sauf enrollment. REST pour enroll, sync, claim, renew/reconcile, state durable, upload preparation/completion et finalisation. WSS /ws/workers pour notification de disponibilité, config, cancel, progression, heartbeat. Les messages ont type, eventId, timestamp, payload ; sur déconnexion, sync REST. Claim peut retourner 204 ; exclusivité transactionnelle et lease. Content upload via URLs signées ; aucun token global S3 sur PC. Voir worker protocol.

## API admin
Base /api/v1/admin : session admin, dashboard, CRUD applications, clés/webhooks, workers/desired state, enrollment/revoke, providers/models/operation versions, profils de voix/rendu, queue pause, logs, déploiements, paramètres. Actions sensibles contrôlées et journalisées. Les objets publiés/versionnés ne sont pas modifiables en place. Spécification OpenAPI inclut la surface principale ; les schémas détaillés admin dépendent de la décision d'implémentation et seront complétés avant les tickets UI correspondants.

## Erreurs
Format application/problem+json : status, code, title, detail sans fuite de secrets, requestId, éventuelles erreurs de champs. HTTP 400 syntaxe, 401 auth absente/invalide, 403 interdit (ou 404 pour assets/jobs d'un autre client), 409 conflit/idempotence/asset référencé, 413 trop volumineux, 422 validation contrat, 429 limite, 503 indisponibilité technique. Job en attente faute de GPU = 202, pas 503.
