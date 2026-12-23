# RH-50 — recette de bout en bout

État : **terminé** le 23 décembre 2026. Les essais A à F sont exécutés ; les critères d'acceptation ne sont pas tous couverts, voir [ci-dessous](#critères). Le [plan](88-rh-50-plan-recette.md) donne le déroulé.

## Environnement

Serveur `renderhub-server:20fd7bd` sur `renderhub.asterie.eu`, agent 0.1.0 installé, RTX 4070 Laptop 8 Gio. Client fictif : [`scripts/recipe-budget.mjs`](../scripts/recipe-budget.mjs), par l'API publique avec la clé d'une application dédiée. Les fichiers des moteurs et modèles ont été repris des essais précédents : le téléchargement par l'agent n'est pas mesuré ici. Installation des quatorze éléments : environ 55 minutes, surtout la construction des environnements Python.

## Temps mesurés

Durées vues par le client, relevées toutes les 3 secondes. Chaque job a été pris en charge en 3 secondes au plus.

| Essai | Étape | Opération | Durée | Taille |
|---|---|---|---|---|
| A | Image | `comfyui.text-to-image` | 134 s | 1,2 Mo |
| A | Clip | `comfyui.ltx-image-to-video` | 63 s | 0,8 Mo |
| A | Narration | `qwen3tts.text-to-speech` | 216 s | 0,4 Mo |
| A | Sous-titres | `whisper.generate-subtitles` | 47 s | — |
| A | Vidéo finale, 9,5 s en 1080p30 | `remotion.video` | 97 s | 4,2 Mo |
| B | Clip Wan, 49 images | `comfyui.image-to-video` | 119 s | 0,3 Mo |
| B | Narration | `chatterbox.text-to-speech` | 216 s | 0,4 Mo |
| B | Interpolation | `comfyui.video-interpolate` | 44 s | 0,3 Mo |
| B | Agrandissement | `comfyui.video-upscale` | 197 s | 1,1 Mo |
| C | Environ 5 min, `preview` | `remotion.video` | 232 s | 20 Mo |
| C | Environ 5 min, `standard` | `remotion.video` | 735 s | 136 Mo |
| C | Même rendu, entrées en cache | `remotion.video` | 711 s | 136 Mo |
| C | Environ 5 min, `high` | `remotion.video` | 822 s | 189 Mo |
| C | Environ 5 min, `standard` avec NVENC | `remotion.video` | 719 s | 260 Mo |

Le cache n'évite que le téléchargement des entrées : il change peu la durée.

## Constats

- La chaîne complète de l'essai A aboutit avec la seule orchestration du client (AC-27, chemin nominal).
- Voix jugée bonne à l'écoute par l'utilisateur, mais **volume faible** (-35 dB en moyenne, -18 dB en crête). Le script double ensuite la piste, maximum permis par la composition ; l'utilisateur laisse le réglage en l'état. Aucune opération du catalogue ne normalise le volume.
- Clip LTX : d'après deux images extraites, il s'éloigne nettement de l'image de départ, les personnages deviennent des formes floues.
- Titre blanc peu lisible sur fond clair : défaut de la composition du script, pas du moteur.
- Clip Wan : d'après une image extraite, il conserve bien mieux le dessin que LTX, mais des taches vertes apparaissent sur les visages et la table. L'interpolation (48 images par seconde) et l'agrandissement (1536×896) les conservent.
- Narration Chatterbox : -32 dB en moyenne. Sa qualité n'a pas encore été jugée à l'écoute.

## Rendu long (essai C)

- Cinq rendus de 9 152 images à 30 images par seconde (5 min 05 s), image et son de même durée. `preview` sort en 640×360, les autres en 1920×1080.
- Synchronisation : sur le rendu `standard`, la reprise de la voix après chaque silence reste espacée de 9,533 s du début à la fin, sans dérive observée. Les lèvres ne sont pas concernées : la vidéo n'en synchronise aucune.
- NVENC : l'encodeur matériel a servi (pas de signature x264 dans le fichier). Gain de 16 s sur 735 pour un fichier presque deux fois plus lourd ; `cpu` reste un bon défaut.

## PC éteint (essai D)

