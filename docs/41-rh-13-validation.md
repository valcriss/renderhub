# RH-13 — import et stockage des assets

État : terminé. Une application importe un fichier, le serveur le vérifie puis il devient réutilisable comme entrée de job. Le téléchargement et la suppression relèvent de RH-15.

## Réalisation du 17 décembre 2026

| Route sous `/api/v1` | Effet |
|---|---|
| `POST /assets/uploads` | Décrit le fichier (nom, type, taille, SHA-256) et reçoit une URL `PUT` signée, valable 15 min |
| `POST /assets/uploads/{uploadId}/complete` | Vérifie puis passe l'asset en `ready` |
| `GET /assets` | Assets prêts de l'application, filtres `contentType` et `originJobId` |
| `GET /assets/{assetId}` | Métadonnées |

- L'envoi arrive dans `staging/`. Le serveur copie l'objet, relit la copie, compare taille et SHA-256 et contrôle les premiers octets. L'asset pointe vers cette copie, qu'aucune URL signée n'atteint.
- L'URL signe le type et la longueur. Le nom n'est qu'un libellé, les clés d'objet sont faites d'identifiants.
- Types acceptés : PNG, JPEG, WebP, WAV, MP3, Ogg, FLAC, MP4, WebM, texte, VTT, SRT et JSON. SVG est refusé.
- Taille maximale : 1 Gio par défaut, réglable par `MAX_ASSET_BYTES` jusqu'à 5 Gio.
- Un import non terminé après 24 h est abandonné et son objet supprimé par le balayage.

## Déploiement

Les URL signées portent `S3_ENDPOINT_PUBLIC`. L'exploitant expose l'API S3 de RustFS, et elle seule, derrière son reverse proxy en HTTPS, en conservant l'en-tête `Host`. Le réseau `backend` de `compose.yaml` est interne : le proxy doit pouvoir y joindre `rustfs:9000`. Sans cette variable, l'import répond 503 et le reste de l'API fonctionne.

## Vérification

`npm run check` et `npm run test:db` réussissent, ce dernier avec un RustFS jetable : envoi signé, contenu substitué, type déguisé, mauvaise longueur, finalisations simultanées, isolation et nettoyage. Un Compose local jetable a importé un fichier de 12 Mio par son adresse publique et conservé l'asset après redémarrage du serveur.

## Limites et suites

- Pas de multipart : un envoi interrompu recommence. La reprise sans recalcul concerne les sorties des workers (RH-14).
- L'accès depuis un PC distant à travers un reverse proxy TLS n'est pas essayé.
- Aucune analyse du média : ni dimensions, ni durée, et les premiers octets ne prouvent pas que le fichier est valide.
- La finalisation relit tout le fichier pendant la requête. Le délai d'un proxy doit le permettre.
- Pas de quota par application ni d'alerte de capacité disque.
- Un arrêt du serveur pendant une finalisation peut laisser une copie orpheline sous `assets/`.
