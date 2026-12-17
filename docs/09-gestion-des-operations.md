# Opérations et workflows

## Catalogue
Une opération technique est identifiée par provider + nom : `comfyui.image-to-video`, `kokoro.text-to-speech`, etc. Version distincte, statut draft/published/disabled. L'admin importe/édite un manifeste, déclare les entrées/sorties, paramètres JSON Schema, correspondances ComfyUI, exigences, timeout et versions exactes. Publication après validation du schéma, des dépendances et d'un test réel approprié. Changement = nouvelle version (P02). Version par défaut explicitement définie. Les clients découvrent uniquement les opérations publiées, sans accès code/chemins/secrets.

## Cycle
Draft -> contrôle structurel -> tests -> published -> deprecated/disabled. Désactiver bloque nouvelles soumissions ; jobs déjà admis restent épinglés ou sont explicitement annulés. Suppression de version référencée interdite. Brouillon non accessible aux clients ; test admin dans Playground sous application interne.

## Validation des paramètres
- Schémas JSON Schema 2020-12, whitelist et additionalProperties false ; defaults résolus côté serveur, bornes numériques explicites.
- Entrées nommées, types MIME, taille/durée/max dimensions, ownership et état READY.
- Mapping node/input approuvé ; pas de clés libres pour injecter code ou modifier chemin.
- Outputs typés et nommés. Le serveur refuse publication si un output requis manque.
- Les profils de ressources sont des conditions d'admission, pas des limites de sandbox.

Mots-clés acceptés et règles appliquées : voir [RH-07](36-rh-07-validation.md).

## Découverte
GET /api/v1/operations et GET /api/v1/operations/{id}?version=... exposent description, contrat, assets attendus, versions, état de compatibilité global et raisons. Le Playground génère champs de texte, numériques, enum, booléens, asset picker et éditeur JSON pour les objets complexes depuis le même contrat. Contrats et exemple d'opération dans contracts/ et examples/.
