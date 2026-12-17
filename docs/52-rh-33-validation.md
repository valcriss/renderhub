# RH-33 — contrat de composition et validation sémantique

État : terminé côté serveur. Aucun rendu : le moteur Remotion reste à écrire (RH-34).

## Fonctionnement

Une opération du provider `remotion` doit déclarer une entrée `composition`, obligatoire, unique, de type `application/json` ; sinon son manifeste est refusé. Le client envoie la composition comme un asset puis soumet le job avec son identifiant.

À la soumission **et** à chaque nouvel essai demandé, le serveur lit le fichier, le valide contre [composition.schema.json](../contracts/composition.schema.json) puis applique les règles ci-dessous. Une erreur donne 422 avec son emplacement, par exemple `/inputs/composition/scenes/0/layers/1/fontFamily`.

Chaque asset cité doit appartenir à l'application, être prêt et avoir le bon type (`image/`, `video/`, `audio/`). Il devient une entrée du job, nommée `asset:<id écrit dans la composition>` : le worker le reçoit avec les autres entrées, et il ne peut pas être supprimé tant que le job le référence.

## Règles

- Structure fermée : aucune propriété inconnue, ni CSS, ni code, ni adresse.
- Largeur et hauteur paires.
- Identifiants de scène uniques ; calques dans leur scène ; animation pas plus longue que son calque.
- Transitions : `cut` sans durée, dernière scène en `cut`, transition plus courte que les deux scènes, jamais trois scènes superposées.
- Durée = somme des scènes moins les transitions ; pistes audio, fondus et sous-titres à l'intérieur ; sous-titres sans chevauchement.
- Camembert : valeurs positives ou nulles, au moins une non nulle.

## Choix révisables

| Limite | Valeur |
|---|---|
| Fichier | 2 Mio |
| Durée | 600 s |
| Calques | 2 000 |
| Assets distincts | 100 |
| Polices | `sans-serif`, `serif`, `monospace`, tant qu'aucune police n'est fournie (RH-34) |

## Tests

`tests/composition.test.mjs` (règles) et `tests/db/composition.test.mjs` (PostgreSQL et stockage S3 : entrées dérivées, nouvel essai, asset d'une autre application, absent ou du mauvais type, fichier illisible ou trop gros). `npm run check` : 25 réussis ; `npm run test:db` : 84 réussis. Aucune migration.

## Limites

- La durée réelle des médias n'est pas connue : un `trimStartFrame` hors du fichier ne sera détecté qu'au rendu.
- La correspondance entre le canvas et le profil de rendu relève de RH-35.
- Une mise à l'échelle excessive ou un texte qui déborde de sa boîte ne sont pas détectés.
- Le serveur lit le fichier pendant la transaction d'admission ; non mesuré avec un stockage lent.
