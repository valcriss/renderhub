# SP-11 — évaluation du stockage S3 embarqué

État : recherche préliminaire, prototype à exécuter. Aucune solution n'est encore approuvée pour le MVP.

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

L'exécution de ce prototype n'a pas encore eu lieu. Docker Engine est disponible localement, mais aucun résultat S3 n'est revendiqué.
