# SP-11 — évaluation du stockage S3 embarqué

État : choix du stockage terminé. RustFS 1.0.7 a été retenu par l'utilisateur le 17 décembre 2026 dans [ADR 0001](adr/0001-stockage-s3.md). La version SeaweedFS 4.47 testée est exclue comme choix de distribution. Les validations de déploiement, sécurité et sauvegarde applicative restent rattachées aux tickets suivants.

## Second candidat testé le 17 décembre 2026

RustFS `1.0.7` a été testé depuis `rustfs/rustfs:1.0.7`, épinglé au digest `sha256:69bd3c4d8d79b74723bfd68c9fbd9085155d4d4b44a5a136d87502f3075cc68c`. La [publication officielle](https://github.com/rustfs/rustfs/releases/tag/1.0.7) propose un manifeste de provenance et une nomenclature de composants. La revue des composants de l'image complète reste à effectuer avant distribution.

La revue de provenance du 17 décembre 2026 a établi les points suivants. Le [tag 1.0.7](https://github.com/rustfs/rustfs/releases/tag/1.0.7), son attestation `rustfs-1.0.7.provenance.json` et les métadonnées OCI de l'image indiquent le même commit `03c8a1733d57a6ffc3095f63f765d396f5d04a3a`. Le SHA-256 publié pour l'archive Linux x86_64 musl est `c90a40ba8cdc1468c71029a4d65fdd13449720183d3a8e00bc61ab09fcd448a5`, retrouvé après téléchargement. Le binaire extrait de cette archive et celui extrait de `/usr/bin/rustfs` dans l'image épinglée ont tous deux le SHA-256 `8943cca5bea1735dc924b52b3cdb5f4f62499dba092f0b74f43e80f5c395fba3`. La [licence du tag exact](https://github.com/rustfs/rustfs/blob/1.0.7/LICENSE) est Apache-2.0. Cette chaîne relie le binaire testé à l'archive publiée. Elle ne prouve pas l'absence de composants ou d'avis tiers dans les autres couches de l'image.

Le même test S3 a réussi les URL signées, le rejet d'un mauvais SHA-256, le multipart de 11 MiB, la reprise entre deux processus et l'annulation d'un upload abandonné. Le SHA-256 téléchargé a été conservé après redémarrage, puis après copie à froid du volume Docker vers une nouvelle instance. `HeadObject` n'a pas renvoyé `ChecksumSHA256` après multipart. `npm run prototype:sp11` relance le test de reprise avec RustFS. `node prototypes/sp-11/run-resume-local.mjs rustfs smoke` relance le test de redémarrage et de restauration.

Un bind mount depuis le système de fichiers Windows a échoué sur `CompleteMultipartUpload` avec `NoSuchKey`. Le même scénario a réussi sur un volume Docker nommé. La cause exacte de l'échec du bind mount n'est pas prouvée. Le déploiement cible est Linux et demande un test sur son système de fichiers réel. L'[inventaire des avis de sécurité du projet](https://github.com/rustfs/rustfs/security/advisories) doit être relu pour la version et l'image choisies. Ces essais ne constituent pas un audit de sécurité.

L'API GitHub des avis publiés ne listait, le 17 décembre 2026, aucun intervalle de versions contenant `1.0.7`. Cette observation n'écarte pas un défaut non publié. Une nouvelle revue sera nécessaire au gel de l'image de distribution.

## Critères de décision

Le stockage choisi doit être distribuable avec RenderHub, disposer d'une image à version et digest fixes, permettre les URL signées depuis le PC Windows, les uploads multipart avec reprise, la vérification d'intégrité et une sauvegarde/restauration documentée. Le serveur doit conserver les métadonnées et autorisations dans PostgreSQL.

## Candidats relevés le 17 décembre 2026

| Produit | Éléments vérifiés dans la documentation | Point à prototyper ou arbitrer |
|---|---|---|
| SeaweedFS | Le dépôt porte une licence Apache-2.0 et annonce S3, URL signées, multipart, checksums et sauvegarde des métadonnées. [Licence](https://github.com/seaweedfs/seaweedfs/blob/master/LICENSE), [présentation](https://github.com/seaweedfs/seaweedfs) | Vérifier le comportement exact sur une version épinglée. Un [incident signalé](https://github.com/seaweedfs/seaweedfs/issues/11401) concerne l'exposition du SHA-256 après multipart. Ne pas prendre `HeadObject` comme preuve d'intégrité avant le test. |
| Garage | La [matrice S3](https://github.com/deuxfleurs-org/garage/blob/main-v2/doc/book/reference-manual/s3-compatibility.md) décrit les URL signées et le multipart. | Sa [licence AGPL-3.0](https://github.com/deuxfleurs-org/garage/blob/main-v2/LICENSE) impose une revue de distribution avant adoption. Tester checksums et procédure de restauration. |
| MinIO | L'[éditeur indique](https://www.min.io/legal) que ses produits open source sont en fin de vie depuis septembre 2025. | Risque de maintenance et distribution. Ne pas retenir sans décision de remplacement documentée. |

SeaweedFS est le premier candidat à tester. Ce classement est une hypothèse de travail, pas une décision de compatibilité ou de licence finale.

## Prototype requis

1. Épingler une version et le digest de l'image, relever provenance et licence de cette version.
2. Démarrer le service dans un Compose isolé, sans publication de port autre que l'accès de test local.
3. Créer un bucket privé, puis vérifier un upload simple et un download par URL signées depuis l'hôte.
4. Initier un multipart, interrompre l'envoi, reprendre, terminer et comparer le SHA-256 des octets téléchargés à la source. Vérifier la réaction à un checksum erroné.
5. Redémarrer le stockage, vérifier la persistance, sauvegarder puis restaurer sur un volume neuf et vérifier les octets et métadonnées.
6. Consigner versions, commandes, durées, erreurs, logs expurgés et résultat PASS/FAIL/BLOCKED. Seule cette preuve permettra de clore SP-11.

## Résultats locaux du 17 décembre 2026

- Image testée : `chrislusf/seaweedfs:4.47`, digest `sha256:ce9e796f1fe6f06968f4c04bdaf8f678dad9c8acdfef3d244133d71bfa6bf882`. Le log annonce SeaweedFS 4.47, commit `c50733600`. Licence de cette version à revoir avant distribution.
- Docker Engine 29.10.2. Instance mononœud locale avec données sur volume lié et accès S3 limité à `127.0.0.1`. Identifiants aléatoires créés hors dépôt et retirés à la fin du test.
- `prototypes/sp-11/s3-smoke.mjs` a réussi un PUT et GET par URL signées, un multipart de 11 MiB en trois parties, la comparaison SHA-256 après téléchargement et le rejet d'un SHA-256 erroné.
- Le même objet a conservé son SHA-256 après redémarrage du conteneur. Une copie du volume effectuée conteneur arrêté a été relancée dans une autre instance et l'objet téléchargé avait le même SHA-256.
- `HeadObject` avec `ChecksumMode=ENABLED` ne renvoie pas `ChecksumSHA256` après multipart sur cette version. Le serveur devra calculer ou vérifier le SHA-256 des octets téléchargés avant validation du résultat. L'ETag multipart ne suffit pas comme preuve d'intégrité.
- Après redémarrage, la première lecture a échoué pendant l'élection du leader. Une lecture ultérieure a réussi. Le prototype doit attendre une disponibilité réelle plutôt qu'un délai fixe.
- Les deux conteneurs de test ont été arrêtés. Le nettoyage récursif des répertoires temporaires a été refusé par le contrôle automatique de commande. Les trois fichiers contenant les identifiants ont été écrasés par une valeur vide. Les volumes temporaires de données de test restent sous `%TEMP%\renderhub-sp11-test` et `%TEMP%\renderhub-sp11-restore`.
- `node prototypes/sp-11/run-resume-local.mjs` a réussi le test multipart entre deux processus. Le premier téléverse 5 MiB et s'arrête. Le second retrouve cette partie via `ListParts`, téléverse les 6 MiB restants, termine l'upload et compare le SHA-256 des 11 MiB téléchargés. Un upload abandonné a été supprimé par `AbortMultipartUpload` puis absent de `ListMultipartUploads`. Le lanceur crée ses identifiants dans un dossier temporaire unique et le supprime après arrêt du conteneur.
- La première version du lanceur annonçait le nom du conteneur à SeaweedFS. Sur le réseau Docker utilisé, ce nom n'était pas résolu et les écritures échouaient. L'adresse locale `127.0.0.1` fonctionne pour ce conteneur mononœud. Cette configuration ne prouve rien pour un déploiement distribué.

## Revue de provenance, licence et sécurité du 17 décembre 2026

- La [publication officielle 4.47](https://github.com/seaweedfs/seaweedfs/releases/tag/4.47) indique le commit source `c507336`, qui correspond au préfixe annoncé par le binaire testé. L'image Docker utilisée est fixée au digest indiqué ci-dessus. Ce rapprochement ne constitue pas une attestation cryptographique reliant l'image au code source.
- La [licence du tag 4.47](https://github.com/seaweedfs/seaweedfs/blob/4.47/LICENSE) est Apache-2.0 au niveau du dépôt. Un [signalement sur les ressources tierces incluses](https://github.com/seaweedfs/seaweedfs/issues/11336) a conduit à une [correction fusionnée après la publication 4.47](https://github.com/seaweedfs/seaweedfs/pull/11364). La redistribution de l'image 4.47 exige donc une revue des avis tiers de cette version exacte.
- L'[avis GHSA-8rrx-349w-6396](https://github.com/seaweedfs/seaweedfs/security/advisories/GHSA-8rrx-349w-6396) vise explicitement l'image 4.47. Il décrit une élévation de droits depuis une identité S3 limitée aux écritures d'objets vers la configuration du bucket. L'avis ne désigne aucune version corrigée. La version 4.47 ne doit pas servir de baseline de production RenderHub. Une version suivante demandera un nouveau test de sécurité et de compatibilité.
- L'architecture RenderHub prévoit que les clients reçoivent des URL signées, sans identifiants S3. Cela réduit l'exposition au scénario de l'avis, mais ne remplace pas une version corrigée et vérifiée.

## Reste à vérifier

- Sauvegarde et restauration en cohérence avec PostgreSQL, y compris les métadonnées et autorisations RenderHub.
- URL signées accessibles depuis le PC Windows réel derrière le réseau et le reverse proxy prévu.
- Provenance, licence et intégrité de l'image exacte avant une décision de distribution.
- Vérification de l'avis de sécurité sur une nouvelle version candidate, avec identités S3 à droits limités. Le tag 4.47 ne sera pas repris tel quel dans le Compose MVP.
- Test de RustFS sur un hôte Linux avec volume persistant, exposition réseau limitée et restauration des métadonnées applicatives. La copie de volume du prototype reste un test local, sans procédure de sauvegarde cohérente RenderHub.

Le conteneur lancé pour la tentative manuelle antérieure a été arrêté. Ses fichiers d'identifiants temporaires ont été vidés. Ses données de test restent sous `%TEMP%\renderhub-sp11-resume` en raison du refus de suppression récursive de cette tentative. Un lancement interrompu du nouveau script a aussi laissé `%TEMP%\renderhub-sp11-20sgtt`. Son conteneur a été arrêté et ses fichiers d'identifiants vidés. Le lanceur automatisé ultérieur a nettoyé son propre dossier temporaire. Un gestionnaire SIGINT/SIGTERM a été ajouté après cet incident, sans test de signal dédié.
