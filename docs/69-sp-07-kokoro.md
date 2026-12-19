# SP-07 — Kokoro en français

État : **terminé, résultat négatif pour la qualité**. La voix `ff_siwis` est intelligible mais n'est pas retenue comme voix par défaut. AC-18 n'est pas déclaré couvert.

## Environnement

| Élément | Valeur |
| --- | --- |
| Machine | PC de l'exploitant, sur secteur, mode « Utilisation normale » |
| Windows | build 26300 |
| Processeur, RAM | Intel Core i9-13900HX, 31,7 Go |
| GPU | RTX 4070 Laptop 8 Go, pilote 621.01 |
| Python | 3.12.10 (`kokoro` 0.9.4 exige Python < 3.13) |
| Paquets | [requirements.txt](../prototypes/sp07/requirements.txt) : `torch` 2.9.1+cu126, `kokoro` 0.9.4, `misaki` 0.9.4 |
| Modèle | `hexgrad/Kokoro-82M`, révision `f3ff3571791e39611d31c381e3a41a3af07b4987` |

Empreintes recalculées sur les fichiers téléchargés ; les deux premières sont identiques à celles de [SP-12](31-sp-12-inventaire-dependances.md).

| Fichier | SHA-256 |
| --- | --- |
| `kokoro-v1_0.pth` | `496dba118d1a58f5f3db2efc88dbdc216e0483fc89fe6e47ee1f2c53f18ad1e4` |
| `voices/ff_siwis.pt` | `8073bf2d2c4b9543a90f2f0fd2144de4ed157e2d4b79ddeb0d5123066171fbc9` |
| `config.json` (2 351 octets) | `5abb01e2403b072bf03d04fde160443e209d7a0dad49a423be15196b9b43c17f` |

Le script [kokoro_fr.py](../prototypes/sp07/kokoro_fr.py) produit les échantillons et `mesures.json`, avec Hugging Face hors ligne. Les fichiers audio ne sont pas versionnés.

```powershell
python kokoro_fr.py <dossier du modèle> <dossier de sortie>
```

## Mesures

Texte commun du [protocole](26-phase-0-prototypes.md) : 14,4 s d'audio, mono 24 kHz.

| | Processeur | GPU |
| --- | --- | --- |
| Chargement du modèle | environ 1 s | 1 à 2 s |
| Première synthèse | 2,6 s | 1,1 s |
| Synthèses suivantes | 2,5 à 2,6 s | 0,2 s |
| Rapport calcul / durée audio | 0,18 | 0,014 |
| VRAM de pointe (allocations PyTorch) | — | 823 à 956 Mio |

Le processeur suffit (plus de cinq fois le temps réel) et laisse la VRAM à ComfyUI.

**Répétabilité.** Sans graine, deux synthèses ont la même durée mais pas les mêmes échantillons (écart jusqu'à 0,34 pleine échelle). Avec `torch.manual_seed` avant chaque synthèse, elles sont identiques sur un même appareil. RH-28 doit enregistrer la graine.

**Texte long.** Le texte commun répété huit fois est découpé en cinq blocs à des fins de phrase, sans perte de texte. Il dure 99,9 s au lieu de 115 s : le débit est plus rapide sur de longs blocs. Découper la narration en segments de deux à quatre phrases.

## Prononciation

Jugée sur les phonèmes produits, **à confirmer à l'oreille**.

| Écriture | Lu | Verdict |
| --- | --- | --- |
| `2 850 euros` (espace ordinaire), `2850 euros` | deux mille huit cent cinquante euros | correct |
| `2 850 euros` avec espace insécable (U+00A0 ou U+202F) | deux, huit cent cinquante euros | **faux** |
| `1 250 000 euros` (espaces ordinaires) | un million deux cent cinquante mille euros | correct |
| `8 %`, `8 pour cent` | huit pour cent | correct |
| `12,50 €` | douze, cinquante euro | **faux** |
| `2 850 €` | « euro » avec un e muet au lieu de « eu » | à écouter |
| `-75 €` | soixante-quinze euros : le signe disparaît | **faux** |
| `le 1er mars 2026`, `le 15 mars 2026` | correct | correct |
| `le 15/03/2026` | quinze, zéro trois, deux mille vingt-six | **faux** |
| `12 euros 50`, `moins 75 euros` | douze euros cinquante, moins soixante-quinze euros | correct |

**Conséquence pour RH-28 :** normaliser le texte avant la synthèse. Espaces insécables dans les nombres remplacées ou supprimées, `€` écrit « euros », décimales écrites « 12 euros 50 », signe négatif écrit « moins », dates écrites avec le nom du mois. Les espaces insécables sont l'usage typographique français : un texte soigné déclenche l'erreur.

## Écoute

Notes de 1 à 5 données par l'exploitant le 19/12/2026 sur les échantillons.

| Critère | Note |
| --- | --- |
| Naturel | 2 |
| Intelligibilité | 5 |
| Prononciation des montants | 1 |
| Prosodie | 1 |
| Pauses | 1 |
| Cohérence de la voix | 2 |

Moyenne : 2 sur 5. Les échantillons envoyés comprenaient volontairement des écritures mal lues ; la note des montants n'est pas détaillée par échantillon.

**Décision :** `ff_siwis` n'est pas retenue comme voix par défaut. Kokoro reste un moteur possible, sans rôle principal tant qu'une autre voix ou un autre réglage n'a pas été validé à l'écoute. La normalisation du texte corrigerait des erreurs de lecture, pas la prosodie ni les pauses. La voix par défaut se choisira après SP-08 (Chatterbox).

## Droits

- Modèle et code : Apache-2.0. Voix `ff_siwis` : entraînée sur SIWIS (CC BY 4.0), attribution requise. Voir [SP-12](31-sp-12-inventaire-dependances.md).
- `phonemizer-fork` (GPL-3.0) et la bibliothèque espeak-ng embarquée par `espeakng-loader` sont installés depuis PyPI sur le worker. RenderHub ne doit pas les redistribuer.
- Les licences des autres dépendances Python n'ont pas été revues une à une ; à faire en RH-28 avant de figer l'installation.

## Limites

- Une seule voix française : le critère « plusieurs voix » du ticket ne peut pas être satisfait avec des voix françaises.
- L'environnement occupe 4,9 Go sur disque, surtout PyTorch CUDA.
- Aucun clonage : Kokoro ne le propose pas.
