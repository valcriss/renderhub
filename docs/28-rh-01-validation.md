# RH-01 — validation du socle initial

État : en cours. Les répertoires npm et Rust, la configuration TypeScript stricte, la version produit commune et les premiers contrôles automatisés sont présents. Les applications restent des squelettes sans serveur ni interface fonctionnelle.

## Vérification du 17 décembre 2026

- `npm run check` : réussi. TypeScript strict sur serveur, MCP et contrats. Cinq tests Node réussis.
- `cargo test --workspace` : compilation réussie, aucun test Rust défini à ce stade.
- `cargo fmt --all -- --check` : réussi.
- Contrats JSON Schema compilés par Ajv. La validation des exemples contre les schémas reste à ajouter.

## Limites

- Aucun prototype P0 matériel exécuté. Les validations Windows en session verrouillée, GPU, OAuth et licences restent à réaliser.
- Les critères AC-01 et AC-26 ne sont pas acquis. Docker Compose, distribution et provenance restent à implémenter dans leurs tickets dépendants.
- Le terminal ouvert avant la mise à jour du PATH utilisateur ne détecte pas encore `cargo`. L'exécutable installé dans `%USERPROFILE%\.cargo\bin` fonctionne.
