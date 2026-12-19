# RH-15 — aperçu, téléchargement et suppression des assets

État : terminé côté serveur. Une application obtient un lien temporaire pour afficher ou télécharger un de ses assets, et peut supprimer ceux qu'aucun job n'utilise. Les routes sont dans le contrat OpenAPI depuis l'origine ; leur comportement est maintenant implémenté. L'interface web (RH-43) et les tools MCP (RH-37) restent à faire.

## Réalisation

| Route sous `/api/v1` | Effet |
|---|---|
| `GET /assets/{assetId}/download` | Renvoie `{ url, expiresAt }` : lien signé de lecture, valable 5 min, `cache-control: no-store` |
| `GET /assets/{assetId}/download?disposition=inline` | Même lien, avec `Content-Disposition: inline`. Réservé aux images, audios et vidéos ; sinon 422 `not_previewable` |
| `DELETE /assets/{assetId}` | 204 : l'asset devient une tombstone. 409 `asset_in_use` si un job le nomme. 404 s'il n'est pas prêt, déjà supprimé, inconnu ou d'une autre application |

- Le lien porte sur l'objet vérifié à l'import, jamais sur le dossier `staging/`. Il impose `Content-Type` et, par défaut, `attachment` avec le nom d'origine (encodé RFC 5987, caractères de contrôle, guillemets et points-virgules neutralisés). Seul l'aperçu autorise `inline`, et seulement pour des médias : un fichier texte ou JSON ne s'ouvre jamais dans la page.
- Le lien est un secret : il n'est ni stocké ni journalisé par le serveur. La réutilisation par identifiant (AC-12) existait déjà : un asset prêt sert d'entrée de job, y compris une sortie d'un autre job.
- Références protégées : un asset nommé comme entrée d'un job, **même terminé**, ne peut pas être supprimé. L'historique des jobs et leur relance restent donc reproductibles. La suppression prend le verrou `FOR UPDATE` sur la ligne, que la soumission d'un job prend déjà en `FOR SHARE` : les deux ne peuvent pas réussir ensemble.
- Tombstone : la suppression passe l'asset à `deleting`, il disparaît de toutes les routes client (404), puis le balayage périodique supprime l'objet et passe la ligne à `deleted`. La ligne reste, son identifiant n'est jamais réattribué. Un échec de purge est repris au balayage suivant. Les sorties de worker restent purgées par `cleanOutputs`.
- Une sortie supprimée n'apparaît plus dans les `outputs` du job.
- Isolation (AC-13) : toutes les routes passent par `findOwnedAsset`. Un identifiant d'une autre application, inconnu ou mal formé donne le même 404 ; un identifiant mal formé n'atteint pas la requête SQL brute.

## Vérification

`npm run check` (28 tests, typecheck, lint, audit) et `npm run test:db` (88 tests, dont 4 nouveaux, avec un RustFS jetable) réussissent :

- le lien est téléchargé pour de vrai : octets identiques, `content-type`, disposition `attachment` avec nom accentué et guillemets, `inline` pour l'aperçu, 422 pour un texte, 400 pour une disposition inconnue, signature présente, expiration ≤ 5 min, 404 pour une autre application, un identifiant inconnu ou mal formé et un import non terminé, 503 si le stockage n'est pas public ;
- suppression : 404 pour une autre application, 204 pour le propriétaire, plus d'accès ni de liste, objet encore présent jusqu'au balayage puis supprimé, ligne `deleted` conservée, deuxième purge sans effet, finalisation d'un asset supprimé refusée ;
- un asset utilisé par un job donne 409, y compris après annulation du job, et reste téléchargeable ;
- 8 courses simultanées suppression / soumission : jamais un job sur un asset supprimé, ni un asset supprimé avec une entrée.

## Limites et suites

- La suppression d'un asset utilisé n'est pas possible tant que le job existe. Il n'y a pas de suppression de job au MVP : un asset utilisé est donc définitif. Une purge de l'historique est à décider.
- Pas de miniatures (optionnelles dans la spécification) ni de contrôle des dimensions ou de la durée.
- Le lien signé peut être relayé par son porteur jusqu'à son expiration : il n'est pas lié à l'application appelante. La durée est fixée à 5 min, sans réglage.
- Le contrôle de capacité disque et les quotas ne sont pas faits. Un échec persistant de purge n'est pas encore remonté à l'administrateur.
- Le téléchargement depuis un navigateur à travers un reverse proxy TLS réel n'est pas essayé ; il suppose, comme l'import, que le point d'accès S3 public est exposé.
