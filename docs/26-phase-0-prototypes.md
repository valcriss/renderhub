# Phase 0 : faisabilité et protocoles de recette

Les résultats sont **à obtenir**, pas des benchmarks existants. Relever Windows build, driver NVIDIA, GPU/VRAM, TGP si disponible, RAM, CPU, disque libre, Python/CUDA/versions, profil puissance, et temps de calcul. Conserver commandes, manifests exacts, média d'entrée fictif, SHA-256 des outputs et logs redigés. La quantité de RAM du PC reste inconnue.

| ID | Priorité | Prototype et preuve attendue |
|---|---|---|
| SP-01 | P0 | Agent fond Windows, CUDA/ComfyUI/FFmpeg/Chromium en session normale puis verrouillée ; fermeture UI, écran éteint, veille/réveil, logout, reboot/relogin. Vérifier aucun service/port entrant ; jobs suspendus sans session, pas de promesse de calcul pendant veille. |
| SP-02 | P0 | Wan 2.2 TI2V 5B dans ComfyUI : clips 3-5s I2V/T2V, commencer 480p puis 720p si possible ; mesurer temps, pic VRAM/RAM, offload, qualité, stabilité et licence. |
| SP-03 | P0 | LTX-Video 2B : même entrée et résolution comparable, I2V/T2V selon version, vérifier qualité et temps sur 8 Go. |
| SP-04 | P0 | FramePack : workflow/extension ComfyUI ou adaptateur approuvé, animation image, mesurer clip 5s puis plus long si compatible ; vérifier licence/runtimes. |
| SP-05 | P0 | MCP OAuth réel ChatGPT : discovery, DCR ou client documenté, PKCE S256, consentement vers application, tool list, submit_job mock, GET puis révocation/refresh ; tester disponibilité sur compte utilisateur. |
| SP-06 | P0 | Même test Claude ; CLI Codex/Claude en complément si possible, clés et OAuth selon client. |
| SP-07 | P1 | Kokoro TTS français, plusieurs voix, test répétabilité, temps, montants et pourcentages, licence exact model/voice. |
| SP-08 | P1 | Chatterbox Multilingual narration française, sample autorisé et réutilisation, expressivité, temps/VRAM/RAM. ElevenLabs optionnel si clé autorisée et coûts acceptés. |
| SP-09 | P1 | Remotion composition simple 30s puis 5min 1080p30 (9000 frames), images/textes/graphes/clips/audio/captions, cache chaud/froid, preview/standard, vérifier audio-synchro. |
| SP-10 | P1 | FFmpeg NVENC détectable et encodage réel, intégration Remotion ou fallback CPU, mesurer qualité/temps, ffprobe. |
| SP-11 | P0 | Choix S3 embarqué : upload multipart, checksum, URL signées depuis PC, purge staging, backup/restore, licence/distribution. |
| SP-12 | P0 | Revue licences/provenance de tous les providers, modèles, voices, custom nodes et Remotion, stratégie d'installation officielle. |
| SP-13 | P1 | MSI install/update signé, lancement en session user sans service, rollback après panne et version mismatch. |
| SP-14 | P1 | Whisper français avec mot/segment timestamps, SRT/VTT, FFmpeg conversion ; mesurer erreurs d'alignement et disponibilité. |

## Matrice de vidéo
Utiliser un prompt stable : « A cozy kitchen, envelope and euro coins on a wooden table, slow cinematic camera movement, warm morning light ». Image de référence fictive (droits acquis), seed et steps enregistrés. Pour chaque candidat, tester 1 clip puis 3 répétitions. Consigner échec OOM plutôt que multiplier retries ; ajuster résolution/quantification seulement de manière explicite et tracer paramètres. Seuil de sortie minimal proposé : clip lisible de 3 à 5 s à résolution native compatible, sans plantage, puis qualité jugée utilisable. Ne pas annoncer 720p natif si seulement 480p. Haute résolution via upscale séparé et orchestré par client.

## Test voix
Texte commun : « Vous gagnez 2 850 euros par mois. Vous mettez de côté 150 euros pour vos vacances et 75 euros pour les imprévus. Cela représente près de 8 % de vos revenus. Mais est-ce vraiment suffisant ? Tout dépend de vos objectifs. » Noter naturel, intelligibilité, prononciation montant/date, prosodie, pauses, cohérence voix, latence, droits d'usage, de 1 à 5 à l'écoute. Choisir moteur/voix par défaut uniquement après validation humaine. Aucun clonage sans consentement.

## Test OAuth
Sources à consulter lors du prototype (les pages et exigences peuvent évoluer) :
- https://modelcontextprotocol.io/specification/
- https://developers.openai.com/apps-sdk/build/auth/
- https://support.claude.com/
- https://github.com/panva/node-oidc-provider
Vérifier exigences exactes clients et version SDK, DCR/CIMD, metadata, PKCE, token audience/resource, revoke, scopes. Enregistrer preuve sans captures de secrets. Si client non compatible, ne pas promettre support ; proposer décision de remédiation.

## Ressources de départ (à revérifier)
- https://docs.comfy.org/
- https://github.com/Wan-Video/Wan2.2
- https://github.com/Lightricks/LTX-Video
- https://github.com/lllyasviel/FramePack
- https://github.com/hexgrad/kokoro
- https://github.com/resemble-ai/chatterbox
- https://github.com/openai/whisper
- https://www.remotion.dev/docs/
- https://www.remotion.dev/docs/license/
- https://ffmpeg.org/
Ces liens servent de points de départ pour le travail futur, pas de certification des versions ou licences.

## Rapport à produire pour chaque spike
ID, date, opérateur, machine, versions exactes, paramètres, licence/preuve, résultats attendus/observés, mesures et outputs, PASS/FAIL/BLOCKED, incidents et décision proposée. Les spikes P0 sont priorisés avant engagements irréversibles, sans bloquer le développement du socle simulé indépendant. Si échec majeur, soumettre choix de remplacement.
