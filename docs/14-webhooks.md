# Webhooks

Implémentation : [RH-36](59-rh-36-validation.md). L'envoi est piloté par la base ; BullMQ ne sert qu'au déclenchement.

Chaque application configure un endpoint HTTPS et un secret propre, via administration. Notifications évènementielles pour job.completed, job.failed, job.cancelled (et éventuellement job.status_changed configuré). Polling REST demeure la solution de secours ; aucune donnée critique dépend du webhook.

## Payload et signature (proposition)
```json
{"eventId":"evt_123","type":"job.completed","occurredAt":"2026-12-17T10:00:00Z","jobId":"job_123","applicationId":"app_demo","status":"completed"}
```
Headers RH-Event-Id, RH-Timestamp (epoch seconds), RH-Signature: v1=<hex HMAC-SHA256(secret, timestamp + "." + rawBody)>. Le client vérifie en temps constant, contrôle fenêtre de replay et déduplique eventId. Retour 2xx confirme traitement. Pas de secret, prompt ou URL signée durable dans payload ; lire détails via REST.

## Livraison
Outbox transactionnelle avec changement d'état, envoi asynchrone Redis/BullMQ ; au moins une fois, ordre non garanti, eventId stable. Retry progressif configurable (10 essais proposés) puis dead-letter et état consultable ; relance admin. Journaliser code HTTP et temps sans stocker échappement de secrets. Timeout borné. Sécuriser contre SSRF : endpoint administrateur approuvé, TLS, validation DNS/IP à chaque accès, redirects désactivés, interdire loopback/metadata et IP privées par défaut ; si besoin d'un réseau interne, configuration allowlist explicite par admin et contrôle d'egress. Ne jamais transmettre de credentials à un redirect.
