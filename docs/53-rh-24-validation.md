# RH-24 — adaptateur ComfyUI et workflows image

État : **en cours**. L'adaptateur et les quatre workflows image sont écrits et essayés sur GPU. Il manque le manifeste qui installe ComfyUI lui-même (AC-05).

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

## Recette du 17 décembre 2026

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

Manifestes livrés et règles de mapping, déploiement, contenu de la réservation, substitution des valeurs, suivi d'un faux ComfyUI et lecture de sa sortie. `npm run check` 27, `npm run test:db` 84, `npm run check:agent`, `test:compose-e2e` et `test:agent-e2e` (11) réussis.

## Reste à faire et limites

- **Pas de manifeste d'installation de ComfyUI** : interpréteur, roues PyTorch CUDA épinglées par empreinte et archive du moteur restent à assembler. Sans lui, un agent n'annonce aucune de ces opérations.
- La recette appelle l'adaptateur directement : la chaîne serveur → agent → ComfyUI réel n'a pas été jouée en une fois.
- Version essayée différente de la révision relevée en SP-12 (0.49.0).
- L'installation des modèles par l'agent n'a pas été essayée avec ces téléchargements réels.
- Seule une sortie PNG unique est lue : les vidéos relèvent de RH-25.
- La taille d'une image source n'est pas bornée pour la retouche et l'agrandissement ; la retouche attend des dimensions multiples de 8.
- Un autre programme local pourrait joindre le port de ComfyUI pendant un job.
- `logs/comfyui.log` ne garde que le dernier job.
