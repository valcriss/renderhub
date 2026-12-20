# Providers et extensibilité

Provider = adaptateur d'un moteur. Modèle = poids/ressource versionné. Opération = contrat publié pour les clients. Les adaptateurs exécutent exclusivement des opérations approuvées.

## Contrat interne
Chaque provider implémente install, verify, start/stop, inventory, execute, cancel, health, cleanup ; reçoit job/attempt, paramètres validés, paths d'inputs contrôlés et répertoire de sortie. Retourne outputs nommés, métadonnées, progression, logs bornés, erreur structurée classée retryable. Pas de shell arbitraire depuis un client.

## Gestion
Administrateur sélectionne version désirée par worker ; agent récupère manifestes, vérifie provenance/hash/signature selon politique, installe en staging puis health check et activation. Échec => ancien environnement préservé. Les versions Python/PyTorch/CUDA sont épinglées ; environnement par provider/revision, pas de conflit avec installations privées. Pas de mise à jour pendant job actif. Déploiements réconciliés seulement si agent connecté.

Administrateur peut étendre le catalogue via manifestes déclaratifs et sources approuvées ; custom nodes = code potentiellement exécutable. Manifestes en brouillon, revue de provenance/licence/digests, validation, publication immuable. Ajouter un provider via adapter approuvé compatible avec l'interface interne ; si une nouvelle famille exige du code adaptateur non disponible, créer et valider ce code avant publication. Aucun SDK public ni distribution communautaire au MVP. Pas de script dynamique fourni par un client ; éviter exécution de scripts non signés/non approuvés.

## Catalogue initial
| Provider | Mode | Opérations candidates qualifiées |
|---|---|---|
| ComfyUI | Local API loopback | text-to-image, image-to-image, image-to-video, text-to-video, image-upscale, video-interpolate, image-inpaint |
| Qwen3-TTS | Local, moteur vocal principal | text-to-speech avec une voix clonée |
| Kokoro | Local, écarté pour l'instant | text-to-speech |
| Chatterbox Multilingual | Local | text-to-speech, voice-cloning |
| Whisper | Local | transcribe, generate-subtitles |
| FFmpeg | Local | video-convert, audio-convert, extract-audio, extract-frames, video-concat, video-resize |
| Remotion | Local | video-render |
| [ElevenLabs](86-rh-30-validation.md) | Serveur facultatif, désactivé par défaut | text-to-speech avec accord de facturation par job |

20 opérations candidates, 7 providers dont 1 externe. Les opérations prêtes nécessitent installation et tests effectifs. Les workflows exacts, modèles et licences restent à figer. Le provider mock est uniquement test.

## ComfyUI
Importer workflow API JSON (administrateur seulement). Mapping des paramètres vers nodeId/input, contraintes de taille/durée, provenance des custom nodes. L'agent instancie une copie du workflow, dépose inputs sous chemins sûrs, soumet via API locale, suit le prompt ID, récupère outputs, vérifie leur format et les téléverse. La progression ComfyUI peut être partielle. Libérer modèles/VRAM entre jobs ; arrêter les processus si nécessaire.

## Audio
Kokoro / Chatterbox : génération par profil vocal, langue, texte, paramètres supportés, WAV par défaut. Normaliser texte français/chiffres sans altérer sens. Segmentation déterministe proposée pour longs textes, concaténation audio cohérente. Profils réutilisables : nom, langue, voix moteur/référence, paramètres, échantillon, provenance/consentement, propriété d'application. Clonage seulement avec autorisation. ElevenLabs désactivé si pas de clé et confirmation par admin ; montrer coût potentiel, respecter limites et ne pas basculer du local vers un service payant sans choix explicite. Aucun secret transmis au client.

## Whisper / FFmpeg
Transcription audio vers texte, segments/timestamps et SRT/VTT ; mot à mot seulement si supporté par le moteur. FFmpeg opérations avec paramètres typés, listes de codecs et formats autorisés, pas d'arguments shell libres ni URLs distantes arbitraires ; exécution argumentée. Contrôler résultat via ffprobe. Pas de promesse NVENC sans test. Mesures et précautions : [SP-10](74-sp-10-nvenc.md), [SP-14](75-sp-14-whisper-ffmpeg.md). Opérations livrées : [RH-32](76-rh-32-validation.md), [RH-31](78-rh-31-validation.md).

## Remotion
Provider interprétant uniquement le contrat JSON déclaratif, voir chapitre 11. Aucun code React tiers ou URL média arbitraire depuis les clients.
