# RH-38 — plan de déploiement pour la recette réelle

Plan du 20 décembre 2026, validé. Le serveur est déployé. Voir les [résultats de la recette](#résultats-de-la-recette) et la suite des essais en fin de document.

## Relevé en lecture seule

- 12 cœurs, 20 Gio de mémoire disponibles, 539 Gio libres (disque rempli à 85 %).
- Traefik lit `/home/ubuntu/store/config/traefik/dynamic.yml` ; la route `renderhub-oauth` vise encore le prototype arrêté. Traefik est raccordé au réseau interne `renderhub_edge` (192.168.208.0/20).
- `renderhub.asterie.eu` résout vers 148.113.152.6. Aucun nom n'existe pour le stockage.

## Services

Une nouvelle stack `renderhub` : serveur, PostgreSQL, Redis et RustFS, avec les images figées de `compose.yaml`, quatre volumes au plus, et les limites de mémoire et de CPU à fixer. PostgreSQL et Redis restent sur un réseau interne. Le serveur et RustFS rejoignent `renderhub_edge` pour Traefik ; seul le serveur a une sortie vers Internet. Aucun port publié.

L'image du serveur est construite sur `monserveur` depuis un commit dont la CI a réussi, étiquetée `renderhub-server:<commit>`.

## Exposition

| Nom | Vers | Chemins |
|---|---|---|
| `renderhub.asterie.eu` | serveur | `/`, `/assets/*`, `/api/v1/*`, `/oauth/*`, `/.well-known/*`, `/mcp` |
| `s3.renderhub.asterie.eu` | RustFS, port 9000 | liens signés de dépôt et de téléchargement |

Les chemins d'agent (`/api/v1/worker/*`, `/ws/*`) restent fermés tant qu'aucun agent n'est raccordé. La page de connexion de la console devient publique : elle limite à 5 essais par quart d'heure et par adresse, et demande un mot de passe d'au moins 20 caractères.

Le stockage a son propre nom pour que les fichiers importés ne soient jamais servis depuis l'origine de la console.

## Réglages

`PUBLIC_BASE_URL=https://renderhub.asterie.eu`, `S3_ENDPOINT_PUBLIC=https://s3.renderhub.asterie.eu`, `TRUST_PROXY=192.168.208.0/20`, `COOKIE_SECURE=true`, `ALLOW_TEST_PROVIDER=true` pour la recette seulement.

Secrets, en variables sensibles de la stack : `POSTGRES_PASSWORD`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `SECRETS_ENCRYPTION_KEY`.

## Qui fait quoi

| Étape | Qui |
|---|---|
| 1. Créer l'enregistrement DNS A `s3.renderhub.asterie.eu` vers 148.113.152.6 | Utilisateur |
| 2. Construire l'image, préparer le modèle Compose | Agent |
| 3. Générer les quatre secrets dans un fichier chiffré local, les saisir dans Infrastructure, en garder une copie hors du serveur | Utilisateur, avec les commandes fournies |
| 4. Créer et déployer la stack | Agent dans Infrastructure ; l'utilisateur répond aux fenêtres de confirmation que le navigateur intégré refuse |
| 5. Créer le compte administrateur (mot de passe sur l'entrée standard) | Utilisateur, avec la commande fournie |
| 6. Sauvegarder `dynamic.yml`, remplacer la route du prototype par les deux routes ci-dessus | Agent |
| 7. Vérifier santé, découverte, 401 sur `/mcp`, certificats, chemins fermés | Agent |
| 8. Créer deux applications fictives et publier une opération `mock` | Utilisateur connecté, ou agent dans cette session |
| 9. Recette ChatGPT et Claude | Utilisateur, l'agent lit les traces |

## Recette

Pour chaque client : connexion et consentement vers son application, liste des 15 outils, `submit_job` puis `get_job`, lecture refusée du job de l'autre application, renouvellement après 10 minutes, import d'un petit fichier fictif si le client sait envoyer des octets, révocation depuis la console puis appel refusé. Refus au consentement essayé une fois.

Sans agent raccordé, les jobs restent en file : c'est attendu, la génération n'est pas l'objet de cette recette.

## Retour arrière

Arrêter la stack `renderhub` et restaurer la copie de `dynamic.yml`. Les volumes sont conservés ; les supprimer est une décision à part. L'ancienne stack `renderhub-oauth` reste arrêtée et pourra être supprimée après la recette.

## Risques

- Les images du serveur s'exécutent en `root` dans leur conteneur ; à durcir avant un usage durable.
- Aucune sauvegarde automatique : sans conséquence pour la recette, à traiter avant de garder de vraies données.
- Perdre `SECRETS_ENCRYPTION_KEY` rend illisibles les secrets de clients OAuth et de webhooks.
- `ALLOW_TEST_PROVIDER` doit être retiré après la recette.

## Déroulement

Le 20 décembre 2026 : image `renderhub-server:722dd36` (CI et CodeQL réussis), stack `renderhub` déployée par Infrastructure, quatre services sains, migrations appliquées. Route du prototype remplacée ; copie de l'ancienne configuration dans `dynamic.yml.bak-rh38`. La route du stockage est limitée à `/renderhub/`.

Vérifié depuis le PC : `/` et la découverte OAuth répondent 200 ; `/mcp` et `/api/v1/jobs` sans jeton 401, avec l'adresse de découverte ; `/api/v1/worker/sync`, `/ws/workers` et `/health` 404 ; le stockage refuse une lecture non signée (403).

## Raccordement de Traefik

Traefik appartient à la stack Infrastructure `manage`, pas à `renderhub`. Son Compose doit déclarer `renderhub_edge` comme réseau externe et y raccorder le service `traefik` avec `gw_priority: -1`. Un raccordement fait seulement avec `docker network connect` disparaît quand le conteneur est recréé.

Après chaque déploiement de `manage`, mise à jour d'image comprise, vérifier que `https://renderhub.asterie.eu/` répond 200 et qu'un `POST /mcp` sans jeton répond 401. Les contrôles de santé des conteneurs de `renderhub` ne détectent pas cette panne.

**Incident du 22 décembre 2026.** Le déploiement de la révision 33 de `manage` a recréé Traefik sans ce réseau : 502 sur la console et `/mcp`, quatre conteneurs `renderhub` sains. Traefik a été raccordé à chaud, puis la révision 34 de `manage`, qui déclare le réseau, a été enregistrée sans être déployée. Restaurer la révision 33 ou une révision antérieure ramène la panne.

## Résultats de la recette

**ChatGPT, 20 décembre 2026.** Connexion OAuth et consentement vers une application fictive, liste des opérations, `submit_job` puis lecture de l'état : réussis ; le job est en base, en file (`no_worker`), rattaché à la bonne application. `import_asset` a répondu, mais **ChatGPT n'a pas pu envoyer le fichier** : son environnement n'a pas joint le stockage. Le dépôt, la relecture et la suppression d'un objet par adresse signée réussissent depuis le PC, par la même adresse publique.

**Claude, 20 décembre 2026.** Connexion OAuth vers une seconde application, liste des opérations et `submit_job` : réussis. Lecture du job de ChatGPT : `not_found`, l'**isolation** est confirmée. Le second job est bloqué derrière le premier (`queue_head_blocked`), ce qui est la FIFO attendue. L'envoi de fichier a d'abord été refusé par le réseau de Claude ; après ajout de `s3.renderhub.asterie.eu` aux domaines autorisés (réglage fait par l'utilisateur dans claude.ai), import, envoi et vérification ont réussi.

**Renouvellement (ChatGPT) : réussi.** Nouveaux jetons à 13:10:38 UTC, 11 minutes après le consentement, puis appel `/mcp` accepté.

**Révocation et refus (ChatGPT) : réussis.** Accès révoqué depuis la console à 13:12:05 UTC (`oauth.revoked`), puis demande de jeton refusée (400). Refus au consentement à 13:12:35 (`oauth.denied`). Un premier signalement de réussite précédait ces requêtes ; l'essai a été refait.

**Bilan.** Les critères de la recette sont vérifiés, sauf l'envoi de fichier depuis ChatGPT, qui n'a pas pu joindre le stockage. Observé aussi : ChatGPT fait précéder ses échanges d'une requête `/mcp` qui reçoit 400, puis continue normalement ; cause non examinée.

## Import dans le message MCP

Le 20 décembre 2026, après réussite de la [CI](https://github.com/valcriss/renderhub/actions/runs/50652638899) et de [CodeQL](https://github.com/valcriss/renderhub/actions/runs/50652638952), déploiement via Infrastructure de la révision 2 de `renderhub`. Seule la variable `RENDERHUB_IMAGE` change, de `renderhub-server:722dd36` à `renderhub-server:ab66c13`. Aucun changement de schéma. Les quatre conteneurs sont sains. Après démarrage, accès anonyme à `/mcp` refusé (401) et appel authentifié de `list_operations` réussi. Pour revenir en arrière, rétablir l’image précédente dans Infrastructure et déployer la révision obtenue.

Après mise à jour, actualiser la liste des outils du connecteur associé à `https://renderhub.asterie.eu/mcp`. Vérifier que `import_asset_inline` apparaît parmi les 16 outils. Pour un essai sans données personnelles, demander au client d’appeler cet outil avec `{"name":"rh38.txt","contentType":"text/plain","dataBase64":"UkgtMzg="}`, puis `get_asset` avec l’identifiant obtenu. Vérifier l’état `ready`, les cinq octets de `RH-38` et l’absence d’accès depuis l’autre application. Supprimer uniquement ce fichier de test. L’envoi d’une pièce jointe choisie dans l’interface du client reste un essai distinct.

Tests locaux réussis avec le SDK MCP, OAuth, PostgreSQL et RustFS. Relecture identique du PNG, refus interapplication, contrôle du type, du nom et du base64, acceptation à 128 Kio et refus au-delà. Les 59 tests généraux et les 146 tests d’intégration passent.

**Recette ChatGPT réussie le 20 décembre 2026 à 17:06 UTC.** Après actualisation du connecteur, la conversation déjà ouverte exposait encore les 15 anciens outils. Une nouvelle conversation ChatGPT a transmis `rh38.txt` par `import_asset_inline`. Le serveur a enregistré le fichier en état `ready`. Relecture par `list_assets` et `get_asset`, SHA-256 `330f5e3243cf90983af46b7bf866e94fb29c76ec62f4b71635d9e5229e430a31`. Lecture indépendante dans RustFS identique aux cinq octets de `RH-38`. Suppression du seul fichier d’essai confirmée par `delete_asset`. RH-38 et AC-16 sont validés dans ce périmètre. Le transfert direct ChatGPT vers S3 et la conversion automatique d’une pièce jointe native en octets restent hors de cette preuve.

## Nouvelle console

Le 23 décembre 2026, après réussite de la CI et de CodeQL sur le commit `20fd7bd`, déploiement via Infrastructure de la révision 3 de `renderhub`. Seule la variable `RENDERHUB_IMAGE` change, de `renderhub-server:ab66c13` à `renderhub-server:20fd7bd`. Aucun changement de schéma ni de Compose. L'image apporte la console sur le Backoffice Design System et RH-42 (essai d'un brouillon depuis le Playground).

Vérifié après démarrage : quatre conteneurs sains, console et métadonnées OAuth en 200, `/mcp` anonyme en 401, lecture non signée du stockage en 403, page de connexion affichée sans violation CSP observée. Les écrans derrière la connexion n'ont pas été vérifiés sur le serveur. Pour revenir en arrière, rétablir `renderhub-server:ab66c13` dans Infrastructure et déployer la révision obtenue.

## Statuts et progression

Le 23 décembre 2026, déploiement via Infrastructure de la révision 5 de `renderhub` : seule la variable `RENDERHUB_IMAGE` change, de `renderhub-server:20fd7bd` à `renderhub-server:acc4e84`. Aucun changement de schéma ni de Compose. CodeQL réussi ; CI réussie à la deuxième tentative, la première ayant échoué sur le scénario navigateur (liste « Version » du Playground lue vide après rechargement, comme sur `0ab700c`).

Vérifié après démarrage : quatre conteneurs sains, console et métadonnées OAuth en 200, `/mcp` anonyme en 401, lecture non signée du stockage en 403, nouveau script de la console servi, page de connexion affichée. Les écrans derrière la connexion n'ont pas été vérifiés sur le serveur. Pour revenir en arrière, rétablir `renderhub-server:20fd7bd` dans Infrastructure et déployer la révision obtenue.

## Guide pour un compte de test

1. Dans la console RenderHub, créer deux applications de test distinctes et actives. Publier une opération de test sans coût, par exemple `mock.echo` sur une instance de recette qui l’autorise.
2. Dans chaque compte disposant de connecteurs MCP personnalisés, ajouter le serveur distant `https://renderhub.asterie.eu/mcp` avec OAuth. Utiliser une application différente pour chaque client sur la page de consentement RenderHub. Ne communiquer ni le mot de passe administrateur ni un jeton dans la conversation.
3. Demander `list_operations`, puis `get_operation` pour connaître le contrat du test. Soumettre un texte fictif avec `submit_job`, conserver l’identifiant et vérifier son état avec `get_job`. Depuis le second compte, le même identifiant doit donner `not_found`.
4. Pour les fichiers, utiliser l’essai ci-dessus ou la procédure HTTPS de RH-37 si le client peut joindre le stockage. Un lien signé est temporaire et doit rester privé.
5. Vérifier un nouvel appel après expiration du jeton court. Pour terminer une autorisation, la révoquer dans RenderHub puis vérifier le refus d’accès. Une simple déconnexion côté client n’a pas systématiquement entraîné la révocation lors de SP-05 et SP-06.

Le 23 décembre 2026, après réussite de la CI et de CodeQL, déploiement via Infrastructure de la révision 6 : seule la variable `RENDERHUB_IMAGE` passe de `renderhub-server:acc4e84` à `renderhub-server:45749f5` (progression des téléchargements et retouches de la console). Aucun changement de schéma ni de Compose ; les quatre conteneurs sont sains et `/mcp` refuse l'accès anonyme (401). Le serveur a été déployé avant l'agent, car l'ancien serveur aurait refusé les nouveaux champs de synchronisation. L'agent du même commit a ensuite été installé sur le PC de recette par désinstallation puis installation du MSI : enrôlement, providers et modèles conservés. Pour revenir en arrière, rétablir aussi l'ancien agent.
