# RH-01 — validation du socle initial

État : socle RH-01 terminé. Les répertoires npm et Rust, la configuration TypeScript stricte, la version produit commune et les contrôles automatisés sont présents. Les applications restent des squelettes sans serveur ni interface fonctionnelle.

## Vérification du 17 décembre 2026

- `npm run check` : réussi. TypeScript strict sur serveur, MCP et contrats, ESLint et six tests Node réussis.
- `cargo test --workspace` : compilation réussie, aucun test Rust défini à ce stade.
- `cargo fmt --all -- --check` : réussi.
- `cargo clippy --workspace --all-targets -- -D warnings` : réussi.
- Contrats JSON Schema compilés par Ajv. Les onze exemples sont validés contre leur schéma correspondant.

## Limites

- Aucun prototype P0 matériel exécuté. Les validations Windows en session verrouillée, GPU, OAuth et licences restent à réaliser.
- Les critères globaux AC-01 et AC-26 ne sont pas acquis. Docker Compose, distribution et provenance restent à implémenter dans leurs tickets dépendants.
- Le terminal ouvert avant la mise à jour du PATH utilisateur ne détecte pas encore `cargo`. L'exécutable installé dans `%USERPROFILE%\.cargo\bin` fonctionne.
