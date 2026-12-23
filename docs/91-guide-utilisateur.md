# Guide utilisateur

Ce guide va de l'installation du serveur au premier job. Il décrit la version `1.0.0`, **pas encore publiée** :
tant qu'aucune release n'existe, le serveur et l'agent se construisent depuis les sources.

## Ce qu'il faut

| Côté | Besoin |
|---|---|
| Serveur | Linux avec Docker et Compose, un reverse proxy HTTPS, deux noms de domaine (application et stockage), de la place pour les fichiers produits (conservés sans limite) |
| PC de calcul | Windows x64, carte NVIDIA pour les moteurs d'image, de vidéo et de voix, des dizaines de Gio libres pour les modèles |

Les moteurs réels ont été essayés sur un seul PC (8 Gio de VRAM, 32 Gio de RAM). Les volumes et durées mesurés
sont dans les fiches d'essai ; ils ne garantissent rien sur une autre machine.

## 1. Installer le serveur

Copier `.env.example` en `.env` et renseigner au minimum :

| Variable | Valeur |
|---|---|
| `POSTGRES_PASSWORD`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | des secrets uniques, générés |
| `PUBLIC_BASE_URL` | l'adresse HTTPS de l'application, sans chemin |
| `S3_ENDPOINT_PUBLIC` | l'adresse HTTPS du stockage, vue par les clients et les PC |
| `SECRETS_ENCRYPTION_KEY` | 32 octets aléatoires en base64 (nécessaire à OAuth et aux webhooks) |
| `TRUST_PROXY` | adresse ou plage du reverse proxy |

Puis démarrer. Depuis les sources :

```sh
docker compose up -d --build
```

Avec une image publiée, quand une release existera :

```sh
RENDERHUB_VERSION=1.0.0 docker compose -f compose.yaml -f packaging/server/release.yaml up -d
```

Le reverse proxy envoie le domaine de l'application vers le service `server`, port 3000, **tous chemins
compris** (`/ws/workers` est une connexion WebSocket), et le domaine du stockage vers `rustfs`, port 9000.
PostgreSQL et Redis ne sont jamais exposés.

Créer ensuite le compte administrateur, une seule fois. Le mot de passe (20 caractères au moins) est lu sur
l'entrée standard :

```sh
docker compose exec -T -e ADMIN_EMAIL=admin@example.invalid server npm run seed:admin -w @renderhub/server < mot-de-passe.txt
```

Supprimer le fichier après usage. La console est à l'adresse de `PUBLIC_BASE_URL`. Il n'y a pas encore de
changement de mot de passe dans la console.

## 2. Relier un PC

1. Installer le MSI de l'agent. Il n'est pas signé : Windows affiche un avertissement. Il s'installe pour
   l'utilisateur courant, sans service ni droit administrateur.
2. Dans la console, **Workers** : créer le worker puis un jeton d'association (usage unique, 15 minutes).
3. Sur le PC, avec `$agent = "$env:LOCALAPPDATA\Programs\RenderHub Agent\renderhub-agent.exe"` :

```powershell
& $agent enroll https://renderhub.example.invalid
```

```powershell
& $agent autostart enable
```

```powershell
& $agent start
```

L'agent ouvre lui-même la connexion vers le serveur : aucun port n'est à ouvrir sur le PC. Il ne travaille que
lorsque la session Windows est ouverte. `status`, `pause`, `resume` et `emergency-stop` le commandent.

## 3. Publier le catalogue et équiper le PC

Le dossier `catalog/` du dépôt contient les manifestes fournis. Un manifeste importé reste en brouillon tant que
sa licence n'a pas été lue et acceptée.

1. **Catalogue** : importer les moteurs (`providers`) puis les modèles, examiner chacun, accepter la licence et
   publier. Lire [les décisions de licence](31-sp-12-inventaire-dependances.md) : certains moteurs ont des
   conditions d'usage, et Remotion n'est gratuit que pour certaines structures. Les modèles MiniMax H3 sont
   sous une [licence à territoire restreint](90-rh-52-validation.md).
2. **Workers**, fiche du PC : cocher ce qu'il doit installer et enregistrer. La progression des téléchargements
   s'affiche sur la même page.
3. **Opérations** : importer les manifestes d'opérations puis publier les versions voulues.

## 4. Essayer

**Playground** : choisir une opération, remplir le formulaire (chaque champ explique sa valeur) et soumettre. La
file est strictement dans l'ordre d'arrivée, un seul job à la fois. Si le PC est éteint, le job attend.

Pour une voix clonée, créer d'abord un profil dans **Voix**, à partir d'un enregistrement dont la personne a
autorisé l'usage.

## 5. Connecter une application

**Par l'API REST** : dans **Applications**, créer l'application puis une clé, affichée une seule fois. Elle se
présente en `Authorization: Bearer <clé>` sur `/api/v1`. La soumission d'un job exige un en-tête
`Idempotency-Key`. Le contrat est dans [`contracts/openapi.json`](../contracts/openapi.json).

**Par MCP** (assistants IA) : l'adresse est `<PUBLIC_BASE_URL>/mcp`. Un connecteur qui gère OAuth ouvre la
console, où l'administrateur se connecte puis choisit l'application, ou refuse. Une clé d'API convient aussi.
Un client MCP n'a jamais de droit d'administration.

Les **webhooks** (fiche d'une application) préviennent d'un changement d'état ; ils sont signés.

## 6. Entretenir

- **Sauvegarder et restaurer** : [procédure](84-rh-47-sauvegarde-restauration.md). Les quatre secrets du `.env`
  se gardent à part.
- **Mettre à jour le serveur** : sauvegarder, mettre la file en pause, changer d'image, vérifier, puis mettre à
  jour les agents. Un agent d'une autre version que le serveur ne reçoit aucun job.
- **Mettre à jour un agent** : [version signée](67-rh-45-validation.md) importée dans **Versions de l'agent**.
- **Journaux** : écran **Journaux** ; côté PC, `%LOCALAPPDATA%\RenderHub\logs`.

## En cas de problème

| Constat | À regarder |
|---|---|
| Worker « hors ligne » | session Windows ouverte, agent démarré (`status`), WebSocket autorisée par le proxy |
| Job qui reste en attente | file en pause, plage horaire ou seuil de ressources du worker, opération prête sur sa fiche |
| Installation en échec | code d'erreur sur la fiche du worker, espace disque |
| Transfert de fichier refusé | `S3_ENDPOINT_PUBLIC` joignable en HTTPS depuis le client et le PC |
