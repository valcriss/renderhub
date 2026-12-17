# RH-11 — baux, fencing et reprise

État : terminé côté serveur, avec des workers simulés. La coupure réelle d'un agent reste à essayer (RH-18, RH-19).

## Réalisation du 17 décembre 2026

- Le bail dure 60 s et `reportAttempt` le renouvelle.
- Bail échu : le job passe en `recovering`. La tentative reste active, donc le worker ne reçoit rien d'autre et personne ne reprend le job.
- Retour dans les 30 minutes de grâce : le worker reprend la même tentative à sa phase réelle.
- Grâce écoulée : la tentative expire avec `LEASE_EXPIRED`, puis le job est réessayé, échoué après trois tentatives, ou annulé si l'annulation était demandée.
- Fencing : une tentative terminée ou hors grâce refuse tout compte rendu, même avant le passage du balayage.
- Le serveur balaie toutes les 15 s les baux échus et les nouveaux essais arrivés à échéance. La limite notée dans [RH-10](39-rh-10-validation.md) sur `retrying` est levée.
- Migration `20261217230000_recovering_assigned` : ajout de la transition `recovering` vers `assigned`, pour un worker coupé pendant la préparation. Le diagramme de [gestion des jobs](05-gestion-des-jobs.md) est complété.

## Vérification

`npm run check` et `npm run test:db` réussissent. La perte réseau est simulée en reculant la date du bail. Sur un Compose local jetable, le serveur a démarré, tourné plus de deux périodes de balayage sans erreur, puis s'est arrêté proprement.

## Limites et suites

- AC-10 n'est couvert que pour le fencing. La reprise d'envoi et le commit unique des sorties relèvent de RH-14, qui devra passer par la même vérification de tentative.
- AC-09 demande le WSS et la synchronisation REST (RH-18). Aucune route worker n'expose encore le renouvellement.
- Un worker redémarré qui a perdu son jeton garde sa tentative jusqu'à la fin de la grâce. La synchronisation de RH-18 devra la libérer.
- Après une panne du serveur plus longue que la grâce, les tentatives expirent au premier balayage.
- Les durées (60 s, 30 min, 15 s) sont des constantes, pas encore configurables, et la grâce ne tient pas compte du `timeoutSeconds` de l'opération.
- Le serveur n'impose pas `timeoutSeconds` : un worker qui renouvelle son bail peut durer sans limite.
