# ADR 0001 — stockage S3 embarqué

Statut : accepté par l'utilisateur le 17 décembre 2026. Date : 17 décembre 2026.

## Contexte

Le MVP demande un stockage S3 dans Docker Compose, avec assets permanents, URL signées, uploads multipart, reprise et sauvegarde externe. `RH-02` dépend de `SP-11`. Les preuves détaillées sont dans [SP-11](../29-sp-11-stockage-s3.md).

## Décision

Utiliser RustFS `1.0.7` comme premier stockage S3 embarqué du MVP. Épingler l'image `rustfs/rustfs@sha256:69bd3c4d8d79b74723bfd68c9fbd9085155d4d4b44a5a136d87502f3075cc68c`. Garder le port S3 privé au réseau Docker et exposer uniquement les URL signées nécessaires via le chemin réseau décidé pour les workers. Conserver les clés S3 hors dépôt et limiter leur accès au serveur.

## Preuves

- La publication et le tag `1.0.7` correspondent au commit annoncé par l'image. Le binaire contenu dans l'image et celui de l'archive publiée ont le même SHA-256. Voir le rapport SP-11.
- Le prototype local a réussi URL signées, multipart, rejet de checksum erroné, reprise après arrêt du processus, redémarrage, copie à froid du volume et restauration sur une nouvelle instance.
- La licence du tag est Apache-2.0. Les avis publiés consultés le 17 décembre 2026 ne listent pas `1.0.7` dans leurs intervalles affectés. Il reste à examiner les composants des autres couches de l'image.
- SeaweedFS `4.47` a réussi les tests fonctionnels, mais sa version exacte est concernée par un avis de sécurité et une correction de ressources tierces postérieure à sa publication.

## Limites et suites

- RustFS a été testé sur un hôte Linux avec volume Docker nommé, multipart compris ([RH-02](../32-rh-02-validation.md)). Un bind mount de Windows a échoué sur le multipart, tandis que le volume Docker a réussi.
- Valider l'accès aux URL signées depuis le worker Windows via le réseau de déploiement dans `RH-12` et `RH-13`.
- Définir et tester la sauvegarde cohérente PostgreSQL et S3 dans `RH-47`. Le prototype SP-11 vérifie seulement une copie du stockage arrêtée.
- Revoir les avis de sécurité, la nomenclature de composants et la licence de l'image complète avant toute release.
- Cette proposition ne certifie pas la compatibilité des autres méthodes S3. Les fonctionnalités sont ajoutées au produit après tests propres à chaque ticket.
