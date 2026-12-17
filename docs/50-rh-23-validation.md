# RH-23 — moteur de test

État : terminé. Ce moteur ne produit aucun média réel et reste interdit en production.

## Réalisation du 17 décembre 2026

| Opération | Sortie |
|---|---|
| `mock.render@1.0.0` | PNG valide d'un pixel, complété à la taille demandée |
| `mock.audio@1.0.0` | WAV PCM valide |
| `mock.video@1.0.0` | en-tête MP4 seul, **non lisible** |

Paramètres : `durationMs`, `sizeBytes`, `fault`. Les mêmes paramètres et entrées donnent les mêmes octets.

| `fault` | Effet |
|---|---|
| `crash` | `PROVIDER_CRASH`, réessayé |
| `oom` | `RESOURCE_EXHAUSTED`, réessayé |
| `unavailable` | moteur perdu en cours de calcul, `PROVIDER_UNAVAILABLE`, réessayé |
| `invalid` | `VALIDATION_ERROR`, définitif |
| `hang` | ne finit jamais : seuls l'annulation ou le délai l'arrêtent |

Les coupures de réseau et d'envoi ne sont pas simulées par le moteur : `npm run test:agent-e2e` les provoque réellement, en arrêtant le serveur, le stockage ou l'agent.

## Interdiction en production

- L'agent : la compilation en release avec `mock-provider` échoue. Une version de test s'annonce `(test engine)`.
- Le serveur : l'import et la publication d'une opération, d'un provider ou d'un modèle `mock` sont refusés, sauf avec `ALLOW_TEST_PROVIDER=true`, absent par défaut.

## Vérification

`npm run check`, `npm run test:db`, `npm run check:agent` (qui teste maintenant aussi le moteur) et `npm run test:agent-e2e` réussissent. La compilation release avec `mock-provider` a été essayée et refusée.

- AC-07 : job soumis agent arrêté, rejeu avec la même clé sans doublon, exécution à son retour.
- AC-10 : transfert interrompu puis repris sans recalcul ; le refus d'une ancienne tentative est couvert par les tests de base.
- AC-11 : annulation, erreurs classées ; les bornes de réessai sont couvertes par les tests de base.

## Limites

- `hang` et le dépassement de délai ne sont pas rejoués de bout en bout.
- Le moteur annonce ses opérations sans attendre qu'un provider soit installé.
- Une opération `mock` déjà publiée avant ce ticket n'est pas désactivée.
