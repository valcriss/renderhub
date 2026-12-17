# RH-05 — applications, clés API et isolation

État : terminé. L'administrateur gère les applications et leurs clés. Aucune route cliente n'existe encore.

## Réalisation du 17 décembre 2026

| Route sous `/api/v1/admin` | Effet |
|---|---|
| `GET /applications`, `POST /applications` | Liste et création |
| `PATCH /applications/{id}` | Renommer, activer ou désactiver |
| `GET /applications/{id}/keys`, `POST /applications/{id}/keys` | Liste et création de clé |
| `DELETE /applications/{id}/keys/{keyId}` | Révocation |

- Clé au format `rhk_<préfixe>_<secret>`, secret de 256 bits, renvoyée une seule fois. Seul le SHA-256 du secret est stocké.
- Une application ne se supprime pas, elle se désactive : ses jobs et assets sont conservés.
- Création, modification et révocation sont auditées avec l'identifiant de la cible.
- `clientApi` impose une clé valide à toutes les routes qu'il reçoit. Clé inconnue, fausse, révoquée ou d'application désactivée : même réponse 401.
- `findOwnedJob` et `findOwnedAsset` filtrent par application. Ressource d'autrui, absente ou identifiant mal formé : même réponse 404.

## Vérification

`npm run check` et `npm run test:db` réussissent. L'isolation est testée avec deux applications sur des routes de test qui appellent la garde et les lectures filtrées.

## Limites et suites

- `clientApi` n'est pas encore enregistré par le serveur. RH-07, RH-08 et RH-15 y placeront leurs routes, qui devront lire par les fonctions filtrées et être testées à leur tour contre l'accès croisé.
- AC-13 et AC-15 ne sont pas acquis : les routes métier, OAuth et MCP manquent.
- Les listes d'administration ne sont pas paginées.
- Pas de limite de débit sur les clés refusées. La longueur du secret rend sa devinette irréaliste, mais chaque essai bien formé coûte une requête en base.
- Les webhooks d'une application relèvent de RH-36, et l'application interne du Playground de RH-42.
- Image Docker non reconstruite ni redéployée pour ce ticket.
