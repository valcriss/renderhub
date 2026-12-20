# RH-06 — OAuth intégré et consentement

Essais du 20 décembre 2026. **Serveur d'autorisation, consentement et révocation faits ; essais avec ChatGPT et Claude à exécuter.** Choix de la bibliothèque : [ADR 0003](adr/0003-serveur-autorisation-oauth.md).

## Fait

- Découverte (`/.well-known/oauth-authorization-server`, `openid-configuration`, ressources protégées `/mcp` et `/api/v1`), enregistrement dynamique, code avec PKCE S256, renouvellement avec rotation, `/oauth/revoke`.
- Consentement dans la console après connexion de l'administrateur, avec choix de l'application ou refus.
- Accès OAuth listés et révocables par application. Désactiver l'application coupe aussi l'accès.
- L'API REST accepte les jetons dont l'audience est `/api/v1` ; le 401 indique où s'authentifier.
- Migration `20261220140000_oauth` : tables `oauth_grants` et `oauth_payloads`. Purge périodique de ce qui a expiré.

## Résultats

| Essai | Résultat |
|---|---|
| `npm run test:db` (PostgreSQL, Redis et S3 jetables) | 136 réussis, dont 9 pour OAuth |
| `npm test`, `typecheck`, `lint`, `audit:dependencies`, `build:web` | Réussis |
| Stack Compose locale jetable, navigateur intégré | Connexion, consentement, retour du code avec `state` et `iss`, accès listé avec son bouton de révocation. Image du serveur construite et migration appliquée |

Les tests OAuth couvrent : PKCE absent ou faux, adresse de retour différente, audience inconnue, portées en trop, consentement sans CSRF ou depuis un autre navigateur, isolation entre applications, absence de droit admin, code rejoué, jeton de renouvellement rejoué, révocation par le client et par l'administrateur, application désactivée, jeton expiré, secrets absents de la base.

## Critères d'acceptation

- **AC-15** : partiel. Les jetons OAuth n'ont aucun droit admin et suivent l'isolation par application ; les outils MCP sont l'objet de RH-37.
- **AC-16** : **à exécuter**. `/mcp` n'existe pas encore (RH-37) : un connecteur ChatGPT ou Claude ne peut pas aller jusqu'au bout. La recette réelle revient à RH-38.

## Limites

- RH-37 devra répondre 401 sur `/mcp` avec le défi fourni par `challenge('/mcp')` et valider les jetons avec `authenticate`.
- Seule l'inscription est limitée en débit. Derrière un proxy, renseigner `TRUST_PROXY` pour que la limite porte sur l'adresse du client.
- Le retour sur une adresse `http` n'est admis que sur la boucle locale.

Mise à jour du 20 décembre 2026 : `/mcp` est ajouté par [RH-37](81-rh-37-validation.md).

Mise à jour du 20 décembre 2026 : la recette réelle (AC-16) a été exécutée, voir [RH-38](82-rh-38-plan-deploiement.md#résultats-de-la-recette).
