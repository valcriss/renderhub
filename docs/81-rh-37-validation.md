# RH-37 — outils MCP pour les jobs et les assets

Essais du 20 décembre 2026. **`/mcp` et ses outils sont faits ; la recette avec ChatGPT et Claude reste à exécuter (RH-38).**

## Fait

- `POST /mcp`, Streamable HTTP sans session, avec le SDK `@modelcontextprotocol/sdk` 1.32.3 et `zod` 4.6.7 (MIT, versions figées). `GET` et `DELETE` répondent 405.
- Accès par jeton OAuth d'audience `/mcp` ou par clé API. Sans jeton valide, 401 avec l'adresse de découverte. Une requête portant l'`Origin` d'un autre site reçoit 403.
- Outils : `list_providers`, `list_operations`, `get_operation`, `list_workers`, `submit_job`, `get_job`, `list_jobs`, `cancel_job`, `retry_job`, `get_queue_status`, `list_assets`, `get_asset`, `import_asset`, `complete_asset_import`, `delete_asset`. Aucun outil d'administration.
- Les outils passent par les routes de l'API REST, sur une instance qui n'écoute pas : mêmes validations, mêmes règles de propriété, mêmes erreurs.
- `list_operations` et `GET /api/v1/operations` acceptent un filtre `providerId`.

## Choix

- `submit_job` exige `idempotencyKey` : un assistant qui répète son appel ne crée pas deux jobs.
- `import_asset` rend une adresse d'envoi HTTPS à usage limité ; aucun fichier encodé ni aucune adresse distante n'est accepté. Un client incapable d'envoyer des octets ne peut donc pas importer de fichier.
- `get_asset` joint un lien de téléchargement temporaire quand le fichier est prêt.
- `list_workers` ne donne que des nombres et les opérations prises en charge, sans nom ni identifiant de machine.

## Résultats

Voir la suite `tests/db/mcp.test.mjs`, exécutée avec le client du SDK sur PostgreSQL, Redis et S3 jetables : accès refusés et audiences séparées, liste et annotations des outils, import puis téléchargement d'un fichier, vie d'un job, idempotence, isolation entre deux applications.

## Critères d'acceptation

- **AC-15** : couvert par les tests automatiques (production seulement, clés API et OAuth sans droit admin). La partie manuelle reste à faire.
- **AC-16** : **à exécuter** avec les comptes ChatGPT et Claude sur un serveur déployé (RH-38).

Mise à jour du 20 décembre 2026 : la recette réelle (AC-16) a été exécutée, voir [RH-38](82-rh-38-plan-deploiement.md#résultats-de-la-recette).
