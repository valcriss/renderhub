# RH-19 — exécution des jobs et reprise locale

État : terminé, avec le moteur de test. Aucun moteur réel n'est intégré : l'agent normal ne prend aucun job.

## Réalisation du 17 décembre 2026

- L'agent réserve un job à la fois, télécharge et vérifie ses entrées, exécute, envoie les sorties puis termine la tentative.
- `workspace/<jobId>/<attemptId>/` conserve la demande, le jeton de bail chiffré par DPAPI, les entrées et les sorties. Il est supprimé quand le serveur a accepté le résultat ou refusé la tentative.
- Une fois le calcul fini, la liste des sorties est écrite sur disque : après une coupure ou un redémarrage, seul le transfert reprend.
- Un calcul interrompu par l'arrêt de l'agent est déclaré perdu et le job est réessayé.
- Le bail est renouvelé toutes les 15 s. Annulation ou refus arrêtent le travail ; le résultat refusé est supprimé.
- Le délai maximal de l'opération est appliqué par l'agent (`EXECUTION_TIMEOUT`).
- Un envoi refusé 10 fois pour une autre raison que le réseau échoue en `TRANSFER_ERROR`. Les coupures réseau ne comptent pas.

Ajouts au contrat : route des entrées, `timeoutSeconds` dans la réservation, `localAttempt` précisé. Le serveur clôt sans attendre la grâce une tentative échue que l'agent ne connaît pas (réponse de réservation perdue).

## Moteur de test

La fonctionnalité Cargo `mock-provider` ajoute un moteur déterministe (`mock.render`). Elle n'est jamais activée dans une version publiée. RH-23 le complétera.

## Vérification

`npm run check`, `npm run test:db` et `npm run check:agent` réussissent.

`npm run test:agent-e2e` (Windows et Docker) lance un serveur jetable et l'agent réel : entrée téléchargée, sortie de 70 Mio en parties, annulation, échec réessayé, serveur arrêté pendant le calcul, agent tué pendant le transfert puis pendant le calcul. Le calcul n'a lieu qu'une fois dans les deux reprises, et aucun secret ne reste en clair.

## Limites et suites

- Aucun moteur réel, donc aucune gestion de processus, de GPU ni de VRAM (RH-22, RH-24).
- Ni contrôle de l'espace disque ni seuils de ressources (RH-20).
- Le hachage et les écritures de gros fichiers occupent le fil réseau : les battements attendent pendant ce temps. Non mesuré au-delà de 70 Mio.
- Chaque partie de 64 Mio est chargée en mémoire avant envoi.
- Les liens d'entrée expirent après 15 min : un téléchargement commencé après ce délai en redemande.
- La coupure réseau longue (au-delà de la grâce de 30 min), la veille et la session verrouillée ne sont pas essayées.
