# RH-49 — tests de bout en bout et de sécurité

Essais du 20 décembre 2026, sans GPU. **La partie automatisée est faite et réussit ; les parties manuelles des critères restent à la recette (RH-50).**

## Ajouté

- `scripts/e2e-console.mjs`, lancé par `npm run test:compose-e2e` contre l'image construite : la console dans un vrai Chrome (celui du poste, sans téléchargement, avec `playwright-core` 1.66.1, Apache-2.0) et un assistant relié par OAuth puis MCP.
  - connexion refusée puis réussie, ouverture des écrans ;
  - Playground : fichier envoyé, job soumis, résultat affiché ;
  - file mise en pause puis reprise, échec classé, annulation et relance ;
  - enregistrement d'un client, refus puis consentement, soumission et téléchargement par MCP, job d'une autre application introuvable, API et administration fermées à son jeton, révocation depuis la console ;
  - un nom écrit comme du HTML reste du texte, aucune erreur de page ni violation de la politique de contenu.
- Annulation et fin de calcul au même instant : une seule issue (`tests/db/outputs.test.mjs`).
- Clé API révoquée refusée sur `/mcp`, workflow fourni par un client ignoré ou refusé, nom de fichier en forme de chemin sans effet sur le stockage (`tests/db/mcp.test.mjs`).

## Critères

| Critère | Preuves automatiques |
|---|---|
| AC-03 | `db/workers` ; enrôlement dans les deux chaînes de bout en bout |
| AC-06 | `operation-contract`, `db/operations`, `db/catalog`, `db/playground` ; Playground dans le navigateur |
| AC-07 | `db/jobs` ; rejeu dans les deux chaînes |
| AC-08 | `db/model`, `db/queue` ; pause et file dans le navigateur |
| AC-09 | `db/worker-link`, `db/leases` ; agent Windows : serveur coupé, agent tué |
| AC-10 | `db/outputs`, `db/leases` ; agent Windows : envoi interrompu puis repris sans recalcul |
| AC-11 | `db/lifecycle` ; agent Windows et console : annulation, nouvel essai, relance |
| AC-12 | `db/assets` ; import, aperçu et téléchargement dans les chaînes |
| AC-13 | `db/applications`, `db/assets`, `db/model`, `db/mcp` |
| AC-14 | `db/webhooks`, `webhooks` ; signature vérifiée dans la chaîne Compose |
| AC-15 | `db/mcp`, `db/oauth` ; assistant dans la chaîne Compose |
| AC-23 | `web-console`, `db/admin-*`, `db/dashboard` ; parcours dans le navigateur |
| AC-24 | `logging`, `db/logs`, `server` ; absence de secrets dans les journaux des chaînes |

## Résultats

| Commande | Résultat |
|---|---|
| `npm run test:db` | 142 réussis, 0 échec |
| `npm test` | 56 réussis |
| `npm run test:compose-e2e` | réussi |
| `npm run test:agent-e2e` (Windows, agent réel avec moteur de test) | 16 étapes réussies |
| Types, lint, `audit:dependencies`, `build:web`, `npm audit` | réussis |

## Limites

- Les écrans Catalogue, Workers, Versions de l'agent et Voix sont ouverts dans le navigateur ; leurs actions sont vérifiées par les tests d'API, pas cliquées.
- La chaîne avec l'agent Windows n'est pas lancée par la CI, qui ne dispose pas de Windows et de Docker Linux sur une même machine : à lancer à la main avant une version.
- La chaîne avec le navigateur a été essayée sous Windows. Sur le runner Linux de la CI, elle reste à confirmer à la première exécution.
