# Instructions aux agents de développement

## Objectif
Implémenter RenderHub conformément aux spécifications de ce dépôt, en priorité pour le premier cas d'usage ContentShip / Le Budget, sans couplage métier.

## Source de vérité
- `docs/00-decisions.md` arbitre les anciens échanges, notamment Windows en session utilisateur (pas de service), FIFO stricte, stockage permanent, authentification OAuth intégrée et Windows seul pour le MVP.
- `docs/02-perimetre-mvp.md` détermine les limites. Aucun ajout de fonctionnalité hors MVP sans décision explicite.
- Les contrats machine sont une baseline à faire évoluer en synchronisation avec les spécifications et les tests. Les exemples sont fictifs, jamais des secrets.
- Les détails marqués « proposition » sont des choix révisables ; ne pas convertir une hypothèse en fait. Consigner les ADR et faire valider les arbitrages bloquants.

## Mode de travail
1. Commencer par les tickets P0 de faisabilité ; documenter les preuves et limites. Ne pas annoncer une compatibilité non testée.
2. Prendre un ticket dont les dépendances sont terminées, écrire les tests et livrer une PR avec critères d'acceptation, migration éventuelle, documentation, tests exécutés et risques.
3. Garder serveur, web, MCP et agent au même numéro de version. Les modèles, contrats et opérations ont leur propre révision.
4. TypeScript strict côté serveur, Rust côté agent. Ne pas introduire de service Windows, Sentry, dépendance cloud obligatoire ou parallélisme local de jobs.
5. Les données de jobs, leurs tentatives et les autorisations sont persistées dans PostgreSQL ; Redis/BullMQ n'est jamais la seule source de vérité.
6. Aucun workflow ni code exécutable fourni par un client. Catalogue administrateur approuvé, validation des paramètres, aucune commande shell interpolée depuis un prompt.
7. Toujours contrôler la propriété d'un job/asset côté serveur. Les clients MCP ne reçoivent jamais les droits administrateur. Séparer tokens agent, API, OAuth et session web.
8. Ne pas stocker de secret en clair dans le dépôt, les logs, les tests ou les manifests. Hasher les API keys, protéger les refresh tokens et les identifiants locaux.
9. Les dépendances tierces et les poids exigent des versions, intégrité, provenance et revue de licence. Ne pas redistribuer sans autorisation.
10. Maintenir une matrice de tests déterministes sans GPU ; tests réels manuels sur Windows, avec traces mesurées. Ne pas utiliser un runner GPU personnel au MVP.
11. Les builds publiés doivent être signés/vérifiables, tags SemVer sans préfixe v. Ne jamais publier de release ni modifier la visibilité d'un repo sans demande appropriée.
12. Utiliser des exemples de budget fictifs. Respecter les droits sur les médias et le consentement au clonage vocal.

## Definition of done
Implémentation, tests unitaires/intégration/E2E concernés, contrats et docs à jour, pas de régression ou de secret exposé, critères vérifiés et résultat de validation écrit. Les tests qui nécessitent le PC utilisateur doivent rester explicitement « à exécuter » tant qu'ils ne l'ont pas été.

## Interface de la console
Avant de modifier une interface de `apps/web`, lire `node_modules/@valcriss/backoffice-ds-agent/dist/AGENTS.md` et les contrats des composants concernés. Les écarts admis et leurs raisons sont dans `docs/87-console-design-system.md`.
