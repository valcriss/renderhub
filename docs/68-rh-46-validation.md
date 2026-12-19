# RH-46 — déploiement centralisé d'une version unique

État : réalisé et testé côté serveur et console. **Le ticket reste ouvert** tant que [RH-45](67-rh-45-validation.md), dont il dépend, n'est pas terminé. AC-22 et AC-23 ne sont pas déclarés couverts.

| Critère | Réalisation |
|---|---|
| Manifest de release | `release.json` signé, importé avec les deux programmes (RH-45) |
| Cible workers | sélection de plusieurs agents en retard, une mise à jour par worker ; un worker hors ligne la reçoit à son retour |
| Blocage d'une autre version | aucun job à un worker d'une autre version (RH-09) ni en cours de mise à jour (RH-45) |
| Alerte après retour arrière | bandeau du tableau de bord pour une mise à jour annulée ou échouée tant que le worker reste en retard |
| Version unique | seule la version du serveur est déployable ; une demande pour une version antérieure est abandonnée (`VERSION_SUPERSEDED`) |

## Essais

`npm run check` (48 tests) et `npm run test:db` (120) réussis. Dans le navigateur, sur une pile Compose jetable avec des workers et un historique fictifs : alerte affichée, mise à jour de deux workers demandée en une fois. La mise à jour et le retour arrière d'un agent réel sont ceux de RH-45 ; ils n'ont pas été rejoués.

## Limites

- L'alerte est affichée dans la console seulement : pas d'e-mail ni de webhook.
- L'agent voit la demande à sa synchronisation suivante, jusqu'à une minute plus tard.
- Pas de publication automatique des versions (GitHub Release).
