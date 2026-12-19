# RH-27 — interpolation d'images et agrandissement de vidéo

État : terminé pour les vidéos. Deux opérations transforment une vidéo MP4 existante : `comfyui.video-interpolate` (RIFE) et `comfyui.video-upscale` (Real-ESRGAN). Les transformations d'image sont déjà couvertes par `image-upscale` ([RH-24](53-rh-24-validation.md)) ; rien d'autre n'est ajouté.

## Fonctionnement

- L'adaptateur accepte maintenant une entrée `video/mp4`, écrite dans le dossier de travail de ComfyUI comme les images. Le dossier de modèles `frame_interpolation` est déclaré à ComfyUI. Seule cette adaptation de l'agent est nécessaire ; la suite est faite de manifestes.
- Les opérations sont en brouillon et n'utilisent que des nœuds fournis avec ComfyUI 0.49.0 (`LoadVideo`, `GetVideoComponents`, `FrameInterpolate`, `UpscaleModelLoader`, `ImageUpscaleWithModel`, `ImageScaleBy`). Aucune extension : les nœuds d'interpolation de ComfyUI lisent directement les poids RIFE.
- Le son de la vidéo source est conservé, à durée égale.

| Opération | Paramètre | Valeurs | Défaut |
|---|---|---|---|
| `comfyui.video-interpolate` | `multiplier` | 2, 3 ou 4 | 2 |
| `comfyui.video-upscale` | `scaleBy` | 0,25 à 1, appliqué après le ×4 du modèle | 0,5 (×2 au total) |

Entrée `sourceVideo` : un MP4. La sortie est un MP4 H.264.

## Versions et licence

| Fichier | Dépôt, révision | Taille | Licence |
|---|---|---|---|
| `rife_v4.26.safetensors` | `Comfy-Org/Frame-Interpolation` `aa7009be4d1471ea0bac91d6fe4d7e4b637cbbfc` | 22,7 Mo | MIT (Practical-RIFE, [SP-12](31-sp-12-inventaire-dependances.md)) |
| `RealESRGAN_x4plus.pth` | déjà déclaré par le modèle `realesrgan-x4plus` | 67 Mo | BSD-3-Clause ; pas de mention distincte pour les poids, donc pas de redistribution |

L'empreinte SHA-256 de RIFE a été recalculée sur le fichier téléchargé et concorde avec celle de Hugging Face. La fiche du dépôt de poids indique « MIT et Apache-2.0 » sans détailler fichier par fichier : seul le fichier RIFE est utilisé, et la licence MIT est celle de son dépôt d'origine.

## Benchmark manuel, 18 décembre 2026

RTX 4070 Laptop 8 188 Mio, 32 Gio de mémoire vive, ComfyUI 0.49.0, PyTorch 2.14.1+cu130, vidéos produites par les opérations Wan et LTX. Lancement de ComfyUI compris ; mémoire vive de tout le PC.

| Cas | Entrée | Sortie | Durée | Mémoire vidéo | Mémoire vive |
|---|---|---|---|---|---|
| Interpolation ×2 | 832×480, 49 images (2 s) | 97 images, 48 i/s, 2,02 s | 76 s (première exécution, à froid) | 403 Mio | 16 735 Mio |
| Interpolation ×2 | 832×480, 121 images (5 s) | 241 images, 48 i/s, 5,02 s | 13 s | 403 Mio | 18 009 Mio |
| Interpolation ×4 | 768×512, 97 images (4 s) | 385 images, 96 i/s, 4,01 s | 14 s | 723 Mio | 18 710 Mio |
| Interpolation ×2, avec son | 832×480, 49 images, son de 2 s | 97 images, son de 2 s conservé | 12 s | | |
| Agrandissement ×2 | 832×480, 49 images (2 s) | 1664×960 | 159 s | 4 307 Mio | 23 296 Mio |
| Agrandissement ×2, avec son | 832×480, 49 images, son de 2 s | 1664×960, son de 2 s conservé | 160 s | 4 307 Mio | 21 883 Mio |
| Agrandissement ×2 | 832×480, 121 images (5 s) | 1664×960 | 427 s | 4 659 Mio | **31 811 Mio** |

L'interpolation est rapide et légère. **L'agrandissement est lent et sature la mémoire vive** : l'ensemble des images agrandies est gardé en mémoire avant la réduction. Pour 5 s en 480p, il ne reste presque rien sur ce PC ; une vidéo plus longue ou plus grande peut le faire échouer. Aucune borne n'est posée par le manifeste, la durée de l'entrée n'étant pas connue de lui : c'est une limite à connaître.

## Qualité

Images extraites et regardées. L'interpolation donne des images intermédiaires propres, sans fantôme visible sur ces scènes quasi statiques ; des mouvements rapides n'ont pas été essayés. L'agrandissement ajoute des détails mais donne un rendu lissé, « peint », plus marqué sur les contours.

## Recette de la chaîne complète

`scripts/recipe-comfyui.mjs` enchaîne maintenant dix opérations. Les deux nouvelles reçoivent la sortie de `text-to-video` comme entrée : un asset de sortie sert d'entrée à un autre job.

| Opération | Durée, de la soumission au résultat |
|---|---|
| `video-interpolate` ×2, 832×480, 49 images | 14 s |
| `video-upscale`, 832×480, 49 images | 163 s |

Les huit autres opérations (images, Wan, LTX) ont réussi dans la même exécution.

## Tests automatiques

Écriture d'une entrée vidéo (`input-0.mp4`) vérifiée par un test de l'agent ; manifestes validés par `npm run check`. `npm run check:agent` réussi, mise en forme comprise.

## Limites

- Un seul PC ; peu d'essais. Pas de mouvement rapide, ni de vidéo de plus de 5 s, ni de vidéo plus grande que 832×480 pour l'agrandissement.
- Un ×4 sur 24 images par seconde donne 96 images par seconde, que certains lecteurs ne suivent pas.
- La vidéo source doit être un MP4 lisible par ComfyUI ; aucun contrôle de durée ni de taille avant le job.
- Les 22 Mo de RIFE n'ont pas été téléchargés par l'agent : placés d'avance, empreinte vérifiée.
