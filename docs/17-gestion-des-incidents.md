# Résilience et incidents

## Principes
La coupure du réseau n'est pas équivalente à une perte du calcul. L'agent durable conserve job/attempt, paramètres, outputs, état et logs jusqu'au commit confirmé. Un bail est renouvelé par communication authentifiée. En cas de perte de connexion, état recovering ; une période de grâce laisse le calcul continuer. Au retour, REST compare tentative et lease. Après expiration définitive, le serveur clôt la tentative, remet en file si recoverable et rejette toutes mutations tardives (fencing). L'ancien agent doit annuler ou jeter le résultat non canonique lorsque le bail est invalidé. Pas de calcul exactly-once garanti ; commit canonique au plus une fois.

| Incident | Traitement |
|---|---|
| Réseau coupé | Continuer calcul autorisé pendant grâce, stocker outputs localement ; pas de nouveau job |
| Reconnexion | Sync, reprendre transfert si tentative valide, renouveler URLs |
| Veille/arrêt/logoff | Réconciliation après réveil/reconnexion ; si calcul perdu, retry borné |
| Crash provider | Collecter logs, arrêter processus orphelins, recharger provider, retry |
| OOM VRAM | Libérer modèle, nouveau test, retry limité ; ne pas dégrader qualité silencieusement |
| Modèle absent/corrompu | Worker non compatible, admin répare via catalogue préalable ; pas de téléchargement à la demande |
| Paramètre invalide | Définitif, 422 à la soumission si détectable |
| Timeout job | Arrêt processus, classer erreur, retry selon politique |
| Erreur upload | Renouvellement ou reprise de parties, pas de recalcul |
| Disque plein | Dégrader état, bloquer tâches, journaliser ; ne pas effacer de médias métier |
| Annulation | Persistée, stop, aucun retry |
| API externe rate limit | Retry selon délai, respect facturation ; pas de bascule payante non consentie |
| Crash serveur/restart Redis | DB/outbox reconstruit file et tentatives ; resync workers, pas de doublon canonique |
| Limite attempts | État failed avec raison et historique |

## Paramètres proposés configurables
3 tentatives calcul, 10 tentatives transfert, 15 s heartbeat, 60 s detection déconnecté, 30 min grâce avant reassignment, backoff exponentiel jitter borné. Distinguer phase préparation/exécution/upload et timeout opération. Grace doit tenir compte de la durée max d'opération et de la capacité/disponibilité ; toute extension nécessite nouvelle décision documentée. Pas de réassignation concurrente avant fencing effectif côté serveur.

## Catégories d'erreur
VALIDATION_ERROR, PROVIDER_UNAVAILABLE, MODEL_MISSING, MODEL_INTEGRITY, RESOURCE_EXHAUSTED, PROVIDER_CRASH, EXECUTION_TIMEOUT, TRANSFER_ERROR, LEASE_EXPIRED, CANCELLED, EXTERNAL_RATE_LIMIT, EXTERNAL_AUTH, INTERNAL_ERROR. Exposer message redigé, retryable, attempt et requestId. Logs techniques admin séparés de l'erreur client. Journaux locaux persistent et uploads reprenables autant que la chaîne le permet ; pas de checkpoint GPU promis.
