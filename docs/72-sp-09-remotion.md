# SP-09 — essai de Remotion

État : terminé. Une composition JSON du [contrat](../contracts/composition.schema.json), validée par le serveur, est rendue en 1080p30 sur le PC cible : **5 minutes en 2 min 48 s**, image et son synchrones.

## Essai du 19/12/2026

PC : Windows 11 build 26300, processeur à 32 threads, RTX 4070 Laptop 8 Go. Remotion 4.0.550, React 19.3.1, Chrome Headless Shell 158.0.8127.2, FFmpeg livré avec Remotion. L'exploitant a déclaré être éligible à la licence gratuite de Remotion.

Sources : [prototypes/sp09](../prototypes/sp09/), mesures complètes dans [results.json](../prototypes/sp09/results.json). La composition est un budget fictif : titres, image vectorielle, graphiques en barres, en courbe et en secteurs, vidéo incluse en boucle, formes, fondus et glissements, sous-titres, et trois sources sonores (repères, musique synthétique, narration).

```powershell
node prototypes/sp09/composition.mjs D:\renderhub-sp09
```

Puis, dans un dossier contenant `render.mjs`, `src/`, `package.json` et `package-lock.json` après `npm ci` :

```powershell
node render.mjs voix.wav
```

## Résultats

| Rendu | Durée | Images/s | Mémoire en plus | Taille |
|---|---|---|---|---|
| 30 s, 1080p | 17,3 à 17,6 s | 51 | 2,7 à 2,8 Gio | 2,7 Mo |
| 30 s, 1080p, concurrence 1 | 57,9 s | 15,5 | 1,7 Gio | 2,7 Mo |
| 30 s, 1080p, concurrence 8 | 17,0 s | 53 | 3,0 Gio | 2,7 Mo |
| 30 s, 1080p, `gl: angle` | 18,8 s | 48 | 4,0 Gio | 2,6 Mo |
| 30 s, 1080p, cache média de 240 Mo | 23,2 s | 39 | 2,4 Gio | 2,7 Mo |
| 30 s, 1080p, NVENC | 17,2 s | 52 | 2,2 Gio | 4,6 Mo |
| 30 s, aperçu 640×360 | 9,6 s | 94 | 2,3 Gio | 1,7 Mo |
| 5 min, aperçu 640×360 | 92 s | 98 | 3,2 Gio | 17,5 Mo |
| 5 min, 1080p | **168 s** | 54 | 3,5 Gio | 27,7 Mo |
| 5 min, 1080p, NVENC | 166 s | 54 | 2,0 Gio | 50,9 Mo |

- **Synchro :** toutes les cinq secondes, un carré blanc et un clic partagent une image. Relus dans le fichier produit, les 6 repères des rendus de 30 s et les 60 des rendus de 5 minutes sont écartés de 0,2 ms au plus, sans dérive.
- **Format :** H.264 et AAC 48 kHz, nombre d'images exact (900 et 9 000).
- **Ressources :** NVENC ajoute environ 220 Mio de mémoire vidéo ; les autres rendus n'en ajoutent pas. La température relevée du GPU est restée sous 61 °C.
- **Cache :** le premier assemblage du code (« bundle ») prend 6,2 s, le suivant 1,3 s. Le cache média ne descend pas sous 240 Mo, et à ce minimum le rendu est un tiers plus lent.

## Conséquences pour le moteur (RH-34, RH-35)

- La concurrence par défaut convient ; 8 donne le même temps.
- NVENC n'accélère pas ce type de composition, limitée par le dessin des images, et produit des fichiers plus gros. L'encodage logiciel reste le choix par défaut ; la comparaison de qualité relève de SP-10.
- L'encodage a lieu pendant le rendu : il ne reste que 3 s après la dernière image d'une vidéo de 5 minutes.
- L'installation pèse environ 780 Mo (paquets et navigateur).
- Le navigateur de rendu vient de `remotion.media` : cet hôte n'est pas dans la liste autorisée par défaut de l'installateur.

## Limites

- L'aperçu est une réduction à 30 images par seconde, pas les 24 du profil proposé.
- Seule la boucle est traitée pour un clip trop court ; l'arrêt sur image et la disparition restent à écrire.
- La haute qualité 4K n'a pas été essayée.
- La charge et la température du processeur n'ont pas été mesurées.
- Les polices génériques dépendent du poste : aucune police n'est encore livrée.
- Un seul poste, sans autre travail lourd en cours au lancement.
