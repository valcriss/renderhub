# RH-34 — moteur de rendu Remotion

État : terminé. RenderHub produit une vidéo MP4 à partir d'une [composition JSON](../contracts/composition.schema.json), sur un agent qui installe lui-même le moteur.

## Réalisation

| Élément | Réalisation |
|---|---|
| Opération | `remotion.video` : entrée `composition`, sortie unique `video/mp4`, sans workflow ni modèle |
| Manifeste | [catalog/remotion](../catalog/remotion/) : Node.js 26.13.0, Chrome Headless Shell 158.0.8127.2 et 171 paquets npm, tous épinglés par taille et SHA-256 (235 Mo) |
| Installation | nouveau bloc `node` des manifestes de provider : paquets décompressés dans `node_modules` sans exécuter aucun de leurs scripts, puis import de contrôle |
| Rendu | un processus par job, fermé avec son navigateur ; images, vidéos, textes, formes, graphiques en barres, courbe et secteurs, animations, fondus et glissements, pistes audio avec fondus, sous-titres |
| Clip trop court | arrêt sur la dernière image (par défaut), boucle ou disparition |
| Médias | recopiés sous des noms choisis par l'agent ; seuls les types acceptés par le serveur sont ouverts ; le navigateur les décode, sans repli sur FFmpeg |

`remotion.media`, d'où vient le navigateur de rendu, rejoint les hôtes de téléchargement autorisés par défaut, avec l'accord de l'exploitant.

Licence : Remotion n'est pas redistribué. Il ne s'installe que si un administrateur publie le manifeste en acceptant sa licence et l'affecte à un worker ; cette publication vaut déclaration d'éligibilité.

## Essai réel du 20/12/2026

`scripts/recipe-remotion.mjs` : pile Compose jetable, agent compilé en release, manifestes livrés, médias fictifs de [SP-09](72-sp-09-remotion.md) (image en PNG, la console refusant le SVG). PC : Windows 11 build 26300, processeur à 32 threads, RTX 4070 Laptop 8 Go.

| Étape | Résultat |
|---|---|
| Installation par l'agent, téléchargements compris | 36 s |
| 30 s en 1080p | job de 23 s (55 s au tout premier), 900 images, 6 repères, écart de 0,2 ms au plus |
| 5 min en 1080p | job de 175 s, 9 000 images, 60 repères, écart de 0,2 ms au plus |
| Portrait 360×640 : arrêt sur image, disparition, valeurs négatives, courbe, trait | 8 s, images contrôlées |
| Annulation pendant un rendu | job annulé, aucun navigateur laissé ouvert |

L'essai a trouvé qu'un média illisible était classé « plantage du moteur » et donc réessayé. Après correction, une vidéo, un son et une image tronqués sont refusés comme requête invalide ; vérifié en lançant le programme de rendu installé, sans rejouer toute la recette. De la même façon : le son d'une vidéo incluse suit son point de coupe. La taille des libellés de graphique, réduite après l'essai, n'a pas été revue à l'image.

## Vérification

`npm run check`, `npm run test:db`, `npm run check:agent`, `npm run test:agent-e2e`, `npm run test:compose-e2e` réussis.

## Limites

- Le navigateur de rendu s'exécute sans bac à sable, et il décode des fichiers fournis par les clients.
- Aucune protection contre la saturation audio : les volumes des pistes s'additionnent.
- Les polices génériques dépendent du poste.
- Un trait est un rectangle mince : horizontal ou vertical seulement.
- Le rendu se fait à la taille et à la cadence de la composition : profils, aperçu, haute qualité et concurrence réglable relèvent de RH-35.
- L'assemblage du code est refait à chaque job.
- Les licences des 171 paquets npm n'ont pas été revues une à une.
- Un seul poste ; aucun essai d'installation sur un Windows vierge.
