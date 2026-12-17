# SP-01 — état initial du PC Windows

État : préparation effectuée le 17 décembre 2026. La recette en session verrouillée reste à exécuter. Aucun résultat de compatibilité GPU ou d'exécution en arrière-plan n'est revendiqué.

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

## Recette encore nécessaire

La recette [SP-01](26-phase-0-prototypes.md) requiert des traitements réels en session ouverte et verrouillée, puis fermeture de l'interface, écran éteint, veille/réveil, déconnexion et redémarrage. Le poste doit disposer de versions précises et approuvées de ComfyUI, FFmpeg et Chromium, et d'un agent capable de poursuivre un job. Ce socle n'existe pas encore dans RenderHub. Les essais Windows manuels seront consignés avec versions, commandes, durées et limites lorsque le prototype sera prêt.

## Résultat

`BLOCKED` pour la preuve complète SP-01. L'inventaire confirme seulement que le PC possède Windows 11 et un GPU NVIDIA visible par `nvidia-smi`. Il ne confirme ni CUDA utilisable par un moteur de génération, ni la poursuite d'un traitement en session verrouillée.
