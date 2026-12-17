# RH-24 — adaptateur ComfyUI et workflows image

État : terminé. L'agent installe ComfyUI et les modèles, puis exécute les quatre opérations image demandées par l'API (AC-05, AC-06, partie image d'AC-17).

## Fonctionnement

- Une opération `comfyui` porte son `workflow` (format API de ComfyUI) et son `mapping`, écrits par l'administrateur et figés à la publication. Le serveur refuse un mapping vers une entrée absente ou vers un lien entre nœuds.
- La réservation d'un job transmet à l'agent le workflow de la version figée. Le déploiement lui indique les opérations possibles ; il n'annonce que celles dont le provider et les modèles sont installés.
- Pour chaque job, l'agent lance un ComfyUI sur un port de boucle locale, sans custom node ni nœud d'API payante, avec ses propres dossiers, puis l'arrête. La mémoire vidéo est ainsi libérée et une annulation arrête le calcul. Ses processus meurent avec l'agent (job object Windows).
- Une valeur du client ne remplace qu'un littéral désigné par le mapping.

Les manifestes livrés, en brouillon, sont dans [`catalog/comfyui/`](../catalog/comfyui) :

| Opération | Modèle | Contenu |
|---|---|---|
| `comfyui.text-to-image` | SDXL base 1.0 | 512 à 1536 px, 1024 par défaut |
| `comfyui.image-to-image` | SDXL base 1.0 | source ramenée à un mégapixel, force réglable |
| `comfyui.image-inpaint` | SDXL base 1.0 | zone désignée par le canal rouge d'un masque |
| `comfyui.image-upscale` | Real-ESRGAN x4plus | ×4 |

Sans `seed`, la graine du workflow (0) est utilisée : la même demande redonne la même image.

## Installation de ComfyUI

[`catalog/comfyui/providers/comfyui.json`](../catalog/comfyui/providers/comfyui.json) décrit 91 fichiers, 3,0 Go : Python 3.13.18 autonome (astral-sh/python-build-standalone, licence PSF), l'archive de ComfyUI 0.49.0 à la révision de SP-12 (GPL-3.0), PyTorch 2.14.1 CUDA 13.0, torchvision 0.29.1 et leurs dépendances depuis PyPI. Chaque fichier est épinglé par taille et SHA-256 ; [les exigences](../catalog/comfyui/requirements-0.49.0.txt) imposent les mêmes empreintes à pip, sans index. Les roues ont été résolues avec ce Python, téléchargées, puis leurs empreintes recalculées et comparées à celles publiées quand elles l'étaient. Rien n'est redistribué par RenderHub. Les licences de chacune des 88 roues n'ont **pas** été revues.

Le fichier d'exigences est servi par GitHub depuis `main` : il ne doit jamais être modifié, une nouvelle version prend un nouveau nom.

## Recette de la chaîne complète

`scripts/recipe-comfyui.mjs`, manuel, sous Windows avec Docker et un GPU : pile Compose, agent compilé en release, manifestes livrés importés et publiés, installation par l'agent, puis les quatre jobs par l'API cliente.

Dossier de données pré-rempli avec les fichiers déjà téléchargés, sauf les deux archives et cinq petites roues que l'agent a pris à la source. Installation, extraction et environnement : 385 s.

| Opération, job déjà installé | Durée, de la soumission au résultat | Sortie |
|---|---|---|
| texte vers image | 26 s (56 s à la première exécution) | 1,5 Mo |
| image vers image | 28 s | 1,5 Mo |
| retouche, masque envoyé par le client | 28 s | 1,5 Mo |
| agrandissement | 22 s | 16 Mo |

Pic de mémoire vidéo : 7 081 Mio sur 8 188. Chemin le plus long installé : 175 caractères sous le dossier de données, soit 219 avec l'emplacement par défaut sur ce PC (limite Windows usuelle : 260).

## Recette de l'adaptateur seul, du 17 décembre 2026

RTX 4070 Laptop, 8 188 Mio, pilote 621.01 ; ComfyUI **0.37.0** portable déjà présent sur le PC ; poids téléchargés depuis les sources des manifestes, empreintes SHA-256 recalculées.

| Opération | Durée, lancement compris | Sortie |
|---|---|---|
| texte vers image (premier chargement) | 69 s | 1024×1024 |
| image vers image | 25 s | 1024×1024 |
| retouche | 25 s | 1024×1024 |
| agrandissement | 18 s | 4096×4096, 16 Mo |

Pic de mémoire vidéo observé sur la série : 6 985 Mio (relevé chaque seconde). Les quatre images ont été regardées : contenu conforme ; une légère trace rectangulaire sous la zone retouchée.

La recette a révélé que ComfyUI exige un dossier utilisateur existant ; corrigé. Pour la rejouer : `cargo test -p renderhub-agent --lib the_shipped_workflows -- --ignored`, variables décrites dans [`comfy/tests.rs`](../apps/agent/src/comfy/tests.rs).

## Tests automatiques

Manifestes livrés et règles de mapping, déploiement, contenu de la réservation, substitution des valeurs, suivi d'un faux ComfyUI et lecture de sa sortie. `npm run check` 28, `npm run test:db` 84, `npm run check:agent`, `test:compose-e2e` et `test:agent-e2e` (11) réussis.

## Limites

- Essayé sur un seul PC. Ni l'installation sur un Windows vierge (runtime Visual C++), ni un nom d'utilisateur long n'ont été essayés.
- Le téléchargement intégral des 3 Go et des modèles par l'agent n'a pas été rejoué : l'essentiel était déjà sur le disque, et vérifié par empreinte.
- L'adresse du fichier d'exigences n'est valide qu'une fois le commit poussé sur `main` ; à vérifier après l'envoi.
- Le moteur de la première recette ci-dessus était un ComfyUI 0.37.0 ; la chaîne complète utilise la 0.49.0.
- Seule une sortie PNG unique est lue : les vidéos relèvent de RH-25.
- La taille d'une image source n'est pas bornée pour la retouche et l'agrandissement ; la retouche attend des dimensions multiples de 8.
- Un autre programme local pourrait joindre le port de ComfyUI pendant un job.
- `logs/comfyui.log` ne garde que le dernier job.
