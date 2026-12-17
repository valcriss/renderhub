# RH-08 — soumission asynchrone et idempotence

État : terminé. Une application soumet et suit ses jobs. Aucun job n'est encore exécuté.

## Réalisation du 17 décembre 2026

| Route sous `/api/v1` | Effet |
|---|---|
| `POST /jobs` | Admission : 202, identifiant durable et en-tête `Location` |
| `GET /jobs` | Jobs de l'application, du plus récent au plus ancien, filtre `status` |
| `GET /jobs/{jobId}` | État, position, erreur et sorties |

- Le job, ses entrées et l'événement `job.queued` sont écrits dans une seule transaction. Aucun worker n'est nécessaire.
- La demande est validée comme décrit dans [RH-07](36-rh-07-validation.md), sans coercition ni suppression de champ. Les assets sont verrouillés jusqu'à la validation de la transaction.
- `Idempotency-Key` est facultatif (1 à 255 caractères ASCII visibles), propre à chaque application et conservé avec le job. L'empreinte porte sur le JSON reçu, clés triées.
- Même clé et même demande : même job, avec son état courant, même si l'opération a été désactivée depuis. Demande différente : 409. Des envois simultanés ne créent qu'un job.
- Ajouter ou retirer un champ, y compris une valeur égale au défaut, donne une autre demande, donc un 409.
- Sont refusés en 422 les textes que PostgreSQL ne peut pas stocker et les imbrications de plus de 32 niveaux. Le corps est limité à 256 Kio.
- `externalId` est rendu dans l'état du job. Il a été ajouté au contrat `job-status`.
- `queuePosition` est la position dans la file globale : un nombre, sans détail sur les jobs des autres applications.

## Vérification

`npm run check` et `npm run test:db` réussissent. Un Compose local jetable, image reconstruite, a soumis l'exemple ComfyUI sans entrée, rejoué la même clé, obtenu le 409, puis relu le job. Après redémarrage du serveur, le job et son événement restent en base.

## Limites et suites

- L'événement reste non publié : le dispatcher d'outbox sera branché par RH-12.
- `blockedReason` vaut toujours `null` et `GET /queue` n'existe pas : RH-09.
- Annulation et nouvel essai : RH-10. La valeur `retryable` d'une erreur est fausse tant que RH-10 n'a pas classé les erreurs.
- Pas de limite de débit ni de quota de jobs en file : une clé valide peut remplir la file. Aucun ticket ne le porte explicitement.
- Pas de redéploiement sur la machine Linux de test.
