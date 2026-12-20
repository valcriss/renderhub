# RH-29 — Chatterbox Multilingual sous Windows

Selon [D31](00-decisions.md), Qwen3-TTS reste prioritaire pour les échantillons de la console. Chatterbox est utilisé si seul ce moteur est publié avec une version par défaut. Pour le choisir explicitement, soumettre `chatterbox.text-to-speech` avec `text`, `voiceProfileId` et éventuellement `seed`. Le catalogue est livré en brouillon. Publier dans l’ordre le moteur, le modèle et l’opération de [catalog/chatterbox](../catalog/chatterbox) après revue des licences. Aucune migration de données.

## Profils et sorties

Les deux moteurs partagent les [profils de RH-28](71-rh-28-validation.md). L’administrateur atteste le consentement et associe un enregistrement de l’application au profil. Le serveur vérifie l’application et le profil actif, puis rattache l’enregistrement au job sous le nom `voice.reference`. Le client ne choisit aucun chemin local. La transcription reste requise par le profil commun. Chatterbox utilise le son seul et ne charge aucune voix par défaut.

L’agent décode au plus 30 secondes de référence en mono, refuse moins d’une seconde et demande la narration en français. Le moteur applique Perth à chaque segment. L’agent insère 250 ms de silence entre les segments et écrit un WAV PCM mono 16 bits. La détection du filigrane après transformation du son reste à vérifier.

## Recette du 20 décembre 2026

Sur Windows avec une GeForce RTX 4070 Laptop et le pilote 621.01, lancer `node scripts/recipe-qwen3tts.mjs --chatterbox` avec les variables décrites en tête du script. Utiliser une référence WAV autorisée pour deux lectures et un dossier de données réservé au test. Garder la référence, sa transcription et les résultats hors du dépôt. Sans mot de passe de conservation, la pile Compose locale et ses volumes sont supprimés à la fin.

Les fichiers du moteur et du modèle étaient préchargés sur ce PC. L’essai couvre la vérification des empreintes, l’installation de l’environnement isolé et le parcours serveur-agent. Le téléchargement intégral depuis une machine vierge reste à exécuter. La comparaison porte sur deux jobs distincts de graine 1234 sur la même machine. Elle ne mesure ni la ressemblance ni la qualité de prononciation, évaluées séparément dans [SP-08](70-sp-08-voix.md).

### Résultats

Installation en 427 s. Les deux lectures autorisées de « Vous mettez de côté 75 euros pour les vacances. » ont pris 38 s puis 26 s. Les WAV sont identiques octet par octet (préfixe SHA-256 `903fa3550053`), chacun avec 112 320 échantillons à 24 kHz, soit 4,68 s. Le détecteur Perth 1.0.1 donne 1,0 sur le premier WAV intact. Aucun audio publié.

`npm run check` réussit avec 58 tests et `npm run test:db` avec 144 tests, dont l’isolation des profils, le refus après désactivation et la priorité de Qwen3-TTS. `npm run check:agent` réussit, y compris le refus d’un job Chatterbox sans référence. Les tests Rust ignorés par défaut ne sont pas tous couverts par cette recette.

## Provenance

Le manifeste fixe les URL, tailles et SHA-256 de CPython 3.12.16, des 112 paquets Windows et du fichier de dépendances. Les cinq fichiers du modèle MIT proviennent de la révision `5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18` de ResembleAI/chatterbox. La version 0.1.7 charge les poids v2 et les fichiers Torch avec `weights_only=True`. Ne pas substituer les poids v3 de l’inventaire exploratoire [SP-12](31-sp-12-inventaire-dependances.md).

Chatterbox 0.1.7 et resemble-perth 1.0.1 déclarent la licence MIT. Les dépendances gardent leurs propres licences, notamment pykakasi sous GPLv3+ et soxr sous LGPL 2.1 ou ultérieure. Aucun paquet ni poids n’est redistribué. Réexaminer ces licences avant tout regroupement des binaires.
