# Gestion manuelle et planifiée des ressources

Implémentation : [RH-20](58-rh-20-validation.md).

Administration centralisée par worker : jours/plages horaires (zone IANA et DST), acceptation des tâches, seuils RAM, espace libre minimal, température GPU max, politique fin de plage. Les seuils de la maquette 85°C/80%/50 Go sont des exemples, pas des valeurs sûres universelles. Fixer après observation et documentation matériel ; absence de métrique fiable => indiquer inconnu et politique prudente.

## Admission
- Une seule tâche worker, même CPU. Vérifier version produit, provider, modèles, capacités et plages.
- À la fin de plage : par défaut proposé terminer tâche courante puis suspendre nouvelles ; mode annulation explicite possible selon politique. Arrêt d'urgence local immédiat, journalisé.
- Mesurer RAM/disque/VRAM/température via Sysinfo/NVML, état du provider ; distinguer VRAM de RAM et Intel UHD non ciblé.
- Vérification périodique avant assignation et durant calcul. Seuil critique => stop contrôlé lorsque possible, erreur structurée, désactiver disponibilité temporairement ; protections matérielles du constructeur restent indépendantes.
- Libérer VRAM du provider précédent avant nouveau job, timeout et cleanup des processus. Aucun partage simultané du GPU par deux jobs. Remotion peut paralléliser des frames au sein de son propre job.
- Une limite RAM/VRAM est une estimation/condition, pas une garantie système de sandbox. La politique de sécurité est à mesurer, pas à contourner.

## UI et métriques
Valeur, timestamp, disponibilité, raison (paused, out_of_schedule, disk_low, temperature_high, model_missing, offline, version_mismatch). Supervision depuis serveur et tray. Pas de détection de jeu, batterie, inactivité ni optimisation adaptative au MVP.

## Benchmarks
Admin lance tests manuels explicitement, dans la même FIFO, résultats durables. Mesurer CPU/RAM/GPU/VRAM/disque/température et durée. Tester sur RTX 4070 Laptop, RAM et TGP à relever.
