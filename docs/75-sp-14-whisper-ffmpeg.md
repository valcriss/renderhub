# SP-14 — Whisper et FFmpeg en français

État : terminé. **Whisper large-v3-turbo convient** pour transcrire et sous-titrer du français, et **FFmpeg 8.1.3** produit les sorties attendues. Trois précautions sont indispensables : utiliser les horodatages par mot, ne pas transcrire du silence, et ne jamais laisser FFmpeg deviner le format d'une entrée.

## Essai du 20/12/2026

PC : Windows 11 build 26300, RTX 4070 Laptop 8 Go. torch 2.6.0+cu124 et transformers 4.57.3 (environnement de [SP-08](70-sp-08-voix.md)). Sources et mesures : [prototypes/sp14](../prototypes/sp14/).

| Téléchargement | Version | Taille | SHA-256 |
|---|---|---|---|
| `openai/whisper-large-v3-turbo` (MIT), `model.safetensors` | `41f01f3f…` | 1,62 Go | `542566a4…b1eb9d1`, conforme à [SP-12](31-sp-12-inventaire-dependances.md) |
| BtbN `ffmpeg-n8.1.3-1018-g945159fc5b-win64-gpl-8.1.zip` | `autobuild-2026-11-30-12-45` | 198 Mo | `69f58130894c67902d03a475cc3faec8ed621118f803b32a954d430035762264` |

```powershell
python transcribe.py D:\renderhub-sp14 D:\renderhub-sp07 D:\renderhub-sp08
```

```powershell
python media.py D:\renderhub-sp14
```

## Transcription

Corpus de 51 s : une voix réelle et trois voix de synthèse, aux textes connus, séparées par 1,5 s de silence. Les enregistrements ne sont pas versés.

| Extrait | Mots attendus | Erreurs | Avec bruit blanc (10 dB sous la parole) |
|---|---|---|---|
| Voix réelle | 21 | 1 | 1 |
| Qwen, texte commun | 41 | 0 | 1 |
| Qwen, montants | 11 | 3 | 3 |
| Kokoro, texte commun | 41 | 0 | 0 |

- Sur « -75 € au 15/03/2026 », le signe moins disparaît et la date devient « 15,03 euros 2026 ». Faute d'écoute, on ne sait pas si l'erreur vient de la voix de synthèse ou de Whisper.
- Carte : 4 s pour 51 s d'audio, pic de 4,9 Go de mémoire vidéo, chargement 2,5 s. Processeur : 17 à 20 s, mêmes erreurs.
- **Sans parole, Whisper invente** : 30 s de silence donnent « Sous-titrage Société Radio-Canada », 30 s de bruit « Sous-titrage ST' 501 ».

## Alignement

Référence : les silences d'au moins 0,25 s mesurés dans le signal (sept pauses). On compare les mots qui les encadrent aux bords de ces silences.

| Horodatage | Début après une pause : médiane / maximum | Fin avant une pause : médiane / maximum |
|---|---|---|
| Par segment | 3,14 s / 5,90 s (trois jonctions) | 0,82 s / 1,44 s |
| Par mot | 0,13 s / 1,61 s | 0,10 s / 0,29 s |
| Par mot, ramené au bord du silence | 0,00 s / 0,23 s | 0 par construction |

- Les horodatages par segment sont inutilisables pour des sous-titres, et il manque parfois une fin (`null`), que le code doit combler.
- Un mot peut commencer avant un silence et finir après : « Il » durait ainsi 1,7 s. La correction le ramène du côté où il dépasse le plus.
- La dernière ligne utilise les mêmes silences pour corriger et pour mesurer : elle montre qu'aucun mot ne les déborde plus, pas une précision mesurée indépendamment. Personne n'a encore vérifié l'alignement à l'oreille.

## Sous-titres SRT et VTT

Construits à partir des mots : 14 sous-titres, deux lignes d'au plus 42 caractères, 6 s au maximum, aucun chevauchement. Il a fallu recoller les morceaux que Whisper sépare (« Aujourd » + « 'hui », « 12 » + « ,50 »). La coupure reste parfois maladroite (« sans / stress »).

FFmpeg convertit SRT et VTT dans les deux sens sans changer le texte, les ajoute en piste (`mov_text` en MP4, `webvtt` en WebM) et les incruste, accents compris.

## FFmpeg

Contrôles avec ffprobe (codec, dimensions, fréquence, nombre d'images, durée).

| Opération | Résultat |
|---|---|
| WAV vers MP3, AAC, Opus, FLAC | conforme ; Opus sort toujours en 48 kHz |
| Portrait 1080×1920, carré, extraction audio, images | conforme |
| NVENC après essai d'une image | essai 1,7 s, sortie conforme |
| Assemblage sans réencoder de deux sources différentes | **code 0 mais sortie fausse** : 250 images et 8,3 s au lieu de 270 et 9 s |
| Assemblage en normalisant taille, fréquence et son | 270 images, 9,03 s |
| Liste `ffconcat` renommée en `.mp4` | **lue** si FFmpeg devine le format, refusée avec `-f mov` |
| Liste de lecture HLS renommée en `.mp4` | refusée dans les deux cas |

## Conséquences

RH-31 :

- horodatages par mot, puis correction au bord des silences ;
- écarter les passages sans parole avant la transcription (détection d'activité vocale ou de niveau), et signaler un audio muet au lieu de produire un texte ;
- tester l'écoute et l'alignement avec une personne.

RH-32 :

- imposer le format d'entrée (`-f`) d'après le type vérifié de l'asset, avec `-protocol_whitelist file` ;
- toujours réencoder pour assembler, ou vérifier que les flux sont identiques ; contrôler la sortie avec ffprobe, le code de retour ne suffit pas ;
- fixer la durée explicitement (`-t`) : avec `-shortest`, une image fixe sur 50,8 s d'audio a donné 52,4 s ;
- version GPL nécessaire à libx264 : installée sur le PC à partir de sa source, jamais redistribuée par RenderHub.

## Limites

- Un seul poste, moins d'une minute d'audio, une seule voix réelle, pas de musique de fond ni de dialogue.
- Durées longues (plusieurs dizaines de minutes) et autres tailles de modèle non essayées.
- Le moteur essayé est celui de transformers ; faster-whisper et `openai/whisper` ne l'ont pas été.
- La durée de conservation des versions BtbN reste à vérifier avant de figer l'URL dans le catalogue (RH-32).
