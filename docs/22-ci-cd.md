# CI/CD et distribution

## Pull Requests
GitHub Actions sur runners standards : lint/format TS et Rust, typecheck, unit, intégration Docker Compose, E2E mock, vérification schémas/exemples et liens, compilation serveur Linux et agent Windows x64, scans secrets/dépendances/images. Pas de runner GPU personnel. Branch protection proposée : checks requis, revue et définition de done, ne pas exécuter des contributions non fiables avec secrets.

## Releases
Tag Git SemVer 1.2.3, sans v. Pipeline vérifie cohérence de version pour serveur/UI/MCP/agent, tests green, preuve manuelle des opérations annoncées. Build immuable images Docker, publier GHCR tag exact, pas d'usage obligatoire de latest ; GitHub Releases MSI Windows x64, manifest digest/signature, release notes, SBOM/notices tiers proposés. Signatures vérifiables par updater, clés protégées, droits CI minimaux. Pas de dépôt créé/publication effectuée par ce cahier des charges.

## Versionnement
Les contrats API/JSON, providers, modèles et opérations sont versionnés indépendamment de la version produit. Agent version différente : contrôle/mise à jour seulement. Les données existantes survivent aux migrations documentées, tester upgrades. Rollback produit et dépendances explicitement documentés.

## Licence
Code original Apache-2.0 ; future racine LICENSE et notices appropriées. Examiner licences Remotion, FFmpeg (configuration), models, voix et dépendances. Aucun poids ou binaire tiers redistribué sans droit vérifié ; manifestes peuvent référencer les sources officielles avec intégrité et conditions. Gate de release licence.
