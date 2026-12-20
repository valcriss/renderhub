# SP-01 — état initial du PC Windows

État au 20 décembre 2026 — **trois opérations réussies en session verrouillée et un rendu poursuivi après verrouillage** sur le PC inventorié. SP-01 reste ouvert pour les autres transitions de session et d'alimentation.

## Inventaire observé

| Élément | Observation | Commande |
|---|---|---|
| OS | Windows 11 Professionnel x64, version noyau `10.0.26300`, build `26300` | `Get-CimInstance Win32_OperatingSystem` et `Get-ComputerInfo` |
| RAM physique | 34 033 319 936 octets, environ 31,7 GiB | `Get-ComputerInfo` |
| GPU | NVIDIA GeForce RTX 4070 Laptop GPU, 8 188 MiB annoncés | `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader` |
| Pilote NVIDIA | `621.01` | `nvidia-smi --query-gpu=driver_version --format=csv,noheader` |
| Navigateur | Chrome présent sous `C:\Program Files\Google\Chrome\Application\chrome.exe` | `Test-Path` |
| FFmpeg et ffprobe | Commandes absentes du `PATH` de cette session | `ffmpeg -version`, `ffprobe -version` |
| ComfyUI | Aucune commande `comfy` trouvée dans le `PATH` | `Get-Command comfy` |
| Limite de puissance GPU | Non renseignée par la requête `nvidia-smi` | `nvidia-smi --query-gpu=power.limit` |

Le nom `Windows 10 Pro` renvoyé par une propriété de `Get-ComputerInfo` est incohérent avec le nom `Windows 11 Professionnel` renvoyé par WMI. Le build observé est conservé comme preuve technique, sans déduire la compatibilité des logiciels à partir du seul libellé.

## Essai du 20 décembre 2026

RenderHub 0.1.0, commit f43c97e. Heures locales UTC+1. Après un premier rendu SDXL en session ouverte, l'utilisateur a fait Win+L. La sonde PowerShell a interrogé WTSQuerySessionInformationW (WTSSessionInfoEx, niveau 1) environ chaque seconde dans la session 3. SessionFlags est passé de 1 à 0 à 11 h 02 min 43 s. Les 127 relevés jusqu'à 11 h 04 min 52 s indiquent tous 0 (verrouillé).

| Opération | Exécution → fin dans le journal agent | Durée côté client | Contrôle |
|---|---|---|---|
| ComfyUI 0.49.0, SDXL avant Win+L | 11:01:25 → 11:02:27 | 64 s | Asset de 1 484 432 octets |
| Même opération après Win+L | 11:02:47 → 11:03:09 | 24 s | Nouvel asset de 1 484 432 octets. À 11:03:04, nvidia-smi indique 100 % et 6 979 Mio utilisés sur la carte |
| FFmpeg 8.1.3 | 11:03:38 → 11:03:39 | 3,1 s | ffprobe indique h264_nvenc, 640×480, 100 images, 4 s |
| Remotion 4.0.550, Chrome Headless Shell 158.0.8127.2 | 11:04:04 → 11:04:50 | 48 s | H.264 1920×1080, 900 images, AAC, 30,02 s. Écart maximal de 0,2 ms sur six repères son et image |

Les trois tentatives sous verrouillage ont atteint completed après envoi au serveur. L'agent ComfyUI est resté lancé pendant Win+L. Les deux autres agents ont démarré successivement sous verrouillage. Aucun service nommé RenderHub trouvé. Aucun port TCP en écoute observé sur le processus agent lors des contrôles ponctuels. ComfyUI écoutait sur 127.0.0.1.

## Reproduction et limites

Copies locales adaptées de [ComfyUI](../scripts/recipe-comfyui.mjs), [FFmpeg](../scripts/recipe-ffmpeg.mjs) et [Remotion](../scripts/recipe-remotion.mjs), avec projet Compose isolé, répertoires de recette préchargés et agent lancé par `renderhub-agent.exe --data-dir <dossier> start` après enrôlement. Les scripts standard ne synchronisent pas le verrouillage.

1. Exécuter uniquement text-to-image avec la graine 7, attendre le verrouillage WTS puis soumettre à nouveau avec une nouvelle clé d'idempotence.
2. Sous verrouillage, enchaîner les cas convert et 30s-standard. Vérifier la balise de piste avec `ffprobe -v error -select_streams v -show_entries stream_tags=encoder convert-0`.
3. Comparer les journaux UTC des agents aux relevés WTS. Les durées incluent l'attente côté client. Les caches peuvent différer entre essais.

## Verrouillage pendant un rendu Remotion le 20 décembre 2026

Deux exécutions successives de la composition de 300 s en profil standard, sur le même poste et avec les mêmes versions. La copie locale de la recette Remotion interroge le job toutes les deux secondes environ. Lors du second passage, elle appelle `LockWorkStation` une seule fois dès que le serveur indique `running` et au moins 5 % de progression.

- Session ouverte pendant tout le premier rendu — 217 s côté client.
- Second rendu — début à 11 h 11 min 45 s, demande de verrouillage à 6 %, état verrouillé confirmé par WTS à 11 h 12 min 02 s. Progression observée ensuite à 13 %, 44 % et 66 %. Envoi à 11 h 14 min 57 s et fin à 11 h 14 min 58 s, toujours verrouillé. Durée côté client de 195 s.
- Une seule tentative du début à la livraison. Les 176 relevés verrouillés avec agent actif indiquent le même PID 8660, présent avant le verrouillage.

Les deux MP4 téléchargés ont la même empreinte SHA-256 `0a58fb8ec9889b3664a7fec2614c2258c6a80c9892bb404af15ba670b0185c00`. Chaque fichier contient 9 000 images H.264 en 1920×1080 et du son AAC sur 300,01 s. Sur 60 repères, le décalage maximal mesuré est de 0,2 ms. Un essai par condition ne permet pas d'attribuer l'écart de durée au verrouillage. Seul Remotion a été testé pendant la transition.

## Suite

À exécuter sur le PC pour compléter SP-01 — fermer l'interface, éteindre l'écran, tester veille et réveil, déconnexion sans agent actif, redémarrage et réouverture de session. Le présent essai ne mesure pas le calcul pendant la veille ni le démarrage automatique.
