# RH-47 — sauvegarde et restauration

Il n'y a ni planificateur ni écran dans RenderHub (D23) : l'exploitant lance les scripts et garde les copies.

## Ce qui est à garder

| Élément | Où | Sauvegardé par |
|---|---|---|
| Base PostgreSQL : comptes, applications, jobs, file, autorisations, journaux | volume `postgres_data` | `backup.sh` (`database.dump`) |
| Fichiers | volume `rustfs_data` | `backup.sh` (`objects.tar`) |
| `POSTGRES_PASSWORD`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `SECRETS_ENCRYPTION_KEY` | `.env` ou variables de la stack | **l'exploitant, à part** |
| Version installée et fichier Compose | `manifest.txt` et le dépôt | `backup.sh` et git |

Redis n'est pas sauvegardé : le serveur reconstruit ses files à partir de la base. Les modèles, moteurs et caches des PC agents se réinstallent.

Les quatre secrets doivent être **identiques** à la restauration. Sans `SECRETS_ENCRYPTION_KEY`, les secrets de webhooks et de clients OAuth sont perdus. Ils se gardent ailleurs que la sauvegarde.

## Sauvegarder

Sur la machine Docker, avec le nom du projet Compose :

```sh
sh packaging/server/backup.sh renderhub /chemin/renderhub-2026-12-20
```

Le serveur et le stockage sont **arrêtés pendant la copie** : la base et les fichiers correspondent au même instant. Les PC agents reprennent ensuite. Le dossier contient toutes les données des applications : le chiffrer, en garder une copie hors de la machine et supprimer les anciennes selon son besoin. Le script refuse d'écrire dans un dossier existant.

## Restaurer

Sur une machine ou un projet **vide**, avec les mêmes secrets et une image serveur de la même version ou plus récente (les migrations s'appliquent au démarrage) :

```sh
docker compose -p renderhub up --no-start
```

```sh
sh packaging/server/restore.sh renderhub /chemin/renderhub-2026-12-20
```

Pour la stack de [RH-38](82-rh-38-plan-deploiement.md), ajouter `-f packaging/server/infrastructure.yaml` et les variables de la stack à la première commande.

Le script vérifie les empreintes de la sauvegarde, refuse une base ou un stockage qui contient déjà quelque chose, restaure, ferme les sessions de la console, démarre le serveur puis relit chaque fichier (`npm run verify:storage`, taille et SHA-256). `verify:storage` peut aussi être lancé à tout moment dans le conteneur du serveur.

## Après une restauration

1. **Ce qui a été révoqué après la sauvegarde redevient valide** : revoir les clés API, les accès OAuth et les workers dans la console. Le script en donne le nombre.
2. Ce qui a été créé après la sauvegarde est perdu. Un agent qui calculait un job inconnu du serveur restauré est refusé.
3. Un job en cours au moment de la sauvegarde est terminé par son agent s'il revient, sinon remis en file après le délai de grâce (30 minutes).
4. Les webhooks non confirmés sont renvoyés : le destinataire doit dédoublonner par identifiant d'événement.
5. Soumettre un job d'essai avant de rouvrir l'accès public.

## Validation

Essai du 20 décembre 2026, `npm run test:backup-restore` (aussi en CI) : une stack avec un fichier importé, un job terminé, un job en calcul et un job en file est sauvegardée, détruite avec ses volumes, puis restaurée dans un autre projet. Vérifié : empreintes des fichiers, états des jobs, rejeu d'une soumission sans doublon, FIFO, sessions fermées, fin du calcul en cours, refus d'une tentative inconnue, d'une sauvegarde abîmée et d'une stack non vide. **AC-25** est couvert pour la partie automatique.

**Non essayé** : une sauvegarde de la stack de `renderhub.asterie.eu` et une restauration sur une autre machine. L'image déployée (`722dd36`) précède `verify:storage` : la sauvegarde fonctionne avec elle, la restauration demande une image plus récente.
