# Console d'administration et Playground

État : connexion, navigation et tableau de bord sont en place ([RH-39](60-rh-39-validation.md)) ; la file et l’historique aussi ([RH-40](61-rh-40-validation.md)) ; les workers et le catalogue aussi ([RH-41](62-rh-41-validation.md)) ; les opérations et le Playground aussi ([RH-42](63-rh-42-validation.md), sans les profils, qui attendent RH-28) ; les assets et les applications aussi ([RH-43](64-rh-43-validation.md), les accès OAuth et leur consentement sont ajoutés par [RH-06](80-rh-06-validation.md)) ; les journaux et l’audit aussi ([RH-44](65-rh-44-validation.md)).

## Principes UI
Console technique claire, originale et desktop-first, responsive. Navigation latérale avec icônes, barre d'état, contenu principal. Status explicites textuels et couleurs accessibles, données temps réel avec indicateur de dernière mise à jour, pas de graphiques décoratifs, navigation clavier et contrastes. Français par défaut proposé. Les maquettes décrivent l'organisation, pas des copies d'un produit existant.

| Écran | Contenu / actions | États et contrôles |
|---|---|---|
| Connexion | Email, mot de passe, logout/session | Erreur neutre, rate limit |
| Dashboard | Workers prêts/occupés/hors ligne, jobs, activité, stockage, blocage FIFO | Rafraîchissement, lien détails, déconnexion WS |
| File d'attente | Liste ordonnée, filtres, pause/reprise globale, annulation | Motif blocage en tête, position indicative, pas de priorité MVP |
| Historique | Détail job, inputs/outputs, version, tentatives, erreur, relance | Retry crée nouveau job, preview assets |
| Workers | Capacités, métriques, config desired/actual, enrollment/revoke, pause, calendrier, update | Online ≠ ready ; mismatch ; installation ; version |
| Providers | Catalogue, manifestes, versions, déploiement, tests, erreurs | Draft/published, intégrité, dépendances |
| Modèles | Références, provenance/licences, tailles, installation préalable, suppression | Occupation disque, modèle manquant |
| Opérations | Créer/import workflow, mapping, JSON Schema, assets, test, publication | Version immuable, dépendance non satisfaite |
| Voix | Profils, langue, référence, consentement, sample audio | Isolation, pas de clonage non autorisé |
| Rendu | Profils preview/standard/HQ, encodeur, parallélisme interne, benchmark | Limites et résultat mesuré |
| Assets | Catalogue, recherche/filtres, aperçu, import/download, suppression | READY/staging/tombstone, références protégées |
| Applications | CRUD, clés affichées une fois, OAuth grants, webhooks/deliveries | Révocation, dernière utilisation |
| Versions | Artefacts signés, déploiement vers worker(s), progression, rollback | Différence version bloque nouvelles tâches |
| Journaux | Filtres niveau/job/attempt/worker, export redigé | Rotation configurable, accès admin |
| Paramètres | Configuration globale, seuils, timeouts, accès | Validation et audit |
| Documentation | Swagger/OpenAPI, guide MCP, exemples | Pas de secret généré |
| Playground | Sélection opération et version, formulaire dynamique/schema, picker asset, soumission, suivi, résultats | Validation formulaire et serveur, erreurs, statut hors ligne, même FIFO |

## Parcours administrateur
Installation initiale -> créer application -> installer agent MSI -> lier token -> choisir providers/modèles -> vérifier installation -> publier opérations testées -> Playground -> créer clé ou consentement OAuth -> surveiller résultats. Toutes actions sensibles demandent une confirmation explicite ; ne pas afficher de succès avant retour serveur.

## Playground
Formulaire construit à partir des entrées JSON Schema avec enums, bornes, defaults, required, asset picker filtré selon MIME/ownership ; éditeur JSON pour objets complexes et erreurs pointer. Choix d'une application dédiée interne ou autorisée par admin (P08). Job manuellement soumis suit mêmes limites et états. Résultat preview/téléchargement/réutilisation ID ; annulation/régénération via nouveau job. Aucun bypass du catalogue.

## Agent desktop
Tray : connecté/hors ligne, capable ou non, tâche en cours, progression, GPU/VRAM/RAM/disque/température, accès aux logs locaux, association initiale, pause et arrêt d'urgence. Fermer fenêtre ne quitte pas l'agent. Configuration fonctionnelle uniquement serveur. Distinguer « suspendre nouvelles tâches » et « annuler la tâche actuelle ».
