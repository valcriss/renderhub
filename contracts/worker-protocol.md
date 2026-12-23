# Protocole worker V1 (baseline proposée)

## Séquence
1. POST /worker/enroll avec jeton temporaire, inventaire et version ; réponse credential distinct.
2. POST /worker/sync avec version, appliedRevision, inventory et localAttempt. Retour desiredConfig, activeAttempt, requiredVersion.
3. Connexion WSS /ws/workers, Authorization worker credential ; rejet révoqué. Heartbeat et notifications worker-event.schema.json. Fermetures : 4000 remplacée, 4400 message illisible, 4401 révoquée, 4429 trop de messages (120 par 15 s) ; 64 Kio par message. Voir [RH-18](../docs/46-rh-18-validation.md).
4. Si ready et notification job.available (ou resync périodique), POST /worker/claim. 204 si aucune tâche. Retour jobId, attemptId, leaseToken, leaseUntil, job résolu.
5. POST /worker/attempts/{id}/inputs avec preuve de bail : liens signés de 15 min, avec taille et SHA-256 à vérifier. La rappeler renouvelle les liens. Préparer le workspace durable. Une tentative que la synchronisation ne déclare pas dans `localAttempt` et dont le bail est échu est close aussitôt. Voir [RH-19](../docs/47-rh-19-validation.md).
La configuration souhaitée (`desiredConfig`) liste des providers et des modèles par identifiant et version. GET /worker/deployment rend leurs manifestes complets. L'agent rapporte son état réel dans `inventory.providers` et `inventory.models` (`installing`, `installed`, `failed` avec un code d'erreur). Pendant un téléchargement, l'élément `installing` porte aussi `doneBytes` et `totalBytes`, et l'agent synchronise toutes les cinq secondes ; la vérification et la décompression n'ont pas de mesure. `desiredConfig.resources` (pause, fenêtres, seuils) est appliqué dès réception, sans installation ; l'agent annonce `inventory.availability` (`available`, `reason`). L'agent n'envoie `appliedRevision` que lorsque tout est installé. Voir [RH-21](../docs/48-rh-21-validation.md) et [RH-22](../docs/49-rh-22-validation.md).
6. POST /worker/attempts/{id}/renew avec preuve bail + phase ; WSS job.progress indicatif, renouvellement REST durable.
7. Si config.changed, resync (ne pas réinstaller pendant job). Si job.cancel, synchroniser puis arrêt. Si déconnexion, poursuivre uniquement tentative autorisée pendant grâce et conserver outputs localement ; ne pas claim.
8. Upload outputs par attempt. L'init rend les URLs signées des parties manquantes. La rappeler avec le même fichier reprend l'envoi et renouvelle les URLs. Le complete d'un upload assemble et vérifie (le serveur relit la liste des parties). POST attempt/complete publie tous les uploads vérifiés de la tentative en une transaction. Voir [RH-14](../docs/42-rh-14-validation.md).
9. Si réponse perdue, resync/GET état synchronisé ; ne supprimer local qu'après confirmation durable. Ancienne tentative refusée (409).
10. En cas d'erreur, POST attempt/fail avec code et retryable indicatif (serveur décide selon politique).

## Payloads WSS
| type | sens | payload minimum |
|---|---|---|
| job.available | S->W | notificationId |
| config.changed | S->W | desiredRevision |
| job.cancel | S->W | jobId, attemptId |
| deployment.available | S->W | deploymentId, version |
| worker.sync_required | S->W | reason |
| worker.heartbeat | W->S | version, appliedRevision, workerState |
| worker.inventory | W->S | installedModels/providers, hardware, readiness |
| worker.metrics | W->S | sampledAt, cpuPercent, gpuPercent, ramUsedBytes, ramTotalBytes, vramUsedBytes, vramTotalBytes, diskFreeBytes, gpuTemperatureC (chaque valeur nullable). Envoyé avec chaque battement ; voir [RH-20](../docs/58-rh-20-validation.md) |
| job.progress | W->S | jobId, attemptId, phase, progress (nullable) |

Timestamp/EventId dans enveloppe. Messages peuvent être dupliqués, perdus et désordonnés. WSS n'est pas le canal de confirmation de fin ; REST + DB sont autoritaires. Appliquer rate limiting et limites de payload. Ne jamais transmettre leaseToken dans logs.
