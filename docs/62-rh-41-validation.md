# RH-41 — workers, configurations et installations

État : terminé. AC-23 reste partiel : RH-42 et RH-43 sont à faire.

## Écrans

- **Workers** : liste avec état, association, version, configuration à jour ou en attente ; création d'un worker.
- **Détail d'un worker** : révisions désirée et appliquée, disponibilité, mesures ; jeton d'association affiché une seule fois avec la commande à lancer, révocation ; choix des providers et modèles ; installation élément par élément (en attente, en cours, installé, échec et son code, compatibilité) ; opérations prêtes ; politique de ressources (pause, plages, fuseau, fin de plage, seuils).
- **Catalogue** (ajouté à la navigation) : providers et modèles, import d'un manifeste JSON en brouillon, examen de la licence, de la preuve et de la taille à télécharger, publication après acceptation explicite, mise en obsolescence.

Les actions demandent une confirmation ; un refus du serveur est affiché champ par champ. Un formulaire n'est reconstruit que lorsque la valeur qu'il modifie change sur le serveur.

## API

Les routes existaient. `GET /admin/workers` rend en plus `status` (celui du tableau de bord) et `config` (providers et modèles voulus).

## Vérification

- `npm run check` (40 tests) et `npm run test:db` (109 tests) : versions proposées, politique produite par le formulaire acceptée par le schéma du serveur, champs ajoutés à la liste des workers.
- Essai manuel dans un navigateur, pile Compose locale, données fictives et agent simulé : manifeste refusé puis importé et publié, worker créé, jeton, configuration, échec d'installation remonté, plage horaire enregistrée (révision désirée 2, appliquée 1).
- L'essai a révélé que la console n'affichait pas le détail des refus (mauvais nom de champ), corrigé.

## Limites

- Aucun essai avec l'agent Windows réel ni un téléchargement réel depuis ces écrans ; la révocation et la mise en obsolescence n'ont pas été cliquées.
- Ni suppression de modèle sur un worker ni occupation disque par modèle : l'API ne les propose pas.
- Pas de modification d'un brouillon à l'écran : l'API le permet, la console ne fait qu'importer.
- La mise à jour et le déploiement de versions de l'agent relèvent de RH-45.
- Pas de test automatique de l'interface dans un navigateur.
