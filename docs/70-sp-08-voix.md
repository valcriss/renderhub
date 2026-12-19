# SP-08 — voix françaises à partir d'une voix de référence

État : **terminé**. Qwen3-TTS est nettement préféré à l'écoute. Aucun moteur n'est encore intégré : AC-18 n'est pas déclaré couvert.

## Périmètre

Le ticket cite Chatterbox et ElevenLabs. Le 19/12/2026, l'exploitant a demandé d'élargir la comparaison, y compris à des licences non commerciales, pour juger d'abord à l'oreille. ElevenLabs n'a pas été essayé (aucune clé fournie). Voxtral TTS et Fish S2 Pro n'ont pas été essayés : leurs poids (8 et 9 Go) dépassent la carte de 8 Go.

## Protocole

- Voix de référence : celle de l'exploitant, 11 s, enregistrée par lui. L'enregistrement et les sorties ne sont pas versionnés.
- Même texte commun que [SP-07](69-sp-07-kokoro.md), plus « Il vous reste 12,50 €, et non -75 €, au 15/03/2026. », sans normalisation.
- Réglages par défaut de chaque moteur, graine 1234, volume égalisé.
- Écoute à l'aveugle (lettres A à D), correspondance révélée après les notes.
- PC de SP-07 : RTX 4070 Laptop 8 Go, Python 3.12.10, `torch` 2.6.0+cu124, un environnement par moteur.

## Écoute

Notes de 1 à 5 données par l'exploitant.

| Critère | Qwen3-TTS | Chatterbox | XTTS-v2 | F5-TTS français |
| --- | --- | --- | --- | --- |
| Naturel | 4 | 3 | 1 | 1 |
| Intelligibilité | 5 | 3 | 3 | 1 |
| Prononciation des montants | 4 | 1 | 1 | 1 |
| Prosodie | 4 | 2 | 1 | 1 |
| Pauses | 4 | 2 | 2 | 2 |
| Ressemblance avec la voix | 5 | 3 | 3 | 3 |
| **Moyenne** | **4,3** | **2,3** | **1,8** | **1,5** |

Kokoro, sans clonage, avait obtenu 2,0 ([SP-07](69-sp-07-kokoro.md)).

## Mesures

| | Qwen3-TTS | Chatterbox | XTTS-v2 | F5-TTS français |
| --- | --- | --- | --- | --- |
| Chargement | 7 s | 14 s | 15 s | 10 s |
| Texte commun : calcul / audio | 29,6 / 13,4 s | 23,8 / 13,4 s | 8,5 / 16,4 s | 6,5 / 13,9 s |
| Phrase des montants : calcul / audio | 13,2 / 6,0 s | 7,6 / 7,4 s | 2,4 / 6,3 s | 3,3 / 3,4 s |
| VRAM de pointe (allocations PyTorch) | 4,7 Gio | 3,6 Gio | 2,0 Gio | 0,8 Gio |

Une seule exécution par texte, première synthèse comprise. Qwen3-TTS a tourné sans `flash-attn`, avec l'attention `sdpa` de PyTorch ; il demande environ deux secondes de calcul par seconde d'audio.

## Moteurs et droits

| Moteur | Paquet | Modèle et révision | Licence des poids |
| --- | --- | --- | --- |
| Qwen3-TTS | `qwen-tts` 0.1.1 | `Qwen/Qwen3-TTS-12Hz-1.7B-Base` `fd4b254389122332181a7c3db7f27e918eec64e3` | Apache-2.0 |
| Chatterbox | `chatterbox-tts` 0.1.7 (poids `v2`) | `ResembleAI/chatterbox` `5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18` | MIT |
| XTTS-v2 | `coqui-tts` 0.29.0 | `coqui/XTTS-v2` `6c2b0d75eae4b7047358e3b6bd9325f857d43f77` | Coqui Public Model License, non commerciale |
| F5-TTS | `f5-tts` 1.2.0 | `RASPIAUDIO/F5-French-MixedSpeakers-reduced` `bcad6ae266c8406dc572b33d1d6ffced4db114fe` | CC BY-NC 4.0 |

Licences relevées sur les fiches des modèles. Les dépendances Python n'ont pas été revues une à une.

Fichiers principaux, empreintes calculées après téléchargement (liste complète dans [empreintes.json](../prototypes/sp08/empreintes.json)) :

| Fichier | Octets | SHA-256 |
| --- | --- | --- |
| `qwen/model.safetensors` | 3857413744 | `38fc7fc51c5e776e840414b6fd443962e9411b9654888fd7913e4da643cb857c` |
| `qwen/speech_tokenizer/model.safetensors` | 682293092 | `836b7b357f5ea43e889936a3709af68dfe3751881acefe4ecf0dbd30ba571258` |
| `chatterbox/t3_mtl23ls_v2.safetensors` | 2143989752 | `b1237586127ce98e7800a68e49938eb5092846862aabcb6e17b2fda7889a6c75` |
| `chatterbox/s3gen.pt` | 1057165844 | `9b9ff07e60b20c136e2b1b3d7563a24604e8d2c4c267888d1ee929dd0151d2a3` |
| `xtts/model.pth` | 1867929118 | `c7ea20001c6a0a841c77e252d8409f6a74fb423e79b3206a0771ba5989776187` |
| `f5/model_last_reduced.pt` | 1348767438 | `812347d5dcd375e5d84fd3cb156468ca4ee99bd6fbe29d86f487a3c964b69e34` |

## Reproduire

Un environnement par moteur, avec les fichiers `requirements-*.txt` de [prototypes/sp08](../prototypes/sp08/). Puis :

```powershell
python download.py <dossier de travail>
python voices.py qwen <dossier de travail>
python blind.py <dossier de travail>
```

## Limites

- Un seul auditeur, une seule voix de référence, un texte commun et une phrase.
- Réglages par défaut : les mauvais résultats, surtout ceux de F5-TTS, peuvent venir en partie de la configuration et ne condamnent pas le modèle.
- La phrase des montants n'est pas parfaite, même avec Qwen3-TTS : la normalisation décrite en SP-07 reste à faire.
- La tenue sur une narration longue n'a pas été essayée.
- Le clonage exige le consentement enregistré de la personne ([licences](adr/0002-moteurs-et-licences.md)).

## Suite pour RH-28

Qwen3-TTS n'est pas dans la décision D31. L'ajouter comme moteur vocal demande une décision de l'exploitant.
