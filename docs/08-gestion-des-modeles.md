# Gestion des modèles IA

## Préinstallation obligatoire
L'administrateur choisit au préalable les modèles/revisions à déployer sur chaque worker. Aucune soumission de job ne déclenche de téléchargement. Les modèles absents ne sont pas considérés installés ; un job peut rester en attente, motif affiché. Déploiement distinct, avec progression, intégrité, dépendances, tests de chargement, erreur et relance. Retrait depuis console uniquement, jamais effacement automatique des modèles. Ne pas retirer pendant un job actif.

## Catalogue et métadonnées
Identifiant, provider(s), version exacte, origine URL approuvée, liste des fichiers/chemins relatifs, taille, SHA-256, quantification, dépendances (VAE/text encoder/custom nodes), licence et preuve de droit d'usage/redistribution, VRAM/RAM/disque indicatifs, profils validés, statut draft/approved/deprecated. Secrets de téléchargement protégés côté serveur et transmis au worker seulement lorsque nécessaire.

## Candidats au catalogue initial
| Fonction | Candidat | Réserve |
|---|---|---|
| Image | SDXL et éventuels checkpoints adaptés | Licence/latence à vérifier |
| Image | FLUX Schnell quantifié | Quantification et dépendances à vérifier |
| Vidéo | Wan 2.2 TI2V 5B | Offloading et RAM, 480p/720p à mesurer |
| Vidéo | LTX-Video 2B | Workflow et variante exacte à tester |
| Vidéo | FramePack | Intégration ComfyUI/custom nodes et licence à vérifier |
| Upscale/interpolation | Real-ESRGAN / RIFE | Qualité, versions, compatibilité à mesurer |
| Voix | Kokoro, Chatterbox Multilingual et voix autorisées | Français et licence poids/voix |
| Transcription | Whisper (variante à sélectionner) | Qualité française, VRAM et horodatage |

Ces candidats ne sont pas des artefacts préinstallés ou des benchmarks certifiés. Les trois modèles vidéo sont le choix validé, leur publication nécessite la Phase 0. RTX 4070 Laptop 8 Go, RAM inconnue : ne pas annoncer un profil matériel garanti. Les modèles volumineux nécessitent espace disque et marge de RAM.

## Sécurité
Utiliser formats de poids sûrs quand disponibles ; modèles sérialisés exécutables, custom nodes et dépôts Python exigent revue renforcée. Vérification SHA-256 n'établit pas à elle seule une provenance de confiance. Restreindre les sources, refuser traversées de chemin/symlinks hors workspace, limiter tailles. Pas de téléchargement aux URLs fournies par les applications clientes.
