# Assets persistants

## Fonctionnalités
Stockage permanent S3 compatible côté serveur. Les applications importent des sources, récupèrent les sorties et les réutilisent par ID. Métadonnées PostgreSQL ; contenu binaire hors DB. Pas de politique de rétention automatique métier au MVP. Administration globale, accès client à ses seuls assets.

## Import
1. POST /assets/uploads avec nom, type, taille/digest attendus.
2. URL signée HTTPS et instructions de transfert vers objet staging, multipart pour grands fichiers (protocole proposé à valider avec S3 choisi).
3. Complete : vérifier taille, checksum effectif, type autorisé et métadonnées ; promouvoir en READY atomiquement côté DB après confirmation du stockage.
4. Retourner assetId. Les objets staging orphelins peuvent être nettoyés ; ils ne sont pas des assets persistants.

## Outputs de worker
Upload scope job/attempt, accès seulement inputs autorisés et staging de sa tentative. URL expire et peut être renouvelée après contrôle du bail. Journal des parties et checksum local ; réessayer transfert sans recalcul. Finalisation de la tentative publie le jeu d'outputs ensemble ; résultat d'une tentative expirée refusé et objet staging nettoyable.

## Consultation et suppression
GET /assets avec filtres MIME, job, date et pagination. GET /assets/{id} métadonnées, GET /assets/{id}/download renvoie URL signée temporaire ou redirection contrôlée. Prévisualisation image/audio/vidéo, thumbnails optionnels, pas d'exposition publique du bucket. Suppression explicite, vérifier absence de références actives et politique de conservation d'historique ; 409 si utilisé par un job, même terminé (voir [RH-15](57-rh-15-validation.md)). Tombstone avant purge, pas de réutilisation d'ID. Les clients ne peuvent pas accéder aux autres applications par guessing ID ou URL.

## Intégrité et capacité
SHA-256 vérifié, nom utilisateur non utilisé comme chemin, MIME et dimensions contrôlés, validation média sans code exécutable, politique de taille max configurable, métrique capacité et alerte disque. Pas de déduplication interapplications exposant existence d'un asset ; cache local privé par digest. URL signées considérées secrets. Les sources et sorties doivent être sauvegardées via procédures externes.
