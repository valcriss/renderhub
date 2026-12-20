# RH-35 — profils de rendu, cache, encodeur et mesures

État : **implémenté et essayé** sur le PC cible. Trois profils, repli d'encodeur, parallélisme réglable et caches bornés.

## Livré

`remotion.video` **1.1.0** ajoute deux paramètres ; la version 1.0.0 rend comme avant.

| Profil | Image | Encodage processeur | Carte (débit à 1080p30) |
|---|---|---|---|
| `preview` | côté le plus long ramené à 640 px | CRF 28, `veryfast` | 8 Mb/s × surface |
| `standard` (défaut) | celle de la composition, 1920 px au plus | réglages Remotion | 8 Mb/s |
| `high` | celle de la composition, jusqu'à 3840 px | CRF 15, `slow`, images en JPEG 95 | 16 Mb/s |

- Le serveur refuse à la soumission une composition de plus de 1920 px en `standard`.
- Les durées et la cadence sont toujours celles de la composition : l'aperçu n'est pas rééchantillonné à 24 images par seconde comme le [chapitre 11](11-moteur-remotion.md) le proposait.
- L'administrateur restreint les profils proposés en réduisant la liste du manifeste.
- `encoder: cpu` (défaut) ou `auto` : `auto` essaie NVENC sur une image ; en cas d'échec, à l'essai ou pendant le rendu, le processeur prend le relais et le journal de l'agent le dit.
- Réglages d'un worker (console, « politique ») : `renderConcurrency`, images rendues en parallèle, et `assetCacheMiB`, cache des fichiers reçus.
- **Cache des entrées** : tous moteurs confondus, par empreinte SHA-256, 5 Gio par défaut, les moins récemment utilisés sortant d'abord ; chaque fichier est revérifié avant usage. Un fichier supprimé sur le serveur peut y rester jusqu'à éviction : `0` désactive et vide le cache.
- Caches média de Remotion limités à 1 Gio chacun ; son cache d'assemblage est vidé au-delà de 1 Gio.
- Après une annulation, la suppression des fichiers temporaires est retentée tant que les processus les retiennent : ils restaient auparavant sur le disque.

## Essais du 20/12/2026

PC : Windows 11 build 26300, 32 threads, RTX 4070 Laptop 8 Go. [Recette](../scripts/recipe-remotion.mjs) au travers du serveur et de l'agent, avec la composition fictive de [SP-09](72-sp-09-remotion.md). Les archives étaient déjà sur le disque : leur téléchargement n'a pas été rejoué.

| Rendu | Durée du job | Taille | Pic mémoire | VRAM | Carte |
|---|---|---|---|---|---|
| 30 s standard, premier job | 54 s | 2,5 Mo | 4,1 Go | 0 | 59 °C |
| 30 s aperçu | 15 s | 1,4 Mo | 3,4 Go | 0 | 60 °C |
| 30 s standard, NVENC | 30 s | 5,6 Mo | 3,4 Go | 222 Mio | 60 °C |
| 30 s haute qualité (1080p) | 28 s | 2,8 Mo | 4,2 Go | 0 | 60 °C |
| 30 s standard, une image à la fois | 67 s | 2,5 Mo | 2,2 Go | 0 | 59 °C |
| 6 s haute qualité 2160×3840, NVENC | 27 s | 0,5 Mo | 2,2 Go | 516 Mio | 60 °C |
| 5 min aperçu | 119 s | 13,9 Mo | 4,1 Go | 0 | 62 °C |
| 5 min standard | 243 s | 26,6 Mo | 5,5 Go | 0 | 63 °C |

- Synchronisation : un flash et un clic par repère, écart maximal 0,2 ms sur les rendus avec son.
- Les jobs suivants ont repris leurs médias dans le cache (6 entrées sur 6 ; la composition, nouvelle à chaque job, est téléchargée).
- Fichier abîmé : `VALIDATION_ERROR`. Annulation : aucun navigateur ni fichier temporaire restant.
- Les 243 s des 5 minutes standard comprennent le relevé de mémoire de la recette, qui lance PowerShell en boucle. Le même rendu, lancé hors agent et sans relevé, prend **168 à 170 s** (175 s à [RH-34](73-rh-34-validation.md)), avec comme sans la limite des caches média.
- Le repli sans carte utilisable repose sur l'essai préalable mesuré à [SP-10](74-sp-10-nvenc.md) ; il n'a pas été rejoué au travers de l'agent.

## Limites

- La haute qualité en 4K n'a été essayée que sur une composition de formes de 6 s : ni durée longue ni vidéo en 4K. À valider avant de la proposer.
- NVENC donne des fichiers deux fois plus lourds sur ces aplats sans gain net : `cpu` reste le défaut.
- La mémoire relevée est la somme des ensembles de travail des processus ; elle compte les pages partagées plusieurs fois.
- Aucune cadence de 24 images par seconde pour l'aperçu.
- L'écran des réglages de la console n'a pas été essayé à la main.
