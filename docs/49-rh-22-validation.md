# RH-22 — installation des providers et modèles

État : terminé pour le mécanisme. **Aucun moteur réel n'est installé ni essayé** : leurs manifestes et adaptateurs arrivent avec RH-24 et suivants.

## Réalisation du 17 décembre 2026

- L'agent suit la configuration voulue et installe de son côté, hors de tout job. Un job ne déclenche aucun téléchargement.
- Chaque fichier est repris là où il s'était arrêté, puis vérifié (taille et SHA-256). Un contenu inattendu est supprimé et n'est pas retéléchargé avant un changement de configuration ; une panne réseau est réessayée chaque minute.
- `providers/<id>/<version>/` et `models/<id>/<version>/` ne comptent qu'une fois `installed.json` écrit.
- Un fichier marqué `extract` (`.zip`, `.tar.gz`) est décompressé avec le `tar` de Windows.
- Un provider qui déclare `python` reçoit un environnement virtuel propre, créé avec l'interpréteur fourni **par ses fichiers**, sans index de paquets, avec une empreinte imposée par paquet, puis vérifié en important les modules annoncés. Le Python de l'utilisateur n'est ni utilisé ni modifié.
- La version active d'un provider ne désigne qu'une installation complète. Un échec laisse la précédente ; y revenir ne télécharge rien. Rien n'est supprimé automatiquement.
- La création d'environnement et l'activation attendent qu'aucun job ne soit en cours. La place disque est contrôlée avant de télécharger.
- L'état réel remonte au serveur : `installing`, `installed`, ou `failed` avec un code (`DOWNLOAD_FAILED`, `CHECKSUM_MISMATCH`, `INSUFFICIENT_DISK`, `EXTRACTION_FAILED`, `ENVIRONMENT_FAILED`, `HEALTH_CHECK_FAILED`, `UNSAFE_MANIFEST`, `INSTALL_IO`). Le détail reste dans le journal local et `install.log`.

Ajouts au contrat de manifeste de provider : `files[].extract` et `python` (`interpreter`, `requirements`, `wheels`, `imports`).

## Vérification

`npm run check`, `npm run test:db` et `npm run check:agent` réussissent. Les tests de l'installateur utilisent un serveur de fichiers local : reprise d'un téléchargement coupé, contenu falsifié, version précédente conservée, chemins sortants refusés, disque insuffisant.

Le test d'environnement Python a été exécuté avec Python 3.14 sur Windows 11, avec un paquet fabriqué sur place. Il est ignoré par défaut :

```powershell
$env:RENDERHUB_TEST_PYTHON = (py -c "import sys; print(sys.executable)"); cargo test -- --ignored an_environment_is_built
```

`npm run test:agent-e2e` vérifie avec l'agent réel qu'une configuration s'applique et qu'un échec s'affiche, sans accès à Internet.

## Limites

- Aucun téléchargement réel depuis GitHub ou Hugging Face, ni fichier de plusieurs gigaoctets.
- L'extraction d'une archive n'a pas de test ; elle s'appuie sur les protections de `tar` et sur l'empreinte de l'archive.
- L'interpréteur de test est celui de la machine, atteint par une jonction : la distribution Python à fournir avec un provider reste à choisir.
- Les empreintes sont vérifiées à l'installation, pas ensuite : une modification locale ultérieure n'est pas détectée.
- Un job peut être réservé pendant la construction d'un environnement.
- Les opérations ne dépendent pas encore de ce qui est installé : ce sera le rôle des adaptateurs.
- Aucune progression en octets ni désinstallation depuis le serveur.
