# SP-05 et SP-06 — OAuth MCP

Essais du 20 décembre 2026. **Validations locale, HTTPS par SDK et connecteurs ChatGPT et Claude réussies, sauf la révocation à la déconnexion, non observée.** Tickets clos le 20 décembre sur décision de l'utilisateur, la révocation étant reprise par [RH-06](80-rh-06-validation.md). Le [prototype](../prototypes/sp05-06/) est indépendant des services RenderHub. Il ne valide ni le compte des utilisateurs ni AC-16.

## Résultats

| Client ou environnement | Observé |
|---|---|
| SDK TypeScript MCP 1.32.3, Node 26.13.0, Windows 11 | Challenge 401, découverte de la ressource et de l'émetteur, enregistrement dynamique, consentement et refus, état et émetteur retournés, S256, code à usage unique, expiration simulée, rotation puis révocation |
| Client MCP du SDK | Deux outils exposés. Deux appels de submit_job avec la même clé donnent le même job. get_job réussit dans A et renvoie not_found dans B. Mauvaise ressource, portée admin, autre callback et mauvais vérificateur refusés |
| Claude Code 2.1.328 | DCR sur boucle locale, échange du code, renouvellement, tools/list et deux appels à /revoke réussis. Une requête MCP initiale a donné 400 avant la négociation réussie. GET sans flux SSE renvoie 405. Aucun appel de job par Claude Code |
| Codex CLI 0.179.0-alpha.5.1 | DCR, consentement de test, échange du code puis sortie de la commande logout. Aucune révocation HTTP observée. Le chemin de retour inclut un segment variable |
| Image Linux amd64 sur monserveur | Test du SDK réussi pendant la construction. Image locale renderhub-oauth:24e9b1aa9e348605, ID sha256:9e0ddc3a4811777a010c43e28cf23a625c9d548a3f682e0fa6c9501c8266a71e |

Les CLI utilisent un pseudo-terminal et un navigateur simulé pour le consentement au serveur local. Les redirections natives ne sont admises que dans ce banc d'essai. Les tests du SDK simulent les URL de retour web sans joindre les comptes.

## Reproduire sur Windows

Depuis la racine du dépôt, avec les deux CLI installées pour les essais facultatifs.

```powershell
npm ci --prefix prototypes/sp05-06 --ignore-scripts
npm test --prefix prototypes/sp05-06
npm audit --prefix prototypes/sp05-06
node prototypes/sp05-06/cli.mjs
$env:SPIKE_CODEX=(Get-Command codex).Source
node prototypes/sp05-06/cli.mjs --codex
```

Dépendances npm et intégrité dans le verrou dédié. SDK, Express 5.3.0, Zod 4.6.7 et node-pty 1.1.0 sous MIT. Licences déclarées des dépendances transitives MIT, ISC, BSD-2-Clause et BSD-3-Clause. Aucun avis npm audit lors de l'essai. node-pty sert uniquement aux CLI sur Windows. Image de base Node épinglée sur la même empreinte que le serveur.

## Déploiement d'essai du 20 décembre 2026

Révision 1 de la stack temporaire renderhub-oauth créée et déployée dans Infrastructure avec [le modèle Compose](../prototypes/sp05-06/infrastructure.yaml), l'image locale et une empreinte SHA-256 sensible d'un secret aléatoire de 32 octets réservé à l'essai. Traefik a été raccordé à chaud au réseau Docker interne renderhub_edge, externe à Compose. Si Traefik est recréé, vérifier ce raccordement. La configuration dynamique autorise uniquement /mcp, /.well-known/oauth-protected-resource/mcp, /.well-known/oauth-authorization-server, /register, /authorize, /consent, /token et /revoke sur le domaine dédié. Ne pas journaliser les paramètres, corps ou jetons.

Le SDK a réussi la recette distante en 126 s sur https://renderhub.asterie.eu/mcp avec deux clients simulés. Création et lecture du job, isolation entre A et B, expiration réelle, renouvellement, rejet de la réutilisation et révocation ont été contrôlés. La découverte HTTPS fonctionne et /mcp répond 401 avec le challenge attendu. /admin donne 404. Pour rejouer la recette depuis le compte Windows ayant créé le secret, exécuter dans un processus PowerShell dédié. Le test lit le mot de passe déchiffré sur son entrée standard et attend 121 s pour mesurer l'expiration.

