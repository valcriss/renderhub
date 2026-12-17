# RH-18 — liaison entre l'agent et le serveur

État : terminé, essayé en boucle locale. HTTPS et WSS à travers un reverse proxy restent à essayer.

## Réalisation du 17 décembre 2026

### Serveur

- Routes du worker sous `/api/v1/worker` : `sync`, `claim`, `renew`, `fail`, envois de sorties et `complete`. Elles exigent le credential de [RH-16](43-rh-16-validation.md).
- `/ws/workers` : battements, `job.available`, `job.cancel` et `config.changed`. Une révocation ferme la connexion en 15 s au plus, les routes REST la refusent aussitôt. Une connexion muette est coupée après 60 s.
- Configuration souhaitée par worker (`PUT /api/v1/admin/workers/{workerId}/config`), avec révision ; la révision appliquée et l'inventaire annoncés sont conservés.
- Ajouts : `@fastify/websocket` (MIT), migration `20261217235500_worker_sync`.

### Agent

- `renderhub-agent enroll <URL>` : le jeton est lu sur l'entrée standard, sans écho, jamais en argument. HTTPS obligatoire, sauf serveur sur ce PC.
- Le credential est chiffré par DPAPI pour votre compte Windows dans `config\credential.bin`. Aucune redirection n'est suivie.
- Connexion sortante uniquement : synchronisation chaque minute, battement toutes les 15 s, reconnexion de 1 s à 1 min avec variation aléatoire.
- L'icône et `status` indiquent : non enrôlé, connexion, connecté, hors ligne, identifiant refusé ou version à mettre à jour. Un nouvel enrôlement est pris en compte sans redémarrage.
- L'agent se déclare **non prêt**, sans opération : il n'exécute rien avant RH-19.

### Contrat

`renew` n'accepte plus la phase `recovering`, `fail` répond 204 et la route de configuration est ajoutée.

## Vérification

`npm run check`, `npm run test:db` (routes, annulation, configuration, révocation, silence, remplacement) et `npm run check:agent` (10 tests, dont DPAPI, règles d'URL, délais et ouvertures simultanées de la base) réussissent.

Essai sur ce PC avec la version `release` et un Compose jetable en HTTP local : enrôlement, jeton faux refusé, connexion, inventaire et révision de configuration reçus, redémarrage du serveur puis reconnexion, révocation, nouvel enrôlement à chaud. Aucun port en écoute, aucun secret en clair dans les données de l'agent ni dans les journaux du serveur.

Le binaire Windows compte 124 crates sous licences MIT, Apache-2.0, Zlib, Unicode-3.0 ou Unlicense déclarées. TLS passe par SChannel et les certificats de Windows.

Les tests ont révélé un défaut présent depuis RH-17, corrigé : sur une installation neuve, `status` lancé pendant le premier démarrage pouvait le faire échouer.

## Limites et suites

- TLS n'a pas été essayé. Le reverse proxy doit relayer la mise à niveau WebSocket de `/ws/workers`.
- La connexion WebSocket ignore le proxy HTTP du système.
- Les notifications ne vont qu'aux agents connectés à l'instance qui les traite : un seul serveur.
- La configuration est un objet libre tant que le catalogue (RH-21, RH-22) ne la définit pas. L'agent n'en applique rien.
- Un worker ne peut pas encore télécharger les entrées de son job (RH-19).
- La recette d'ouverture de session de [RH-17](44-rh-17-validation.md), dont dépend ce ticket, reste à exécuter.
