# RH-32 — opérations FFmpeg typées

État : **implémenté et essayé** sur le PC cible, au travers du serveur et de l'agent. Six opérations, sans aucun argument libre.

## Livré

| Opération | Entrée | Paramètres | Sortie |
|---|---|---|---|
| `ffmpeg.video-convert` | vidéo MP4 ou WebM | qualité, encodeur | MP4 H.264 et AAC |
| `ffmpeg.audio-convert` | WAV, MP3, FLAC, Ogg | format | le format choisi (Ogg en Opus) |
| `ffmpeg.extract-audio` | vidéo | format | le format choisi |
| `ffmpeg.extract-frames` | vidéo | intervalle, nombre (100 au plus), format | images PNG ou JPEG |
| `ffmpeg.video-concat` | 20 vidéos au plus | taille, cadence, qualité, encodeur | MP4 |
| `ffmpeg.video-resize` | vidéo | taille, bandes ou recadrage, qualité, encodeur | MP4 |

Manifestes : [catalog/ffmpeg](../catalog/ffmpeg/), FFmpeg 8.1.3 (compilation BtbN **GPL**, figée par SHA-256). L'agent l'installe depuis sa source ; RenderHub ne le redistribue pas. L'approbation du provider vaut acceptation de sa licence. BtbN conserve deux ans la dernière compilation de chaque mois : le manifeste devra changer de version avant cette échéance.

## Garde-fous

- L'identifiant de l'opération choisit une ligne de commande écrite dans l'agent ; les paramètres ne choisissent que parmi des valeurs prévues. Le serveur refuse une opération hors de la liste ou un paramètre inconnu, l'agent les vérifie à nouveau.
- Aucun shell : les arguments sont transmis un à un.
- Chaque entrée est lue avec le format que son type annonce (`-f`), depuis un fichier seulement (`-protocol_whitelist file`). Une liste `ffconcat` renommée en `.mp4` est refusée.
- Entrées de plus de 4 h ou de plus de 7680×4320 refusées avant décodage.
- Chaque sortie est contrôlée avec ffprobe : codec, dimensions demandées, durée. Un écart fait échouer le job.
- L'assemblage réencode toujours, et complète par du silence un clip sans son.
- `encoder: auto` essaie NVENC puis le processeur ; `cpu` n'utilise que le processeur. Un repli est inscrit dans le journal de l'agent.
- Un processus par job, arrêté avec lui. Le journal `ffmpeg.log` garde la dernière exécution.

## Essais du 20/12/2026

PC : Windows 11 build 26300, RTX 4070 Laptop 8 Go.

- Test de l'agent avec le vrai FFmpeg (ignoré en CI) : les six opérations et les refus, avec la carte puis carte masquée (`CUDA_VISIBLE_DEVICES=-1`), où le processeur prend le relais.

  ```powershell
  $env:RENDERHUB_TEST_FFMPEG = 'D:\renderhub-sp14\ffmpeg\ffmpeg-n8.1.3-1018-g945159fc5b-win64-gpl-8.1\bin'
  cargo test -p renderhub-agent --lib ffmpeg -- --include-ignored
  ```

- [Recette complète](../scripts/recipe-ffmpeg.mjs) : serveur dans Compose, agent compilé en mode publication. L'archive était déjà dans le dossier de l'agent : **son téléchargement par l'installateur n'a pas été rejoué**, seuls son contrôle et son extraction.

| Job | Durée (attente comprise) | Résultat |
|---|---|---|
| WebM 640×480 vers MP4 | 2 à 3 s | 100 images, 4,0 s |
| 1080p en qualité haute, processeur | 2 à 3 s | 150 images, 5,0 s |
| Portrait 1080×1920 | 2 s | 150 images |
| Assemblage de deux formats différents | 3 s | 270 images, 9,0 s |
| Extraction MP3, conversion Ogg, 4 images | 1 à 2 s | conformes |
| Fichier tronqué | — | `VALIDATION_ERROR`, sans nouvelle tentative |
| Annulation en cours d'encodage | — | job annulé, aucun FFmpeg restant |

## Limites

- Sorties vidéo en MP4 H.264 seulement ; ni WebM, ni H.265, ni AV1.
- Les opérations multi-fichiers n'ont pas été essayées depuis le Playground de la console.
- Pas de mesure sur des vidéos longues ou en 4K, ni avec la carte occupée.
- Les processus FFmpeg ne sont pas isolés du reste de la session : un défaut de décodage sur un fichier hostile s'exécuterait avec les droits de l'agent.
- Les tailles des sources ne sont pas plafonnées au total pour l'assemblage (20 clips au plus).
- Le gouverneur ne réserve pas de mémoire vidéo pour NVENC (environ 220 Mio mesurés à SP-09).
