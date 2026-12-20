# ADR 0003 — serveur d'autorisation OAuth

Date : 20 décembre 2026. État : accepté (confirme la préférence D33).

## Décision

1. Le serveur intègre `oidc-provider` 9.16.2 (MIT, version figée ; `koa` et `jose` MIT) au lieu du routeur du SDK MCP utilisé par le prototype, ou d'une écriture maison.
2. Jetons opaques, stockés par leur SHA-256 dans PostgreSQL ; secrets de clients chiffrés avec `SECRETS_ENCRYPTION_KEY`. Aucune signature n'est émise : la clé de signature exigée par la bibliothèque est tirée à chaque démarrage.
3. Une seule portée, `renderhub.production`, imposée à toute demande : `openid` et `offline_access` annoncés par un client ne donnent rien de plus.
4. Deux audiences séparées, `/api/v1` et `/mcp` (par défaut).
5. Chaque autorisation demande un consentement : la session propre de la bibliothèque est ignorée.

## Conséquences

- Un jeton d'accès vit 10 minutes, un jeton de renouvellement 30 jours avec rotation, une autorisation 90 jours au plus.
- ChatGPT et Claude n'ayant pas appelé `/revoke` à la déconnexion ([SP-05](../79-sp-05-06-oauth-mcp.md)), la console permet de révoquer chaque accès.
- L'enregistrement dynamique est ouvert, limité en débit ; une inscription sans consentement est oubliée après 24 heures. Le consentement montre l'adresse de retour, le nom annoncé n'étant pas vérifié.
- CIMD n'est pas activé.
