# SP-10 — encodage NVENC et repli sur le processeur

État : terminé. **Le rendu Remotion reste encodé par le processeur** ; NVENC est intéressant pour les conversions FFmpeg. Dans les deux cas, RenderHub doit vérifier lui-même que NVENC répond avant de le choisir.

## Essai du 20/12/2026

PC : Windows 11 build 26300, processeur à 32 threads, RTX 4070 Laptop 8 Go, pilote 621.01. Remotion 4.0.550 et le FFmpeg qu'il livre. Sources : [prototypes/sp10](../prototypes/sp10/), mesures dans [results.json](../prototypes/sp10/results.json).

Deux contenus de 30 s en 1080p30 : le budget fictif de [SP-09](72-sp-09-remotion.md), fait d'aplats, et une séquence filmée (un clip local de 5 s de l'exploitant, non versé, agrandi et répété). La qualité est mesurée sur la luminance de trois images par seconde, contre un rendu presque sans perte : PSNR et SSIM, plus haut signifiant plus fidèle. Aucune comparaison à l'œil n'a été faite.

```powershell
node encode.mjs clip.mp4
```

```powershell
node fallback.mjs
```

Les deux se lancent dans un dossier préparé pour SP-09.

## Dans le rendu Remotion

| Contenu, encodage | Durée du rendu | Débit vidéo | Taille | PSNR | SSIM |
|---|---|---|---|---|---|
| Aplats, processeur (défaut) | 17,6 s | 0,39 Mb/s | 2,7 Mo | 56,0 dB | 0,9998 |
| Aplats, NVENC par défaut | 17,3 s | 0,90 Mb/s | 4,6 Mo | 62,1 dB | 0,9999 |
| Aplats, NVENC au débit du processeur | 16,7 s | 0,22 Mb/s | 2,1 Mo | 46,1 dB | 0,9985 |
| Filmé, processeur (défaut) | 23,7 s | 10,2 Mb/s | 38,3 Mo | 46,4 dB | 0,9925 |
| Filmé, NVENC par défaut | 19,8 s | 2,1 Mb/s | 7,8 Mo | 40,2 dB | 0,9786 |
| Filmé, NVENC au débit du processeur | 19,6 s | 10,4 Mb/s | 39,1 Mo | 47,6 dB | 0,9923 |
| Filmé, NVENC à 8 Mb/s | 19,6 s | 8,2 Mb/s | 30,6 Mo | 46,6 dB | 0,9912 |

- Le gain de temps est nul sur des aplats et d'environ 4 s sur 24 sur une séquence filmée.
- Remotion n'accepte pas de réglage de qualité constante avec NVENC, seulement un débit. Son débit par défaut dégrade nettement une séquence filmée.
- ffprobe : H.264 1920×1080, 900 images dans tous les cas ; profil High avec le processeur, Main avec NVENC ; format `yuvj420p` (plage complète) avec les deux.

## FFmpeg seul

| Réglage | 120 s de vidéo | Taille de 30 s | PSNR | SSIM |
|---|---|---|---|---|
| libx264 `medium`, CRF 23 | 27,5 s | 20,2 Mo | 43,6 dB | 0,9881 |
| libx264 `veryfast`, CRF 23 | 14,0 s | 19,2 Mo | 42,6 dB | 0,9867 |
| NVENC `p5`, CQ 23 | 12,0 s | 35,0 Mo | 47,3 dB | 0,9920 |
| NVENC `p5`, CQ 28 | 10,9 s | 19,4 Mo | 44,8 dB | 0,9885 |

À taille égale, NVENC `p5` CQ 28 est 2,5 fois plus rapide que libx264 `medium`, avec une qualité mesurée au moins égale. Les valeurs CRF et CQ ne sont pas comparables entre elles.

## Sans carte utilisable

La carte a été masquée au processus (`CUDA_VISIBLE_DEVICES=-1`), ce qui imite une carte incapable d'encoder.

- **Remotion ne se replie pas.** Avec `hardwareAcceleration` à `if-possible` comme à `required`, il choisit NVENC d'après le seul système d'exploitation, puis le processus s'arrête sur `write EPIPE`, une erreur que le code appelant n'attrape pas.
- **Un essai préalable suffit** : encoder une image noire de 256×256 avec `h264_nvenc` réussit en 1,7 s avec la carte et échoue en 1,0 s sans elle (`CUDA_ERROR_NO_DEVICE`).

## Conséquences

- L'agent actuel ([RH-34](73-rh-34-validation.md)) n'active pas NVENC : rien à corriger.
- RH-35 : processeur par défaut ; si un profil propose NVENC, faire l'essai préalable, fixer un débit explicite (au moins 8 Mb/s en 1080p30) et revenir au processeur sinon. Ne jamais se fier à `if-possible`.
- RH-32 : NVENC vaut la peine pour les conversions, avec le même essai préalable.

## Limites

- Un seul poste, une seule séquence filmée, sans autre travail sur la carte.
- H.265, AV1 et la 4K n'ont pas été essayés.
- Le FFmpeg testé est celui de Remotion ; celui des opérations FFmpeg reste à choisir (SP-14, RH-32).
- Masquer la carte ne reproduit pas toutes les pannes : sessions d'encodage épuisées ou pilote trop ancien n'ont pas été simulés.
