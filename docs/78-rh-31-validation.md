# RH-31 — Whisper et sous-titres

État : **implémenté et essayé** sur le PC cible. La transcription et les sous-titres SRT/VTT en français fonctionnent au travers du serveur et de l'agent. L'écoute par une personne reste **à exécuter**.

## Livré

| Opération | Entrée | Sorties |
|---|---|---|
| `whisper.transcribe` | `audio` : WAV, MP3, FLAC ou OGG | `transcript` (JSON) : texte, phrases et mots horodatés |
| `whisper.generate-subtitles` | idem | `srt` et `vtt` |

- Français seulement, modèle `whisper-large-v3-turbo` (MIT), sans paramètre.
- Pour une vidéo, extraire d'abord le son avec `ffmpeg.extract-audio`.
- Les précautions de [SP-14](75-sp-14-whisper-ffmpeg.md) sont appliquées : horodatage par mot, ramené au bord des silences ; les silences de 2 s et plus ne sont pas transcrits ; un enregistrement sans parole (sous -50 dBFS environ) échoue en `VALIDATION_ERROR` au lieu de produire un texte.
- Sous-titres : deux lignes d'au plus 42 caractères, 6 s au maximum, coupés sur les phrases et les pauses, sans chevauchement.
- Un processus par job : la mémoire vidéo est libérée ensuite.
- Environnement Python verrouillé, sous-ensemble de celui de [RH-28](71-rh-28-validation.md) : mêmes roues, mêmes empreintes. Les licences restent à accepter à la publication.

## Essai du 20/12/2026

PC : Windows 11 build 26300, RTX 4070 Laptop 8 Go. [Recette](../scripts/recipe-whisper.mjs), avec le corpus de 51 s de SP-14 (voix réelle et voix de synthèse, non versées). L'installation a mis 236 s à partir de fichiers déjà présents sur le disque : **leur téléchargement n'a pas été rejoué**, et le fichier de dépendances n'est servi par GitHub qu'une fois poussé.

| Essai | Résultat |
|---|---|
| Transcription | job de 14 s, 110 mots, 12 phrases |
| Sous-titres | job de 14 s, 14 sous-titres, ligne la plus longue de 42 caractères ; SRT et VTT lus par FFmpeg 8.1.3 |
| 30 s de silence | `VALIDATION_ERROR` |
| 40 s de silence au milieu de la parole | aucun mot inventé |

- Horodatages comparés à ceux de SP-14 (mêmes mots) : écart médian 0,02 s, maximum 0,41 s, trois mots au-delà de 0,2 s. C'est une comparaison entre deux mesures, pas une précision vérifiée à l'oreille.
- L'environnement installé lit le MP3, l'OGG/Opus et le FLAC, et refuse le M4A ; ces formats n'ont pas fait l'objet d'un job.

## Limites

- **Alignement et texte à vérifier à l'oreille** (critère « écoute » du ticket).
- Un bruit sans parole, par exemple un souffle fort ou de la musique seule, passe le filtre de niveau et peut produire un texte inventé. Un détecteur de voix serait une dépendance de plus.
- Comme à SP-14, « -75 € au 15/03/2026 » perd le signe moins et déforme la date. Relire les montants avant publication.
- Les coupures restent parfois maladroites (« sans » / « stress »).
- Une heure d'audio au plus (limite proposée) ; rien au-delà d'une minute n'a été essayé. Pas de repli sur le processeur.
