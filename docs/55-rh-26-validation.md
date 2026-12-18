# RH-26 et SP-03 — vidéo LTX-Video 2B 0.9.8 distillé

État : terminés. Les opérations `comfyui.ltx-text-to-video` et `comfyui.ltx-image-to-video` produisent un MP4 sur 8 Gio de mémoire vidéo, en quelques dizaines de secondes. La qualité est limitée, voir plus bas.

## Fonctionnement

Même adaptateur et même sortie MP4 que [Wan (RH-25)](54-rh-25-validation.md), sans modification du code : seuls des manifestes sont ajoutés dans [`catalog/comfyui/`](../catalog/comfyui). Les opérations sont en brouillon ; l'administrateur les publie.

Elles n'utilisent que des nœuds fournis avec ComfyUI 0.49.0 (`EmptyLTXVLatentVideo`, `LTXVImgToVideo`, `LTXVConditioning`, `LTXVScheduler`). **L'extension `ComfyUI-LTXVideo`, sous licence payante à partir de 10 M$ de revenus, n'est pas nécessaire** : c'est ce que SP-12 demandait de vérifier.

| Paramètre | Valeurs | Par défaut |
|---|---|---|
| `frames` | 49, 73, 97 ou 121 (2 à 5 s à 24 images par seconde) | 97 |
| `width`, `height` | 256 à 1024, multiples de 32 | 768×512 |
| `steps` | 4 à 20 | 8 |
| `guidance` | 1 à 4 | 1 |
| `prompt`, `negativePrompt`, `seed` | `prompt` obligatoire | graine 0 |

MP4 H.264, **sans son**. La source de `ltx-image-to-video` est recadrée au format demandé.

## Versions et licence

| Fichier | Dépôt, révision | Taille | Licence |
|---|---|---|---|
| `ltxv-2b-0.9.8-distilled.safetensors` | `Lightricks/LTX-Video` `8984fa25007f376c1a299016d0957a37a2f797bb` | 6,3 Go | LTXV Open Weights 0.X, restrictions d'usage (acceptées par l'exploitant, [SP-12](31-sp-12-inventaire-dependances.md)) |
| `t5xxl_fp8_e4m3fn_scaled.safetensors` | `comfyanonymous/flux_text_encoders` `6af2a98e3f615bdfa612fbd85da93d1ed5f69ef5` | 5,2 Go | Apache-2.0 (fiche du dépôt ; T5-XXL de Google) |

Les deux empreintes SHA-256 ont été recalculées sur les fichiers téléchargés et concordent avec celles de Hugging Face. Le dépôt de l'encodeur n'avait pas été revu par SP-12 : seule la mention de licence de sa fiche a été lue. Le VAE est dans le fichier du modèle. RenderHub ne redistribue rien.

Les restrictions d'usage de la licence LTXV s'appliquent aux utilisateurs de RenderHub, comme celles de SDXL.

## Benchmark manuel (SP-03), 18 décembre 2026

Même PC et mêmes conditions que [le benchmark de Wan](54-rh-25-validation.md) : RTX 4070 Laptop 8 188 Mio, 32 Gio de mémoire vive, ComfyUI 0.49.0, PyTorch 2.14.1+cu130. Workflows livrés (8 étapes, guidance 1), lancement et arrêt de ComfyUI compris, même prompt que pour Wan.

| Cas | Images | Durée | Mémoire vidéo | Mémoire vive | GPU |
|---|---|---|---|---|---|
| T2V 768×512 | 49 (2 s) | 19 s | 6 881 Mio | 19 197 Mio | 70 °C |
| T2V 768×512 | 97 (4 s) | 19 s | 7 137 Mio | 19 626 Mio | 74 °C |
| I2V 768×512 | 97 (4 s) | 21 s | 7 075 Mio | 19 857 Mio | 75 °C |
| T2V 1024×576 | 49 (2 s) | 18 s | 6 977 Mio | 19 756 Mio | 77 °C |
| I2V 1024×576 | 121 (5 s) | 32 s | 7 331 Mio | 20 116 Mio | 77 °C |
| T2V 1024×1024 | 121 (5 s) | 49 s | 6 977 Mio | 20 836 Mio | 81 °C |
| I2V 512×896 | 121 (5 s) | 27 s | 7 267 Mio | 19 687 Mio | 83 °C |

À taille et durée comparables, LTX est **8 à 12 fois plus rapide que Wan** (I2V de 5 s : 27 s contre 243 s) et plus économe en mémoire vive. Le plafond de 1024 px par côté est celui des essais ; une taille plus grande n'a pas été essayée.

## Qualité

Images extraites des vidéos et regardées ; très peu d'essais.

- Scènes d'objets : nettes et plausibles, mais **le mouvement est très faible**, presque une image fixe. Les objets changent d'une vidéo à l'autre : le texte seul reste peu fidèle (des grains à la place des pièces).
- Illustration avec deux personnages, prompt long à plusieurs actions : les visages deviennent plus réalistes que le dessin d'origine, les objets demandés sont remplacés par d'autres, et l'action n'est pas jouée. Wan tient mieux le dessin mais déforme la scène : **aucun des deux ne convient à ce cas sans travail de prompt**, non essayé.

## Recette de la chaîne complète

`scripts/recipe-comfyui.mjs` : pile Compose, agent en release, huit opérations publiées, puis les jobs par l'API cliente. Fichiers LTX placés d'avance dans le dossier de données, vérifiés par l'agent.

| Opération | Durée, de la soumission au résultat |
|---|---|
| texte vers vidéo LTX, 768×512, 49 images | 22 s |
| image vers vidéo LTX, 768×512, 49 images | 22 s |

Les six autres opérations (images et Wan) ont réussi dans la même exécution.

## Tests automatiques

Les manifestes livrés sont validés par `npm run check` (contrat des opérations, mapping, dépendances de modèles). Aucun code n'a changé pour ce ticket. Les mesures se rejouent avec `cargo test -p renderhub-agent --lib measure_the_cases -- --ignored`, qui demande un GPU et ne tourne pas en CI.

## Limites

- Un seul PC ; une seule exécution par cas.
- Le téléchargement des 11,5 Go par l'agent n'a pas été essayé : les fichiers ont été placés d'avance et leurs empreintes vérifiées.
- Pas de son, pas de progression remontée pendant le calcul.
- Pas d'enchaînement de clips : RH-32 pour l'extraction d'images et la concaténation.
- Pas de mode « première et dernière image » : les nœuds natifs de clés (`nodes_lt_keyframes`) existent et pourraient le permettre ; non essayés.
