# RH-43 — assets et applications

État : **terminé** le 22 décembre 2026. Les autorisations OAuth ont été ajoutées par [RH-06](80-rh-06-validation.md) (voir la fin du document). Les constats ci-dessous datent de la première livraison. AC-12 à AC-14 portent sur OAuth ou l'isolation entre clients : ces écrans n'ajoutent rien à OAuth, et AC-23 reste partiel.

## Écrans

- **Assets** : fichiers de toutes les applications, filtres par application, type, état et nom, pagination ; aperçu image/audio/vidéo, téléchargement, import dans une application choisie, suppression avec confirmation. Un fichier cité par un job est signalé et ne peut pas être supprimé.
- **Applications** : création, renommage, désactivation ; clés API (créées et affichées une seule fois, dernière utilisation, révocation) ; webhook (adresse, activation, changements d'état, secret affiché une seule fois et renouvelable, suppression) ; vingt derniers envois et renvoi.

L'application interne du Playground est signalée ; elle n'a ni clé ni webhook à l'écran.

## API

L'administrateur voit l'ensemble (décision P08).

- `GET /api/v1/admin/assets` : liste paginée et filtrée.
- `POST /api/v1/admin/assets` : import dans une application, 64 Mio au plus, mêmes contrôles que pour un client ; refusé si l'application est désactivée.
- `GET /api/v1/admin/assets/{assetId}/download` : lien de 5 min sur un fichier prêt ; sa création est journalisée.
- `DELETE /api/v1/admin/assets/{assetId}` : mêmes règles que la suppression par un client ; journalisée dans la même transaction.

Les routes des applications, clés et webhooks existaient.

## Vérification

- `npm run check` (42 tests) et `npm run test:db` (114 tests) : filtres, pagination, import, aperçu, fichier d'un job protégé, suppression unique et journalisée, refus sans session ou sans CSRF.
- Essai manuel dans un navigateur, pile Compose locale, données fictives : application créée, clé créée puis révoquée, webhook enregistré avec secret affiché, fichier importé, aperçu, suppression, largeur mobile.

## Limites

- Aucune autorisation OAuth (RH-06).
- Non essayés à l'écran : téléchargement, aperçus audio et vidéo, renouvellement du secret, suppression du webhook, liste et renvoi d'envois (aucun envoi pendant l'essai).
- Un fichier de plus de 64 Mio s'importe par l'API cliente.
- Pas de test automatique de l'interface dans un navigateur.

Mise à jour du 20 décembre 2026 : le consentement, la liste et la révocation des accès OAuth sont ajoutés par [RH-06](80-rh-06-validation.md).
