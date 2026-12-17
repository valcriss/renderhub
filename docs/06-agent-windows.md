# Agent Windows

## Décision finale
Windows 11 x64, application de fond dans la session utilisateur avec Rust et interface Tauri facultative. Ce n'est PAS un service Windows. Le worker démarre à l'ouverture de session, sans élévation permanente, et continue si la fenêtre est fermée ; quitter l'agent/fermer la session arrête l'exécution. Après reboot, l'utilisateur doit se reconnecter. Fonctionnement écran verrouillé à valider sur matériel réel. Aucun auto-login, aucun contournement de la veille ou session système.

## Composants
- Agent Core : HTTPS/WSS, credentials, réconciliation des desired/actual states, réservation atomique et état SQLite.
- Provider Manager : environnements versionnés indépendants, processus gérés, logs, démarrage/arrêt.
- Model Manager : téléchargements préalables, vérification hash, inventaire et suppression contrôlée.
- Resource Manager : NVML/Sysinfo, disponibilité, horaires, seuils.
- Asset Manager : cache local adressé par digest, téléchargements/exports, reprise d'upload.
- Update Manager : processus séparé pour remplacement et rollback après vérification signature.
- UI Tauri : état, progression, logs redigés, connexion initiale, pause/reprise et arrêt d'urgence. Pas d'administration locale des providers/modèles.

## Enrollment
L'admin crée un worker + jeton temporaire à usage unique ; via UI ou CLI l'utilisateur renseigne URL HTTPS et jeton. L'agent présente version, OS, identifiant d'installation et capacités. Le serveur consomme le token atomiquement et renvoie un credential dédié révocable ; protection locale via DPAPI/Credential Manager (choix proposé). Pas de secret dans arguments persistants, logs ou fichiers lisibles par d'autres comptes ; utiliser entrée sécurisée ou fichier temporaire protégé. L'agent annonce inventaire/config revision, synchronise et applique. Aucun credential de pair n'est transmis.

## Disponibilité et cycle de vie
online/syncing/ready/busy/paused/updating/degraded/offline/version_mismatch. Distinction connecté vs capable de prendre un job. Au démarrage, récupérer état local et serveur, vérifier installation, comparer config, puis se déclarer ready. Reconnexion exponentielle avec jitter. Une seule instance active par installation (mutex/lock).

## Workspace
```
RenderHub/
  agent/
  config/
  providers/<provider>/<revision>/
  models/<model>/<version>/
  cache/<sha256>/
  workspace/<jobId>/<attemptId>/{manifest.json,inputs,outputs,logs,state.json}
  updates/
  logs/
```
Emplacement configurable dans la console (initialisation locale minimale), ACL propres à l'utilisateur ; SQLite et fichiers atomiques. Ne pas supprimer un output non accusé reçu. Nettoyage des temporaires après commit et rétention logs/cache (différent du stockage permanent serveur).

## Installation et mise à jour
MSI, démarrage automatique ouverture de session, UI facultative, CLI headless dans la session. Installer/désinstaller sans effacer silencieusement les outputs non transférés. NVIDIA drivers et prérequis nécessitant administrateur : détecter, afficher action requise et bloquer l'opération si manquants. Les installations de providers ne modifient pas les installations personnelles existantes.
