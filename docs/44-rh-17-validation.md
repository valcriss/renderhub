# RH-17 — cœur de l'agent Windows

Le démarrage automatique et la reprise de la file ont réussi le 20 décembre 2026. Le redémarrage complet a également été vérifié avec un rendu interrompu. L’icône a été vérifiée à la main le 23 décembre 2026. État : terminé.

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

## Recette sur le PC de développement

1. `cargo build --release`, puis `.\target\release\renderhub-agent.exe start`.
2. Vérifier l'icône, ouvrir les journaux, puis fermer le terminal : `status` répond toujours `running: yes`.
3. Quitter par l'icône : `status` répond `running: no`.
4. `autostart enable`, fermer la session Windows, la rouvrir : l'agent tourne, sans fenêtre.
5. `autostart disable`.

## Essai de l'icône du 23 décembre 2026

Binaire `release` sur ce PC, dossier de données d'essai, agent non associé à un serveur. Clics faits par l'utilisateur : le menu propose « Reprendre les nouvelles tâches » pour un agent mis en pause avant son démarrage, « Ouvrir les journaux » ouvre le dossier des journaux, « Quitter l'agent » fait disparaître l'icône. Après ce dernier clic, `status` répond `running: no` et le journal se termine par `stopped`.

Défaut corrigé avant l'essai : le menu affichait « Suspendre les nouvelles tâches » au démarrage même si l'agent était en pause, et ne suivait pas les commandes `pause` et `resume` ; le clic faisait alors l'inverse du libellé. Le libellé suit désormais l'état enregistré. `npm run check:agent` réussit.

## Limites

- [SP-01](30-sp-01-baseline-windows.md) documente la fermeture du terminal et les étapes 4 et 5 avec le binaire release. L’ouverture des journaux et la sortie par l’icône ont été essayées le 23 décembre.
- Un répertoire choisi hors du profil ne reçoit pas de droits d'accès restreints.
- La fermeture de session arrête l'agent sans ligne `stopped` au journal.
