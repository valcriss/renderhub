# RH-36 — webhooks signés et polling

État : terminé. Une application reçoit une notification signée quand un de ses jobs se termine. L'interrogation de `GET /api/v1/jobs/{id}` reste la solution de secours et ne dépend d'aucun webhook. L'écran d'administration (RH-43) n'existe pas encore : tout passe par l'API.

## Configuration (administrateur)

| Route sous `/api/v1/admin/applications/{id}/webhook` | Effet |
|---|---|
| `PUT` | `url`, `enabled`, `statusChanges`. À la création, rend le secret une seule fois (201) |
| `GET`, `DELETE` | Consulter sans le secret, ou supprimer (les envois en attente sont abandonnés) |
| `POST /secret` | Remplacer le secret |
| `GET /deliveries` | État des envois : essais, code HTTP, durée, erreur classée, prochain essai |
| `POST /deliveries/{id}/replay` | Renvoyer le même événement |

Chaque action est journalisée, sans le secret.

## Message

```json
{"eventId":"…","type":"job.completed","occurredAt":"2026-12-19T08:00:00.000Z","jobId":"…","applicationId":"…","status":"completed"}
```

En-têtes `rh-event-id`, `rh-timestamp` (secondes) et `rh-signature: v1=<HMAC-SHA256 hexadécimal de "timestamp.corps">`. Types envoyés : `job.completed`, `job.failed`, `job.cancelled`, et `job.status_changed` si demandé. Ni paramètres, ni prompt, ni lien signé : le détail se lit par l'API. Le message respecte `contracts/webhook-event.schema.json`.

Le corps et l'identifiant sont **fixes** d'un essai à l'autre et à la relance ; seuls l'horodatage et la signature changent, pour que la fenêtre de rejeu reste utile. [examples/verify-webhook.mjs](../examples/verify-webhook.mjs) montre la vérification : temps constant, fenêtre de 5 min, déduplication par `eventId`.

## Livraison

- L'envoi est écrit une fois par événement quand l'outbox le livre (identifiant unique) ; la base fait foi et l'envoyeur la lit toutes les secondes. Redis vidé ou serveur redémarré ne perdent rien.
- Au moins une fois, sans ordre garanti. Une réponse 2xx vaut réception. Dix essais, délais de 30 s doublés (±20 %), plafonnés à 6 h, soit environ 4 h au total, puis `dead`.
- Un essai dure au plus 10 s. Une redirection n'est pas suivie et compte comme échec. La réponse n'est lue que pour son statut.
- Cinq envois en parallèle au plus, réservés par `SKIP LOCKED`.
- Un webhook désactivé ou supprimé, ou une application désactivée, abandonne les envois (`disabled`).

## Sécurité

- **SSRF** : HTTPS public seulement. Toutes les adresses résolues doivent être publiques, sinon la connexion est refusée ; la vérification a lieu à la résolution utilisée par la connexion, ce qui ferme le rebinding DNS. Boucle locale, réseaux privés, CGNAT, formes IPv4 encapsulées dans IPv6 sont refusées ; les adresses de métadonnées et de liaison locale le restent même pour un hôte autorisé.
- **Exception explicite** : `WEBHOOK_ALLOWED_PRIVATE_HOSTS` (noms d'hôtes) autorise un réseau interne, en HTTP au besoin. C'est une décision de l'exploitant, non de l'API.
- **Secret** : chiffré en AES-256-GCM avec `SECRETS_ENCRYPTION_KEY` (32 octets en base64), lié à l'application, rendu une seule fois. Sans la clé, les webhooks sont désactivés (503) et le reste fonctionne. La clé se sauvegarde à part de la base ; la perdre oblige à renouveler les secrets.

## Déploiement

- Nouveaux réglages : `SECRETS_ENCRYPTION_KEY`, `WEBHOOK_ALLOWED_PRIVATE_HOSTS` (voir `.env.example`).
- **Changement de réseau** : le serveur rejoint un réseau `egress` non interne pour sortir. Les services de données restent sur le réseau interne. Filtrer la sortie au niveau de l'hôte reste possible et recommandé.
- Migration `20261219120000_webhooks`. Aucune dépendance ajoutée.

## Vérification

`npm run check` (33 tests, dont 5 nouveaux sur les adresses, la résolution, le chiffrement et l'exemple de vérification), `npm run test:db` (100 tests, dont 8 nouveaux avec un récepteur HTTP réel : secret, adresses refusées, envoi unique et conforme au schéma, essais, abandon, relance, redirection non suivie, délai, désactivation) et `npm run test:compose-e2e` (le serveur en conteneur envoie la fin d'un job à un récepteur du réseau, signature vérifiée, aucun secret dans les journaux) réussissent.

## Limites et suites

- Les événements antérieurs à la configuration ne sont pas envoyés.
- L'envoi vers un serveur HTTPS public réel, avec certificat et DNS réels, n'est pas essayé ; le récepteur des tests est en HTTP sur une adresse privée autorisée.
- Un destinataire lent occupe jusqu'à 10 s un des cinq envois : pas de partage équitable entre applications.
- Ni proxy sortant, ni purge des envois anciens, ni alerte à l'administrateur sur les envois abandonnés.
- La rotation du secret n'a pas de période de recouvrement : le destinataire doit suivre aussitôt.
