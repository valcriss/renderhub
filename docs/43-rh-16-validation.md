# RH-16 — enrôlement, identité et révocation des workers

État : terminé côté serveur. L'agent qui consommera le jeton relève de RH-17.

## Réalisation du 17 décembre 2026

| Route sous `/api/v1` | Effet |
|---|---|
| `POST /admin/workers` | Déclare un worker par son libellé |
| `POST /admin/workers/{workerId}/enrollment` | Jeton à usage unique, 15 min par défaut, 1 min à 1 h |
| `POST /worker/enroll` | Consomme le jeton et rend le credential individuel |
| `DELETE /admin/workers/{workerId}/credential` | Révoque le credential et les jetons en attente |
| `GET /admin/workers` | Workers, version, système et date d'enrôlement |

- Jeton et credential ne sont rendus qu'une fois. La base n'en garde que l'empreinte SHA-256.
- Un nouveau jeton remplace le précédent non utilisé. Jeton inconnu, utilisé, expiré ou remplacé : même réponse 401.
- Un worker a au plus un credential actif, garanti par un index. Un nouvel enrôlement révoque l'ancien.
- La révocation et le réenrôlement terminent la tentative en cours comme perdue (le job est réessayé selon [RH-10](39-rh-10-validation.md)) et rendent le worker indisponible.
- Le préfixe `rhw_` distingue le credential des clés API. Aucun n'est accepté à la place de l'autre.
- `/worker/enroll` est limité à 10 essais par adresse sur 15 minutes.
- Migration `20261217234500_worker_identity`.

Ajouts au contrat : création d'un worker et révocation, absentes jusqu'ici.

## Vérification

`npm run check` et `npm run test:db` réussissent : rejeu, expiration, remplacement, enrôlements simultanés, révocation avec tentative en cours, séparation des audiences et absence des secrets dans la base et les journaux. Un Compose local jetable a enrôlé puis révoqué un worker.

## Limites et suites

- La garde du credential worker existe, mais aucune route ne l'utilise en production avant RH-18.
- Le stockage du credential côté Windows relève de RH-17.
- Le protocole exige HTTPS, assuré par le reverse proxy.
- L'inventaire envoyé à l'enrôlement est accepté mais pas conservé.
- Le credential n'expire pas. La rotation passe par un nouvel enrôlement.
- Un worker ne peut pas être supprimé ni renommé.
