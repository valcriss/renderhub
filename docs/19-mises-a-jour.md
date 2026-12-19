# Versions et mises à jour

Version unique serveur/web/MCP/agent. Tags SemVer sans préfixe v. Agent différent de version peut se connecter au canal minimal de contrôle/update, mais ne reçoit aucun job neuf. Les logiciels tiers, opérations, modèles et contrats JSON ont leur propre version.

## Déploiement d'agent
1. GitHub Release publie MSI/binaire, manifest de release et signature/empreinte. Trust root embarquée, pas uniquement hash provenant d'une même source non authentifiée.
2. Admin choisit worker(s), cible = version exacte serveur. Si offline, action pendante.
3. Agent met en drain : tâche courante termine, aucun nouveau claim.
4. Télécharge vers staging, vérifie signature, hash, version et plateforme.
5. Processus updater séparé dans la session utilisateur, arrêt agent, sauvegarde binaire/config/schema, mise à jour et redémarrage.
6. Health check réel (agent vivant, connexion, version attendue, état local intact).
7. Commit ou restauration de l'ancien binaire/config compatible. Si nouvelle version du serveur et rollback ancien agent : état version_mismatch, pas de job ; admin est alerté.
8. Historique déploiement, logs et reprise après nouvelle ouverture de session si arrêt en cours.

MSI initial peut requérir consentement OS ; prototype doit démontrer qu'une mise à jour de l'agent peut s'effectuer sans privilège permanent ou demander une intervention explicite si requise. Pas de service Windows. Canal update minimal stable, pas de compatibilité job multiversion.

Prototype et essais : [SP-13](66-sp-13-mise-a-jour.md). Réalisation et limites : [RH-45](67-rh-45-validation.md) et [RH-46](68-rh-46-validation.md). Au MVP, la version signée est importée dans la console par l'administrateur, sans GitHub Release.

## Mise à jour serveur
Admin sauvegarde externe cohérente, suspend ou draine les workers, met à jour images taggées, exécute migrations Prisma, vérifie health, déploie agents, puis rouvre file. Jamais de migration destructrice sans plan de restauration. Rollback serveur parfois nécessite restauration DB, documenter.