Agent quitté, puis trois images soumises à 11 h 34 (heure locale) : en attente, positions 1 à 3. PC démarré à 11 h 36, agent lancé seul à 11 h 37 et relié en une seconde. Les trois jobs ont été exécutés un à un dans l'ordre d'envoi, au premier essai, entre 11 h 37 et 11 h 41 (68, 76 et 66 s), avec une sortie chacun. L'arrêt a été bref : une indisponibilité de plusieurs jours n'est pas essayée.

## Redémarrage pendant un job (essai E)

Rendu d'environ 5 minutes lancé à 11 h 41, PC redémarré vers 11 h 42. L'agent est revenu à 11 h 43 et le job a été relancé seul (essai 2, repris de zéro, quatre entrées reprises du cache). Terminé à 11 h 54 avec **une seule sortie**.

À l'arrêt, Windows a fermé le moteur avant l'agent : celui-ci a signalé `PROVIDER_CRASH`. Le redémarrage consomme donc un des trois essais du job ; trois redémarrages pendant le même job le mettraient en échec.

## Pause et plages horaires (essai F)

Pause locale posée pendant le premier de deux jobs d'image : le premier s'est terminé, le second est resté en attente (`worker_unavailable`) encore une minute après, puis s'est exécuté à la reprise. Une seule tâche à la fois : le second était en attente avec le motif `workers_busy` pendant le premier. Plage horaire fermée (lundi au vendredi, 20 h à 7 h, essai un mercredi à 12 h) : l'agent s'est déclaré `out_of_schedule` et un job soumis ensuite est resté en attente. Un premier job, soumis quelques secondes après l'enregistrement de la plage, s'est exécuté : l'agent n'a appliqué la politique que 3 secondes après l'avoir pris. Le serveur ne vérifie les changements de configuration que toutes les 15 secondes, ce qui explique probablement cet écart. Une fois la plage retirée, le job en attente a été pris en quelques secondes et terminé.

## Critères

| Critère | Résultat de cette recette | Non couvert ici |
|---|---|---|
| AC-17 | Image SDXL, clips LTX et Wan sur 8 Gio, interpolation, agrandissement ; qualité limitée | Troisième candidat vidéo (FramePack abandonné, ADR 0002) |
| AC-18 | Narration Qwen3-TTS jugée bonne avec un profil vocal consenti ; Chatterbox exécuté | Écoute de Chatterbox, répétabilité à graine fixe, ElevenLabs |
| AC-19 | Transcription et sous-titres français | Conversions FFmpeg, non rejouées |
| AC-20 | 5 min en `preview`, `standard`, `high` et NVENC, image et son de même durée | Effet du cache de rendu au-delà des entrées |
| AC-21 | Pause locale, plage horaire fermée, une tâche à la fois | Seuils de ressources, arrêt d'urgence |
| AC-27 | Chaîne complète pilotée par le client seul | — |

## État laissé

Les routes d'agent de `renderhub.asterie.eu` restent ouvertes, l'agent du PC reste enrôlé et démarre avec la session, le catalogue reste publié. Le retour arrière est décrit dans le [plan](88-rh-50-plan-recette.md).

## Progression des jobs

La console affiche le pourcentage remonté par l'agent. Deux manques sont retenus, à traiter hors de cette recette :

1. **Agent** : ni le menu de la barre des tâches ni `status` n'indiquent le job en cours et sa progression, que la [spécification de l'interface](15-interface-web.md) prévoit pour l'icône.
2. **ComfyUI** : la progression reste à 10 % pendant tout le calcul d'une image ou d'un clip ; celle que ComfyUI publie n'est pas lue.

## Améliorations de l'interface demandées

Demandées par l'utilisateur pendant la recette, à traiter hors de celle-ci. Les composants `Badge` et `ProgressBar` existent dans le [design system de la console](87-console-design-system.md).

1. **Statuts en badges** : présenter les états avec `Badge` et une couleur par sens (en attente, en cours, réussi, en échec, annulé). Aujourd'hui, le tableau de bord le fait pour les workers ; la file, l'historique, la page d'un job, le Playground, les assets, le catalogue et les versions affichent du texte.
2. **Avancement en barre** : remplacer le pourcentage seul par une `ProgressBar` avec le pourcentage écrit, dans la file, la page d'un job et le Playground. Tant que ComfyUI reste à 10 % (point 2 ci-dessus), la barre ne bougera pas pour ses jobs.
