# RH-25 et SP-02 — vidéo Wan 2.2 TI2V 5B

État : terminés. Les opérations `comfyui.text-to-video` et `comfyui.image-to-video` produisent un MP4 en 480p sur 8 Gio de mémoire vidéo (partie vidéo d'AC-17). La qualité est limitée, voir plus bas.

## Fonctionnement

- L'adaptateur et le serveur acceptent une sortie unique `image/png` ou `video/mp4` ; la réservation d'un job transmet son type à l'agent.
- Les deux opérations, en brouillon comme celles des images, sont dans [`catalog/comfyui/operations/`](../catalog/comfyui/operations) et n'utilisent que des nœuds fournis avec ComfyUI 0.49.0. Comme pour toute opération, l'administrateur les publie.
- H.264 dans un MP4, 24 images par seconde, **sans son**.

| Paramètre | Valeurs | Par défaut |
|---|---|---|
| `frames` | 49, 73, 97 ou 121 (2 à 5 s) | 73 |
| `width`, `height` | 256 à 864, multiples de 32 | 832×480 |
| `steps` | 10 à 40 | 20 |
| `guidance` | 1 à 8 | 5 |
| `prompt`, `negativePrompt`, `seed` | `prompt` obligatoire | graine 0 |

L'image source de `image-to-video` est recadrée aux dimensions demandées.

## Versions et licence

Fichiers de `Comfy-Org/Wan_2.2_ComfyUI_Repackaged` à la révision `5df3a4a3ed0628002308022198249dbbbd045d09`, Apache-2.0 (revue [SP-12](31-sp-12-licences-provenance.md)), déclarés dans [`wan22-ti2v-5b.json`](../catalog/comfyui/models/wan22-ti2v-5b.json) : modèle `wan2.2_ti2v_5B_fp16` (10,0 Go), VAE `wan2.2_vae` (1,4 Go), encodeur `umt5_xxl_fp8_e4m3fn_scaled` (6,7 Go). Les trois empreintes SHA-256 ont été recalculées sur les fichiers téléchargés et concordent. RenderHub ne les redistribue pas.

## Benchmark manuel (SP-02), 18 décembre 2026

RTX 4070 Laptop, 8 188 Mio, 32 Gio de mémoire vive ; ComfyUI 0.49.0, Python 3.13.18, PyTorch 2.14.1+cu130. Workflows livrés, 20 étapes, lancement et arrêt de ComfyUI compris. Pics relevés toutes les 2 s ; la mémoire vive est celle de tout le PC, alors utilisé par ailleurs.

| Cas | Images | Durée | Mémoire vidéo | Mémoire vive | GPU |
|---|---|---|---|---|---|
| T2V 832×480 | 49 (2 s) | 103 s | 6 945 Mio | 24 993 Mio | 83 °C |
| T2V 832×480 | 121 (5 s) | 228 s | 7 201 Mio | 27 788 Mio | 89 °C |
| I2V 832×480 | 73 (3 s) | 164 s | 6 971 Mio | 27 349 Mio | 89 °C |
| I2V 480×864 | 121 (5 s) | 243 s | 7 561 Mio | 27 666 Mio | 88 °C |
| T2V 1280×704 | 49 (2 s) | 787 s | 7 821 Mio | 30 400 Mio | 88 °C |
| I2V 1280×704 | 121 (5 s) | **arrêté après environ 30 min** | 7 821 Mio | presque saturée | 86 °C |

Le dernier cas avait fini l'échantillonnage (11 min 23 s) ; le décodage n'était pas terminé à l'arrêt. **Le 720p n'est donc pas proposé** : largeur et hauteur sont bornées à 864. Cette borne ne limite pas la surface : 864×864 reste accepté et n'a pas été mesuré.

## Qualité

Images extraites des vidéos et regardées ; appréciation sur très peu d'essais.

- Scènes d'objets : sujet stable et conforme, mouvement faible. Une forme parasite apparaît sur le cas T2V de 5 s.
- Illustration avec deux personnages, prompt long à plusieurs actions : visages et style changent en fin de clip, et une partie des objets demandés manque. **Insuffisant pour ce cas sans autre travail** (prompts courts, une action par clip), non essayé.

## Recette de la chaîne complète

`scripts/recipe-comfyui.mjs` : pile Compose, agent en release, manifestes livrés publiés, puis les six jobs par l'API cliente. Fichiers déjà installés par la recette de RH-24 et fichiers Wan placés d'avance dans le dossier de données : l'agent les a vérifiés, pas téléchargés.

| Opération | Durée, de la soumission au résultat |
|---|---|
| texte vers vidéo, 832×480, 49 images | 91 s |
| image vers vidéo, 832×480, 49 images | 97 s |

Les quatre opérations image ont réussi dans la même exécution (20 à 28 s).

## Tests automatiques

Sortie vidéo lue depuis un faux ComfyUI, type de sortie transmis à la réservation, manifestes livrés. `npm run check`, `test:db`, `check:agent`, `test:compose-e2e` et `test:agent-e2e` réussis. Les mesures se rejouent avec `cargo test -p renderhub-agent --lib measure_the_cases -- --ignored`, variables décrites dans [`comfy/tests.rs`](../apps/agent/src/comfy/tests.rs) ; elles demandent un GPU et ne tournent pas en CI.

## Limites

- Un seul PC, sous charge normale ; températures élevées pendant les séries.
- Le téléchargement des 18 Go par l'agent n'a pas été essayé.
- Aucune progression n'est remontée pendant le calcul : un job de plusieurs minutes paraît immobile.
- Le délai des opérations est de 3 600 s.
- Pas d'enchaînement ni de montage de clips : extraction d'images et concaténation relèvent de RH-32.
