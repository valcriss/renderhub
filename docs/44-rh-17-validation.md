# RH-17 — cœur de l'agent Windows

État : implémenté et testé sur le PC de développement ; recette d'ouverture de session à exécuter. Le ticket reste ouvert jusque-là.

## Réalisation du 17 décembre 2026

Deux exécutables : `renderhub-agent` (commandes) et `renderhub-agentw` (arrière-plan, sans console).

| Commande | Effet |
|---|---|
| `start`, `stop`, `status` | Lancer, arrêter, consulter |
| `run [--no-tray]` | Exécuter dans la console |
| `autostart enable\|disable\|status` | Démarrage à l'ouverture de votre session |

- Données sous `%LOCALAPPDATA%\RenderHub`, ou `--data-dir` : arborescence de [l'agent](06-agent-windows.md), base SQLite en WAL avec `synchronous=FULL`, identifiant d'installation créé une fois, journal de 5 Mio avec une rotation.
- Une seule instance par répertoire de données, par verrou de fichier que Windows libère même si le processus est tué.
- Icône de notification : version, état, ouverture des journaux, quitter. Sans icône, l'agent fonctionne quand même.
- Démarrage par la clé `Run` de l'utilisateur : ni service, ni tâche planifiée, ni élévation.
- Aucune connexion réseau ni port ouvert.

Choix : l'icône utilise la crate `tray-icon` du projet Tauri, sans fenêtre ni WebView. L'interface Tauri, facultative, reste à faire.

## Vérification

`npm run check:agent` réussit (format, clippy sans avertissement, 6 tests) : instance unique, arrêt, identité conservée après arrêt forcé, processus indépendant de la commande qui le lance, consultation répétée pendant un démarrage, refus d'un schéma plus récent, écriture de la valeur de démarrage dans une clé jetable.

Essai de la version `release` sur ce PC (Windows 11, build 26300) : démarrage, 12,6 Mo de mémoire, aucun socket TCP, aucun service, aucune erreur d'icône au journal, arrêt propre.

Les dépendances du binaire Windows comptent 34 crates, sous licences MIT, Apache-2.0, Zlib ou Unicode-3.0 déclarées (`cargo metadata`). SQLite est compilé dans le binaire. La revue des notices reste à faire avant distribution.

## À exécuter sur votre PC

1. `cargo build --release`, puis `.\target\release\renderhub-agent.exe start`.
2. Vérifier l'icône, ouvrir les journaux, puis fermer le terminal : `status` répond toujours `running: yes`.
3. Quitter par l'icône : `status` répond `running: no`.
4. `autostart enable`, fermer la session Windows, la rouvrir : l'agent tourne, sans fenêtre.
5. `autostart disable`.

## Limites

- [SP-01](30-sp-01-baseline-windows.md), dont dépend ce ticket, reste bloqué : l'agent n'exécute encore aucun travail. Rien n'est prouvé en session verrouillée ou après veille.
- Pas d'enrôlement, de connexion au serveur ni de stockage du credential (RH-18).
- Pas de MSI (RH-45). Le démarrage automatique pointe vers l'exécutable construit localement.
- Un répertoire choisi hors du profil ne reçoit pas de droits d'accès restreints.
- La fermeture de session arrête l'agent sans ligne `stopped` au journal.
