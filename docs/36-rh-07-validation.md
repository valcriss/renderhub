# RH-07 — catalogue d'opérations et validation

État : terminé. L'administrateur importe et publie des versions d'opération, les clients les découvrent. La soumission de jobs relève de RH-08.

## Réalisation du 17 décembre 2026

| Route sous `/api/v1` | Effet |
|---|---|
| `GET /operations`, `GET /operations/{id}?version=` | Découverte par clé API, versions publiées seulement |
| `GET /admin/operations`, `POST /admin/operations` | Liste complète, import d'un brouillon |
| `GET` et `PUT /admin/operations/{id}/versions/{version}` | Lecture, remplacement d'un brouillon |
| `POST .../publish`, `POST .../disable` | Publication, désactivation d'une version |
| `PATCH /admin/operations/{id}` | Activer, désactiver, choisir la version par défaut |

- Le manifeste est validé contre [operation.schema.json](../contracts/operation.schema.json), puis par des règles sémantiques : identifiant préfixé par le provider, noms uniques, types MIME exacts, mapping limité aux paramètres et entrées déclarés.
- Les schémas de paramètres sont limités à une liste de mots-clés. Pas de `$ref` ni de composition, objets fermés, bornes obligatoires sur les nombres, chaînes et tableaux, défauts conformes.
- Une version publiée ou désactivée ne change plus. La version par défaut doit être publiée. La désactiver retire le défaut.
- La découverte ne montre ni le workflow, ni son mapping, ni les dépendances. Sans version par défaut, elle affiche la dernière version publiée avec `defaultVersion: null`, et une soumission doit nommer sa version.
- `resolveJobRequest` valide une demande sans coercition ni suppression de champ, applique les défauts, contrôle propriété, état et type des assets, et épingle la version. Son verrou fait attendre une désactivation concurrente.
- Le serveur enregistre désormais l'espace client `/api/v1`.
- Migration `20261217180000_audit_target_text` : la cible d'un événement d'audit devient un texte, pour noter `opération@version`.
- Dépendance directe ajoutée au serveur : `ajv` (MIT), déjà présente dans le lockfile.

## Vérification

`npm run check` et `npm run test:db` réussissent. Un Compose local jetable, image reconstruite, a importé et publié l'exemple ComfyUI, puis l'a découvert avec une clé API (401 sans clé). Cet essai prouve les routes, pas l'exécution de l'opération.

## Limites et suites

- La publication ne contrôle que la structure. Les dépendances installées et un test réel (RH-21, RH-24) devront la conditionner.
- L'état de compatibilité et ses raisons ne sont pas exposés : aucun worker n'existe encore (RH-18, RH-21).
- Le contrat ne décrit pas de limite de taille, durée ou dimensions par entrée. Seuls propriété, état et type MIME sont contrôlés.
- Les schémas avec `oneOf`, comme la composition Remotion, sont refusés. RH-33 devra traiter ce cas.
- La base n'impose pas qu'un job vise une version publiée : RH-08 doit insérer le job dans la transaction qui appelle `resolveJobRequest`.
- Le test d'un brouillon par l'administrateur relève de RH-42.
- Une expression régulière d'un manifeste est exécutée sur les saisies des clients. L'administrateur doit éviter les motifs à retour arrière coûteux.
- La validation propre à Fastify des autres routes supprime les champs inconnus et convertit les types au lieu de refuser. RH-08 ne doit pas l'utiliser pour la soumission.
- Pas de redéploiement sur la machine Linux de test.
