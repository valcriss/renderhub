# RH-42 — opérations et Playground

État : **partiel**. Les écrans Opérations et Playground sont faits, et l’écran Voix a été ajouté par [RH-28](71-rh-28-validation.md). Il manque l’essai d’une version en brouillon depuis le Playground ([docs/09](09-gestion-des-operations.md)). Le ticket reste ouvert. AC-06 est couvert pour ces écrans ; AC-18, AC-20 et AC-23 restent partiels.

## Écrans

- **Opérations** : versions et état de chacune ; import d'un manifeste en brouillon, modification d'un brouillon, nouvelle version à partir d'une version publiée ; publication, version par défaut, désactivation d'une version ou de l'opération. Le workflow, son mapping et le schéma se saisissent dans le manifeste JSON : pas d'éditeur dédié.
- **Playground** : formulaire construit depuis le schéma de la version choisie (texte, nombre borné, liste, oui/non, constante, JSON pour les objets et tableaux, valeurs par défaut, champs obligatoires en tête), choix des fichiers filtré par type, ajout d'un fichier, soumission dans la file commune, état du job, annulation, aperçu image/audio/vidéo ou téléchargement, identifiant réutilisable.

La régénération se fait en soumettant à nouveau le formulaire : chaque soumission acceptée crée un nouveau job. Un double clic sur une même demande n'en crée qu'un (clé d'idempotence).

## API et données

- Application interne « Playground » (décision P08), créée au premier usage. Migration `20261219140000_internal_application` : colonne `applications.internal`, une seule application interne possible. Elle ne peut pas recevoir de clé API (409 `internal_application`). La désactiver ferme le Playground.
- `GET /api/v1/admin/playground/operations` : versions publiées des opérations actives, sans le workflow.
- `GET` et `POST /api/v1/admin/playground/assets` : fichiers prêts de l'application interne, ajout d'un fichier.
- `POST /api/v1/admin/playground/jobs` : même validation, même catalogue et même file que `POST /api/v1/jobs`.
- Envoi et soumission exigent la session et le jeton CSRF, et sont journalisés.

## Choix à noter

- Le fichier ajouté dans la console passe par le serveur (64 Mio au plus, gardé en mémoire le temps de l'envoi) : le navigateur n'écrit pas directement dans le stockage. Il subit les mêmes contrôles que celui d'un client. Un fichier plus gros passe par l'API cliente.
- La politique CSP autorise désormais l'adresse publique du stockage pour les **images et médias seulement**, afin d'afficher les aperçus. Scripts, styles et appels restent limités au serveur.

## Vérification

- `npm run check` (41 tests) et `npm run test:db` (112 tests) : formulaire depuis le schéma, CSP, workflow jamais renvoyé, contrôle du type de fichier, application interne unique sans clé, refus sans CSRF, paramètres hors bornes, champ inconnu et fichier d'un autre refusés, idempotence.
- Essai manuel dans un navigateur, pile Compose locale, données fictives et worker simulé : opération importée et publiée, fichier envoyé, job soumis, mis en file puis terminé, image affichée depuis le stockage, largeur mobile, nouvelle version créée depuis une version publiée.

## Limites

- Aucun essai avec l'agent Windows ou un provider réel.
- Aperçus audio et vidéo non essayés à l'écran (seule une image l'a été).
- Pas de reprise d'une sortie comme entrée depuis le Playground : elle reste rattachée à son job ; son identifiant est affiché.
- Pas de suppression des fichiers du Playground depuis la console (écran Assets, RH-43).
- Pas de test automatique de l'interface dans un navigateur.
