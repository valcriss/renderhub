# RH-21 — catalogue et état souhaité

État : terminé côté serveur. **Rien n'est encore installé sur le PC** : c'est RH-22. Aucun manifeste réel n'est livré.

## Réalisation du 17 décembre 2026

- L'administrateur importe des manifestes de providers et de modèles en brouillon, puis les publie. Une version publiée ne change plus et ne se supprime pas (base de données) ; elle peut être dépréciée.
- Les téléchargements doivent être en `https`, sans identifiants ni paramètres, depuis un hôte approuvé (`CATALOG_SOURCE_HOSTS`, sinon GitHub, Hugging Face, PyTorch, PyPI, Node.js et npm, puis `remotion.media` depuis RH-34). Les chemins qui sortent du dossier ou que Windows interprète sont refusés.
- La publication exige `licenseAccepted: true`, journalisée avec l'administrateur ([ADR 0002](adr/0002-moteurs-et-licences.md)). Un modèle exige un provider approuvé et des dépendances approuvées.
- La configuration d'un worker liste les versions voulues, une par provider et par modèle, complètes de leurs dépendances. Chaque changement crée une révision. Une version dépréciée reste là où elle est, sans pouvoir être choisie ailleurs.
- L'agent lit les manifestes par `GET /worker/deployment` et rapporte ce qu'il a. La vue d'un worker montre l'écart, les erreurs sous forme de codes, ce qui est installé sans être voulu, les opérations couvertes et la compatibilité mémoire.

La configuration libre de RH-18 (`PUT /admin/workers/{id}/config`) est remplacée par ce format.

## Vérification

`npm run check` et `npm run test:db` réussissent (dont les tests du catalogue, sans dérive de schéma). `npm run test:agent-e2e` réussit avec la migration.

## Limites

- L'agent ignore encore la configuration : tout reste `pending` jusqu'à RH-22.
- L'agent ne rapporte pas la VRAM (RH-20) : la compatibilité correspondante reste `unknown`. La compatibilité est indicative et ne bloque rien.
- Les hôtes approuvés portent sur l'URL déclarée ; les redirections sont à contrôler par l'installateur (RH-22).
- Pas de secret de téléchargement : les sources protégées ne sont pas prises en charge.
- Aucune console web : tout passe par l'API d'administration.
- Une opération peut encore être publiée sans que ses modèles soient au catalogue.
