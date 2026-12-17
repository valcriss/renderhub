# Gestion des jobs et FIFO

## Admission
Le client choisit l'opération et sa version (ou défaut), fournit paramètres et IDs d'assets. Le serveur authentifie, vérifie propriété et disponibilité READY, valide le JSON Schema et les limites, résout une version immuable, crée un job et sa séquence d'arrivée dans une transaction. Réponse 202 avec ID, même si worker éteint. Opération inconnue/désactivée ou entrée invalide = erreur, non un job bloqué.

## Ordonnancement
La FIFO est globale. Une seule tâche à la fois par worker, CPU compris. Les jobs peuvent être en parallèle sur des workers différents, sans promesse d'ordre d'achèvement. Baseline P01 : le plus ancien job éligible dans le temps est examiné ; si aucun worker disponible ne possède ses capacités, la file est bloquée en tête et l'UI explique pourquoi. Pas de saut automatique ni priorité manuelle sans validation ultérieure. Les tâches en délai de retry ne sont pas prêtes ; à expiration du délai, elles réintègrent la file selon une nouvelle séquence (proposition). Pause globale/worker interdit les nouvelles réservations sans annuler implicitement une tâche active.

Compatibilité : version exacte du produit, provider et modèles installés/vérifiés, opération supportée, état prêt, plage horaire, seuils locaux, pas de job actif, conformité du profil matériel. Disponibilité non requise à la soumission. L'exécuteur ElevenLabs facultatif suit les mêmes principes.

## États publics
| État | Définition |
|---|---|
| queued | En attente de réservation, motif de blocage/position disponibles |
| assigned | Bail accordé, préparation |
| running | Calcul en cours |
| uploading | Transfert résultat |
| recovering | Connexion perdue, période de grâce ou réconciliation |
| retrying | Retentative programmée |
| completed | Sorties READY confirmées atomiquement |
| failed | Erreur terminale |
| cancelled | Annulation terminale |

```mermaid
stateDiagram-v2
 [*] --> queued
 queued --> assigned
 assigned --> running
 running --> uploading
 uploading --> completed
 assigned --> recovering
 running --> recovering
 uploading --> recovering
 recovering --> assigned
 recovering --> running
 recovering --> uploading
 recovering --> retrying
 assigned --> retrying
 running --> retrying
 uploading --> retrying
 retrying --> queued
 running --> failed
 uploading --> failed
 assigned --> failed
 retrying --> failed
 queued --> cancelled
 assigned --> cancelled
 running --> cancelled
 uploading --> cancelled
 recovering --> cancelled
 retrying --> cancelled
```

## Annulation / reprise
Une annulation en file est immédiate ; en cours, flag durable cancelRequested + notification et arrêt coopératif/provider. Le résultat tardif de l'ancienne tentative est refusé. Ne jamais considérer l'annulation comme confirmée uniquement par émission WSS. Après timeout/fencing, terminer en cancelled même si le calcul local doit encore être arrêté. Retry explicite d'un terminal = nouveau job avec retryOf et nouveau placement. Le retry automatique est borné et conserve ID métier, nouvelle tentative. Ne pas relancer une demande volontairement annulée.

## Progression
Pour chaque job, progression 0..100 ou null si le provider est opaque, phase et horodatage. Percentages monotones sur une tentative ; nouveau retry remet à zéro avec numéro de tentative. 100 seulement après finalisation des outputs. Position de file indicative, non ETA. Les durées restantes sont estimatives ; ne pas inventer.

## Concurrence et cohérence
Réservation atomique avec lease/attemptId, fencing des anciens workers, heartbeat renouvelant le bail, tentative journalisée. Réconciliation DB/outbox/BullMQ ; après crash serveur, réémettre notifications, ne pas recréer le job. Commit résultats vérifie tentative et checksum ; réponse de fin idempotente. Une réservation n'implique pas que le calcul aura lieu.
