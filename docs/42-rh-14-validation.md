# RH-14 — envoi des sorties et fin d'un job

État : terminé côté serveur. Les trois opérations du worker sont des services internes, sans route avant RH-16 et RH-18.

## Réalisation du 17 décembre 2026

| Service | Effet |
|---|---|
| `prepareOutput` | Déclare un fichier et rend les URL signées de ce qui manque |
| `verifyOutput` | Assemble, puis vérifie taille, SHA-256 et type sur une copie |
| `completeAttempt` | Publie toutes les sorties vérifiées et termine le job |

- Chaque appel exige le worker et le jeton d'une tentative active (fencing de [RH-11](40-rh-11-validation.md)), revérifiée après les opérations S3 longues.
- Seules les sorties déclarées par l'opération sont acceptées, avec leurs types MIME. Une sortie simple déclarée à nouveau remplace la précédente.
- Au-delà de 64 Mio, l'envoi est découpé en parties. Rappeler `prepareOutput` avec le même fichier ne redemande que les parties absentes.
- Les sorties restent invisibles de l'application jusqu'à la fin de la tentative. Assets `ready`, sorties, tentative, job `completed` et événement sont validés dans une seule transaction.
- Répéter la fin après une réponse perdue réussit sans rien dupliquer. Une annulation demandée refuse le résultat.
- Le balayage supprime les fichiers des tentatives échouées, expirées ou annulées et les fichiers remplacés.
- Les routes clientes d'import refusent les fichiers des workers.
- Migration `20261217233000_worker_uploads`. Le contrat des routes worker et le [protocole](../contracts/worker-protocol.md) sont mis à jour : le serveur connaît les parties et les uploads vérifiés, le worker ne les renvoie plus.

## Vérification

`npm run check` et `npm run test:db` réussissent, ce dernier avec un RustFS jetable : publication unique, reprise d'un multipart de 11 Mio, contenu erroné, tentative expirée remplacée par un second worker, annulation et nettoyage. Aucun agent réel ni essai Compose.

## Limites et suites

- Aucune route HTTP worker.
- Le worker n'a pas encore de lien pour télécharger les entrées de son job. Aucun ticket ne le nomme : à traiter avec RH-18 ou RH-19.
- La vérification relit le fichier entier. Le worker doit renouveler son bail pendant ce temps.
- La taille maximale d'une sortie est celle des imports (`MAX_ASSET_BYTES`).
- Les métadonnées des médias (durée, dimensions) ne sont pas extraites.
- Le quota de dix essais de transfert n'est pas compté : la reprise est illimitée tant que le bail est valide.
