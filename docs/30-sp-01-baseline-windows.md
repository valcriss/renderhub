# SP-01 — exécution dans la session Windows

Essais terminés le 20 décembre 2026 sur un seul PC. Le verrouillage et la fermeture du terminal permettent au rendu de continuer. Après redémarrage, RenderHub relance le calcul. L’extinction forcée a aussi déclenché la veille moderne, ce qui empêche d’isoler le cas écran éteint avec PC actif.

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

## Fermeture du terminal et extinction forcée le 20 décembre 2026

Même composition Remotion de 300 s, profil standard. Le premier lanceur s'est arrêté avant de démarrer l'agent. Un second terminal PowerShell (PID 28736) a exécuté `start` puis `status` toutes les secondes. À 6 % du rendu, à 11 h 17 min 54 s, la recette a demandé au terminal de sortir normalement. Sa disparition a été vérifiée séparément, car la recette suivait encore le premier lanceur. L'agent (PID 20712) a continué et le serveur a indiqué 14 % avant l'extinction. Ce test porte sur le terminal de commande. L'agent ne possède pas de fenêtre Tauri. La commande Quitter de l'icône arrête volontairement l'agent.

| Heure locale | Observation |
|---|---|
| 11 h 18 min 09 s | Envoi de WM_SYSCOMMAND avec SC_MONITORPOWER et paramètre 2 |
| 11 h 18 min 11 s | Notification GUID_CONSOLE_DISPLAY_STATE à 0, événement Kernel-Power 506 de veille moderne, motif SC_MONITORPOWER |
| 11 h 20 min 45 s | Événement 507 de réveil par la souris, affichage à 1 après environ 154 s |
| 11 h 20 min 46 s | Job à 15 %, puis état recovering et reconnexions WebSocket |
| 11 h 21 min 02 s | Retour à running à 20 %, même agent |

La veille moderne S0 a interrompu les mesures. L'essai ne valide donc pas un calcul continu avec le seul écran éteint. Les délais de veille et d'extinction du mode actif lus avec `powercfg /query` sont tous deux à zéro sur secteur (jamais) et à 180 s sur batterie. Aucune modification du mode d'alimentation.

La tentative initiale a abouti à 11 h 23 min 17 s, en 341 s côté client, veille comprise. Le MP4 récupéré a la même empreinte SHA-256 que le témoin ci-dessus, avec 9 000 images et 60 repères synchronisés à 0,2 ms près.

## Déconnexion et démarrage automatique le 20 décembre 2026

Agent 0.1.0 construit en release sur d52c0b3, sans MSI. La recette Remotion adaptée arrête l'agent après son enrôlement, soumet une composition standard de 30 s et vérifie que le job reste en file. La commande `autostart enable` inscrit le binaire de fond et son répertoire de données dans la clé Run de l'utilisateur. Aucun lancement manuel après reconnexion.

| Heure locale | Preuve |
|---|---|
| 11 h 25 min 04 s | Job d1f62a5e enregistré, état queued vérifié avant déconnexion |
| 11 h 26 min 43 s puis 11 h 26 min 51 s | Fermeture puis ouverture de session, événements 23 et 21 de TerminalServices-LocalSessionManager |
| 11 h 27 min 07 s | renderhub-agentw démarre en session 4, sans fenêtre principale, avec la même installation |
| 11 h 27 min 09 s puis 11 h 27 min 29 s | Échec de la synchronisation avec le serveur local puis reconnexion automatique |
| 11 h 27 min 37 s à 11 h 28 min 59 s | Exécution, envoi et fin de la tentative 931afeec. Le même job atteint completed à 100 % |

Le MP4 téléchargé est identique au témoin de 30 s sous verrouillage (SHA-256 `dbbe60ada6f2f9db9c443fd74474c8ee5ed0ba0d1e6a22d9b2c6f44d9882db6e`). H.264 1920×1080, 900 images, AAC, durée 30,02 s. Écart maximal de 0,2 ms sur six repères. Démarrage automatique désactivé et contrôlé après l'essai, agent arrêté et projet Compose de test supprimé.

## Déconnexion pendant un calcul et redémarrage du PC le 20 décembre 2026

Agent 0.1.0 construit sur 9d9f25f, même composition Remotion standard de 300 s que pour le verrouillage. Le serveur Compose local et l'agent ont tous deux subi le redémarrage. Le scénario mesure la reprise après réouverture de session avec serveur local. Il ne couvre pas un serveur distant resté en ligne pendant toute la coupure.

| Heure locale | Observation |
|---|---|
| 11 h 31 min 41 s | Début de la tentative 76b6f133 du job a9e62711. La recette relève 6 % à 11 h 31 min 56 s |
| 11 h 33 min 05 s | Fermeture de session (événement 23) pendant la tentative |
| 11 h 33 min 16 s puis 11 h 40 min 43 s | Arrêt puis démarrage du système (Kernel-General 13 et 12) |
| 11 h 41 min 06 s | Ouverture de session (événement 21) |
| 11 h 41 min 59 s | Démarrage automatique de renderhub-agentw, même identifiant d'installation |
| 11 h 42 min 00 s | Reconnexion et signalement de PROVIDER_CRASH pour la tentative interrompue |
| 11 h 42 min 39 s | Démarrage automatique de la tentative 49fa3b14 du même job, six entrées reprises du cache. Progression repartie à 0 % |
| 11 h 54 min 25 s | Envoi du résultat et fin du job après 11 min 46 s de recalcul |

PostgreSQL confirme un seul job, deux tentatives et une seule sortie. La première tentative est en échec sans sortie, la seconde a réussi. Le répertoire de travail est vide après livraison.

Le MP4 téléchargé a la même empreinte SHA-256 que le témoin de cinq minutes. Deux contrôles locaux simultanés du même fichier ont provoqué une lecture partielle. Un téléchargement et une analyse isolés confirment 9 000 images H.264 en 1920×1080, audio AAC, durée 300,01 s et 60 repères audiovisuels avec un écart maximal de 0,2 ms.

Le démarrage automatique de test a été désactivé et contrôlé. L'agent a été arrêté et le projet Compose temporaire supprimé. La reprise conserve le job et ses entrées. Les images déjà calculées ne sont pas reprises dans cet essai.
