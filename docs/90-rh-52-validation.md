# RH-52 — MiniMax H3 image vers vidéo : validation

État : **essais GPU réussis, ticket non clos** (23 décembre 2026). L'exploitant a demandé l'ajout avant la release publique, avec retrait si cela n'aboutit pas.

## Autorisation

La [licence MiniMax H3](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE) exclut l'Union européenne, le Royaume-Uni, la Corée du Sud et les États-Unis, y compris pour les essais et les vidéos produites. L'exploitant signale un retour encourageant de MiniMax. **Aucune autorisation écrite n'est à ce jour enregistrée** : les opérations restent en brouillon et ne doivent pas être publiées pour un territoire exclu.

## Livré

- Modèle `minimax-h3-fl2va` 1.0.0 : cinq fichiers aux révisions et empreintes épinglées (environ 44 Go), avec la LoRA turbo de lightx2v. Aucun fichier redistribué.
- Opérations `comfyui.minimax-image-to-video` et `comfyui.minimax-first-last-to-video` : 56, 73, 124, 243 ou 362 images à 24 images par seconde, son généré. Deux opérations, car un workflow figé ne peut pas rendre la dernière image facultative.
- Aucun code d'agent ni de serveur modifié. Le banc d'essai GPU accepte une seconde image et le script de recette ne publie pas MiniMax.

## Mesures

PC de l'exploitant : 8 Go de mémoire vidéo, 32 Go de mémoire vive. ComfyUI 0.49.0 installé par l'agent, fichiers déjà présents sur le PC et vérifiés par empreinte. 8 étapes, graine 7, image source de la recette RH-50. Durée de bout en bout d'un job, chargement compris.

| Format | Durée de la vidéo | Calcul |
|---|---|---|
| 832 × 480 | 2,3 s | 1 min 44 |
| 832 × 480, première et dernière image | 2,3 s | 2 min 14 |
| 832 × 480 | 5 s | 3 min 27 |
| 832 × 480 | 10 s | 10 min 05 |
| 832 × 480 | 15 s | 18 min 26 |
| 1344 × 768 | 2,3 s | 5 min 21 |

Pics relevés toutes les cinq secondes : 7,4 Go de mémoire vidéo et **31 Go de mémoire vive sur 32**, à 15 s.

## Constats

- L'image source, les personnages et le style sont nettement mieux conservés qu'avec LTX ou Wan sur le même visuel. Avis de l'exploitant sur le premier essai : « la vidéo est top ».
- Sur 10 s et 15 s, le prompt est suivi : un bocal apparaît, des pièces y tombent, les personnages se regardent et le cadre se rapproche.
- La dernière image est respectée, défauts compris (l'image d'essai venait de Wan et portait des taches colorées).
- La mémoire vive est presque pleine : un PC de 32 Go chargé par d'autres programmes peut échanger sur disque ou échouer.

## Chaîne complète

Essai du 23 décembre 2026 sur `renderhub.asterie.eu` et le PC de l'exploitant.

| Étape | Résultat |
|---|---|
| Modèle importé puis publié | licence acceptée et publication faites par l'exploitant |
| Installation par l'agent | 41,4 Gio téléchargés et vérifiés en 4 minutes environ |
| Job depuis le Playground (brouillon, 2,3 s, 832 × 480) | vidéo reçue et lisible en 2 min 22 |
| Annulation d'un job de 5 s en plein calcul | « Annulé » en quelques secondes ; mémoire vidéo à 0, plus de processus ComfyUI |

L'opération reste en **brouillon** : le Playground la teste, les applications et les clients MCP ne la voient pas.

Constats :

- Pendant l'installation, la console n'indique ni pourcentage ni volume reçu : l'agent ne signale que « en cours d'installation », « installé » ou « en échec ».
- La fiche du worker affiche « Insuffisant : ram », car le modèle déclare 32 Gio et Windows en voit 31,7. La mention est indicative et ne bloque rien.

## Non vérifié

- Opération première et dernière image par la chaîne complète (non importée sur le serveur), et appel par MCP.
- Pause, arrêt d'urgence et reprise après redémarrage pendant un job H3.
- 1344 × 768 au-delà de 2,3 s, moins ou plus de 8 étapes, autres graines et autres styles d'image.
- Qualité du son : présent, non évalué.

## État laissé

Modèle publié sur le serveur, opération image vers vidéo en brouillon, modèle installé et demandé dans la configuration de « PC recette » (41,4 Gio).

## Retrait

Retirer le modèle de la configuration du worker, le rendre obsolète et supprimer ses fichiers du PC. Dans le dépôt, supprimer le manifeste de modèle, les deux opérations, ce document et l'exclusion dans `scripts/recipe-budget-setup.mjs`, puis repasser RH-52 à « non commencé ».