```powershell
$env:RENDERHUB_SPIKE_LIVE='1'
Get-Content "$env:LOCALAPPDATA/RenderHub/sp05/consent.dpapi" | ConvertTo-SecureString | ConvertFrom-SecureString -AsPlainText | node prototypes/sp05-06/test.mjs
```

## Procédure des essais dans les comptes web

1. Contrôler dans chaque compte la disponibilité des connecteurs et l'URL de retour exacte avant de consentir.
2. Connecter ChatGPT à l'application fictive A, Claude à B. Refuser puis accepter. Vérifier la liste des outils et appeler submit_job avec operation mock et une clé unique, puis get_job avec le jobId reçu. Essayer de lire le même identifiant dans l'autre application.
3. Après 120 secondes, rappeler get_job et vérifier le renouvellement dans les traces. Déconnecter chaque client et vérifier les appels de révocation. Consigner les résultats par compte sans secret. Retirer la route et arrêter la stack après recette.

Les jobs, autorisations et jetons sont éphémères. Le prototype accepte uniquement la portée renderhub.production et une audience MCP unique. Il utilise un mot de passe de test et le routeur OAuth du SDK. La bibliothèque définitive pour RH-06 reste à choisir. CIMD, clés API, session administrateur réelle et persistance PostgreSQL ne sont pas évalués ici.

Références consultées le 20 décembre 2026 — [MCP Authorization](https://modelcontextprotocol.io/specification/latest/basic/authorization), [OpenAI Authentication](https://developers.openai.com/apps-sdk/build/auth/), [Claude Custom Connectors](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).

## Incident de consentement dans le navigateur

Le 20 décembre, le connecteur a atteint /register (201) et /authorize (200), puis l'utilisateur a signalé Forbidden. Le rejet avant journalisation de /consent est compatible avec le contrôle Origin. Reproduction locale dans Chromium 158 avec un formulaire POST de même origine. La politique no-referrer produit Origin null, strict-origin transmet l'origine attendue sans chemin ni paramètres. Le SDK fournissait explicitement Origin et ne reproduisait donc pas le problème.

La correction limite strict-origin à /authorize et conserve le rejet des origines nulles ou étrangères. Tests réussis sous Windows et à la construction Linux de renderhub-oauth:f7b4b6f569e4befc. Une nouvelle inscription du client est nécessaire après remplacement du conteneur car le prototype garde ses clients en mémoire.

La révision 2 de la stack, avec cette image, a été déployée dans Infrastructure le 20 décembre. Vérifié ensuite : conteneur sain, raccordement de Traefik à renderhub_edge conservé, `/authorize` répond 200 avec `Referrer-Policy: strict-origin` en HTTPS et `/mcp` répond 401. Le consentement depuis les comptes web restait alors à exécuter.

ChatGPT web, 20 décembre : après redéploiement, l'application existante présentait son ancien identifiant (`invalid_client`) et a dû être recréée. Les traces montrent ensuite `/register` 201, consentement 303, échange du code, renouvellement et `tools/list` 200, avec une réponse 400 sur `/mcp` avant la négociation réussie.

Connecteur claude.ai (application B), 20 décembre : `/register` 201, consentement, jeton et `tools/list` réussis. `submit_job` puis `get_job` ont réussi, appelés par l'intermédiaire de ce connecteur depuis une session Claude Code de bureau. ChatGPT (application A) a ensuite réussi `submit_job`. La lecture de son jobId depuis B a renvoyé `not_found` (trace `get_job` 404). Des renouvellements de jeton figurent dans les traces des deux sessions. ChatGPT a ensuite réussi `get_job` sur son propre job.

Déconnexion : après la déconnexion de RenderHub dans ChatGPT et dans Claude, signalée par l'utilisateur, aucun appel à `/revoke` n'apparaît dans les traces relevées environ trois minutes après. Le serveur ne doit donc pas compter sur les clients pour révoquer : il faut une expiration bornée et une révocation côté RenderHub (à reprendre dans RH-06). Le refus explicite au consentement n'a pas été essayé depuis les comptes web.

À corriger avant tout usage durable : derrière Traefik, `express-rate-limit` signale `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR` car `trust proxy` est désactivé ; les clients partagent alors la même limite de requêtes.

Stack renderhub-oauth arrêtée depuis Infrastructure après la recette, à la demande de l'utilisateur. Vérifié : conteneur arrêté (code 137) et `https://renderhub.asterie.eu/mcp` répond 502. La route Traefik du domaine reste en place.
