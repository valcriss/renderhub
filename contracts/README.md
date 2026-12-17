# Contrats de référence MVP

Baseline proposée, JSON Schema Draft 2020-12 et OpenAPI 3.1. Le serveur applique en plus les règles de propriété, dépendances, limites et validation sémantique. Les schémas sont structurellement complets pour les exemples ; les routes admin de lecture sont un inventaire de surface et leurs schemas/CRUD sont à compléter au fur et à mesure des tickets. L'OpenAPI n'est pas une API déployée.

- openapi.json : surface client, worker, admin principale.
- job-submit/job-status : demandes et suivi.
- operation, provider-manifest, model-manifest : catalogue.
- asset, problem : métadonnées et erreurs.
- worker-event, webhook-event : événements.
- composition : description Remotion ; règles sémantiques doc 11 (durée/transition, références, limites) en plus de la validation JSON.
- worker-protocol.md : messages et réconciliation.

Aucune URL exemple, identifiant ou hash fictif ne doit être utilisé en production. Les manifests brouillons exigent revue et preuves de compatibilité avant publication.
