# RH-28 — profils de voix et synthèse avec Qwen3-TTS

État : terminé, **qualité de la sortie à confirmer à l'écoute**. Le ticket, intitulé « Profils de voix et Kokoro », est réalisé avec Qwen3-TTS à la demande de l'exploitant du 19/12/2026, après [SP-07](69-sp-07-kokoro.md) et [SP-08](70-sp-08-voix.md). Kokoro n'est pas intégré.

## Réalisation

| Élément | Réalisation |
|---|---|
| Profil de voix | une application, un nom, `fr`, un enregistrement (asset WAV, MP3, FLAC ou Ogg, 20 Mio au plus), son texte exact, la personne qui a consenti ; immuable, seulement désactivable |
| Isolation | un job ne nomme qu'une voix de son application ; `GET /voice-profiles` ne montre à un client que les siennes, sans enregistrement ni texte |
| Consentement | refusé sans consentement explicite ; la désactivation annule les jobs en attente, demande l'arrêt de ceux en cours et interdit les suivants |
| Enregistrement protégé | il ne peut pas être supprimé tant qu'une voix active s'en sert |
| Schéma de synthèse | `qwen3tts.text-to-speech` : `text` (5 000 caractères au plus), `voiceProfileId`, `seed` ; sortie `audio/wav` |
| Texte | normalisé par le serveur (milliers, montants en euros, signe négatif, pour cent, dates en chiffres) puis découpé en segments de 300 caractères au plus ; le texte du client reste enregistré tel quel |
| Agent | adaptateur `qwen3tts` : un processus par job, texte transmis par fichier, modèle lu sur disque, mémoire vidéo libérée à la fin |
| Installation | manifestes de [catalog/qwen3tts](../catalog/qwen3tts/) : Python 3.12.16, 87 paquets et le modèle, tous épinglés par taille et SHA-256 |
| Console | écran « Voix » : créer, écouter l'enregistrement, générer et écouter un échantillon, désactiver |

`qwen-tts` déclare le paquet `sox`, publié seulement en sources, que l'installateur ne compile jamais. Le manifeste porte `python.completeLock` (installation sans résolution de dépendances, la liste étant complète) et le programme de synthèse remplace le module `sox`, inutile à ce modèle.

## Essai réel du 19/12/2026

`scripts/recipe-qwen3tts.mjs` : pile Compose jetable, agent compilé en release, manifestes livrés, voix de l'exploitant enregistrée par lui. PC : Windows 11 build 26300, RTX 4070 Laptop 8 Go, pilote 621.01.

| Étape | Résultat |
|---|---|
| Installation par l'agent (Python et paquets téléchargés, modèle déjà sur le disque et vérifié) | environ 6 minutes |
| Texte commun, premier job | 99 s pour 14,8 s d'audio |
| Phrase des montants | 24 s pour 6,4 s d'audio |
| Texte long (texte commun trois fois) | 97 s pour 42,7 s d'audio |
| Échantillon demandé depuis le serveur, écoute dans la console | 7,4 s, lisible |

La durée d'un job comprend le chargement du modèle, fait à chaque fois. La mémoire vidéo observée pendant une synthèse était d'environ 4,7 Gio.

L'essai a trouvé deux défauts, corrigés : l'installation échouait sur `sox` ; le serveur ne proposait à l'agent que les opérations à workflow ComfyUI, si bien qu'aucune synthèse ne démarrait.

## Vérification

`npm run check`, `npm run test:db`, `npm run check:agent`, `npm run test:agent-e2e` réussis. L'écran a été essayé dans le navigateur sur la pile d'essai : création d'une voix, écoute de l'échantillon.

## Limites

- L'adresse du fichier d'exigences n'est valide qu'une fois le commit poussé sur `main`. L'essai l'avait placé d'avance dans le dossier de l'agent.
- Le téléchargement du modèle par l'agent (4,5 Go) n'a pas été rejoué.
- Les licences des 87 paquets Python n'ont pas été revues une à une.
- La durée et la qualité de l'enregistrement ne sont pas contrôlées par le serveur ; seules les 30 premières secondes sont lues.
- Une voix désactivée dont l'enregistrement a servi à un job ne permet pas de supprimer celui-ci : l'historique des jobs protège ses entrées.
- La normalisation ne couvre ni les abréviations, ni les sigles, ni les autres monnaies. Le français est la seule langue.
- Les fichiers produits ne portent aucun marquage de voix synthétique.
