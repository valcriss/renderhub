# Modèle de données logique

Le schéma Prisma sera généré pendant l'implémentation. UUID opaques, timestamps UTC, dates/horaires avec zone IANA lorsque nécessaire, tailles en octets, temps en ms ou secondes explicitement nommées.

| Entité | Champs principaux | Contraintes |
|---|---|---|
| Admin | id, email, passwordHash, createdAt | Compte unique, email normalisé |
| Session | id, adminId, expiresAt, revokedAt | Session web uniquement |
| Application | id, name, enabled, webhookConfigId | Propriétaire de jobs/assets |
| ApiKey | id, applicationId, prefix, hash, revokedAt, lastUsedAt | Secret montré une fois, rotation par nouvelle clé |
| OAuthClient/Grant/Token | clientId, applicationId, subject, scopes, expiry, revokedAt | Liaison explicite, pas de droits admin |
| Worker | id, label, version, status, lastSeenAt, inventory, configRevision | Identité individuelle |
| EnrollmentToken | hash, workerId, expiresAt, consumedAt | Usage unique atomique |
| WorkerCredential | workerId, hash, revokedAt | Identifiants séparés |
| WorkerConfig | workerId, revision, desiredProviders, models, schedule, thresholds | Révision monotone ; état appliqué séparé |
| Provider | id, name, enabled | Identifiant stable |
| ProviderRevision | providerId, version, manifest, status | Version publiée immuable (P02) |
| Model | id, providerId, version, files, digest, license, requirements | Référence exacte et provenance |
| Operation | id, providerId, defaultVersion, enabled | ID qualifié |
| OperationVersion | operationId, version, schema, outputSpec, dependencies, workflow, timeout | Version épinglée à chaque job |
| VoiceProfile | id, applicationId, name, language, referenceAssetId, referenceText, consentBy, disabledAt | Une voix appartient à une application ; immuable, seulement désactivable |
| RenderProfile | id, resolution, fps, quality, concurrency, encoder | Admin ; copie snapshot dans job |
| Job | id, applicationId, operationId/version, sequence, state, parameters, progress, queuedAt, completedAt, externalId, cancelRequested, errorCode | Sequence unique ; version et params figés |
| JobInput | jobId, inputName, assetId | Propriétaire identique, références protégées |
| Attempt | id, jobId, ordinal, workerId/executorId, leaseHash, leaseUntil, startedAt, endedAt, status, error | Max une tentative active par job et worker |
| Asset | id, applicationId, originJobId, objectKey, contentType, bytes, sha256, metadata, state | Object key opaque ; état READY nécessaire |
| JobOutput | jobId, name, assetId, attemptId | Commit atomique avec job completed |
| Upload | id, appId, attemptId?, key, expectedSize, digest, expiresAt, state | Staging avant commit |
| WebhookConfig | id, applicationId, url, encryptedSecret, enabled | URL contrôlée |
| Event/Outbox | id, type, jobId, appId, payload, occurredAt | Transactionnel ; ID dédup |
| WebhookDelivery | eventId, endpointId, attempt, nextAt, status, error | Livraison au moins une fois |
| AgentRelease/Deployment | version, artifact digest/signature, targetWorker, status | Version serveur requise pour jobs |
| LogEntry/Audit | timestamp, level, source, executionId, message, metadata redacted | Rotation configurable |

```mermaid
erDiagram
 APPLICATION ||--o{ JOB : owns
 APPLICATION ||--o{ ASSET : owns
 APPLICATION ||--o{ API_KEY : authenticates
 OPERATION ||--o{ OPERATION_VERSION : versions
 OPERATION_VERSION ||--o{ JOB : pins
 JOB ||--o{ ATTEMPT : tries
 WORKER ||--o{ ATTEMPT : executes
 JOB ||--o{ JOB_INPUT : uses
 ASSET ||--o{ JOB_INPUT : input
 JOB ||--o{ JOB_OUTPUT : generates
 ASSET ||--o{ JOB_OUTPUT : output
 JOB ||--o{ EVENT : emits
 WORKER ||--o{ WORKER_CONFIG : revisions
```

## Invariants et index
- Index file sur état + sequence, index applicationId + date/id, attempt active unique par job et par worker via index partiel/mécanisme transactionnel.
- IdempotencyKey unique par application ; stocker empreinte de payload canonique et réponse logique. Même clé/demande = même job ; payload différent = 409.
- Job annulé/terminé/échoué ne revient pas en état actif ; relance explicite crée un nouveau job lié à l'ancien.
- Un asset READY ne change jamais de contenu, une nouvelle version = nouvel ID ; références actives empêchent suppression.
- Suppression asset via tombstone puis purge S3 contrôlée, avec reprise en cas d'échec. Pas de suppression automatique des assets métier.
- DB et stockage S3 sauvegardés de façon cohérente ; conserver les clés de chiffrement indispensables via procédures externes.
