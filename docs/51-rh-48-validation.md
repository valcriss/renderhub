# RH-48 — intégration continue et packaging

État : terminé. Les deux workflows ont réussi au premier passage, sur le commit `9f122f9` : [CI](https://github.com/valcriss/renderhub/actions/runs/50155888916) et [CodeQL](https://github.com/valcriss/renderhub/actions/runs/50155888972). Le MSI y a été construit, installé puis désinstallé sur une machine jetable.

## Contenu

| Workflow | Machine | Étapes |
|---|---|---|
| `ci.yml`, serveur | Ubuntu 24.04 | typage, lint, tests, `npm audit`, tests PostgreSQL/Redis/S3, construction de l'image et scénario Compose |
| `ci.yml`, agent | Windows Server 2025 | format, clippy, tests avec et sans moteur de test, environnement Python, licences des crates, `cargo audit`, MSI construit, installé puis désinstallé |
| `codeql.yml` | Ubuntu 24.04 | analyse TypeScript et Rust, à chaque envoi et chaque lundi |

Aucun runner personnel ni GPU. Rien n'est publié : ni image, ni MSI, ni artefact. Les actions sont épinglées par commit, Rust par `rust-toolchain.toml` (1.100.1), Node à 26.13.0, WiX à 5.0.2 (MS-RL, outil de construction ; les versions suivantes ont d'autres conditions) et cargo-audit à 0.23.0.

`npm run test:compose-e2e` démarre la pile Compose et fait exécuter un job par un worker **simulé** qui suit le protocole : rejeu idempotent, envoi signé, refus d'un jeton de bail erroné, commit et lecture par le client.

Le MSI (`scripts/build-msi.ps1`) installe pour l'utilisateur courant, sans service ni droit administrateur.

## Essais locaux du 17 décembre 2026

- `npm run test:compose-e2e` réussit ; `npm run check` réussit sous Windows et dans un conteneur Linux.
- Licences : 125 crates permissives. `cargo audit` : aucune vulnérabilité connue.
- MSI construit et extrait sans installation (`msiexec /a`) ; l'exécutable extrait annonce `0.1.0`. `scripts/test-msi.ps1` n'a pas été exécuté sur ce PC, seulement sur la machine GitHub.

## Limites

- Le scénario avec l'agent réel (`npm run test:agent-e2e`) reste local : les machines Windows de GitHub ne lancent pas de conteneurs Linux.
- Le MSI n'est ni signé ni accompagné des notices tierces : il n'est pas distribuable (RH-45, RH-51). Il n'arrête pas un agent en cours à la désinstallation et ne configure pas le démarrage automatique.
- La dépendance au runtime Visual C++ sur un PC vierge n'est pas vérifiée.
- Les couches de l'image serveur ne sont pas analysées.
