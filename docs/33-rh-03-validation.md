# RH-03 — modèle de données et outbox

État : terminé. La base porte les invariants des jobs, tentatives et assets. Aucune route ni aucun ordonnanceur ne les utilise encore.

## Réalisation du 17 décembre 2026

La migration `20261217120000_jobs_model` ajoute les applications, workers, opérations et versions, jobs, tentatives, assets, entrées, sorties et événements d'outbox.

Invariants imposés par PostgreSQL :

- Le numéro FIFO est attribué par la base, à la création et à chaque retour en `queued`. Un verrou de transaction empêche qu'un numéro plus grand soit visible avant un plus petit.
- Clé d'idempotence unique par application, accompagnée de l'empreinte de la demande.
- Une seule tentative active par job et par worker, une seule tentative réussie par job. Une tentative terminée n'est plus modifiable.
- Un job terminal ne change plus d'état. La demande d'un job est immuable.
- Clés étrangères composites : un job ne peut ni lire ni produire un asset d'une autre application.
- Entrées et sorties limitées aux assets `ready`. Contenu immuable après `staging`. Suppression refusée tant qu'un job ouvert utilise l'asset.
- Sorties validées uniquement pour la tentative réussie d'un job `completed`.
- Une version d'opération publiée est immuable.

`addOutboxEvent` écrit l'événement dans la transaction du job. `dispatchOutbox` le publie au moins une fois, avec `SKIP LOCKED` et un délai croissant après échec. Seul le nom de l'erreur est conservé.

## Vérification

`npm run test:db` démarre un PostgreSQL jetable avec l'image de `compose.yaml`, applique les migrations, contrôle l'absence d'écart avec le schéma Prisma et exécute dix tests. Docker est requis. Résultat : réussi sous Docker Desktop. `npm run check` n'inclut pas ces tests.

## Limites et suites

- La création des jobs est sérialisée : une transaction d'admission doit rester courte.
- La sélection FIFO et les motifs de blocage relèvent de RH-09. Les transitions entre états non terminaux relèvent de RH-10.
- `dispatchOutbox` n'est pas encore appelé par le serveur. Le branchement BullMQ et la réconciliation relèvent de RH-12.
- La base n'impose pas qu'un nouveau job ou qu'une version par défaut désigne une version `published`. Cette règle relève de RH-07, qui doit aussi traiter les essais de brouillons par l'administrateur.
- Les tables d'uploads, de clés API, de sessions, d'enrollment et de livraisons de webhooks arrivent avec leurs tickets.
- AC-07, AC-08 et AC-10 ne sont pas acquis : seuls leurs invariants de base de données sont couverts.
