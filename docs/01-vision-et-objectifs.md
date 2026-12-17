# Vision et objectifs

## Problème
Plusieurs applications hébergées sur un serveur n'ont pas accès en continu à des ressources GPU. Le PC personnel possède une NVIDIA GeForce RTX 4070 Laptop de 8 Go de VRAM dédiée et un GPU Intel UHD non ciblé. Il est intermittent, doit rester utilisable et n'a pas à être exposé au réseau entrant.

## Solution
Une API asynchrone mutualisée accepte une opération et des paramètres, retourne immédiatement un ID, conserve la demande même si aucun worker n'est disponible et fournit les résultats persistants. Un agent lance les calculs compatibles depuis la session Windows. Le serveur suit exécutions, capacités, modèles, progression et journaux.

## Acteurs
- Administrateur unique : installe, configure, supervise, publie le catalogue, gère les applications et accès, teste.
- Application cliente : soumet et suit ses propres jobs et assets via REST ou MCP ; n'a pas accès au PC ni à l'administration.
- Worker : s'enregistre, applique la configuration, réserve un job, exécute une opération autorisée, remonte progression et résultats.
- Fournisseur externe facultatif : ElevenLabs ; accès serveur uniquement.
- ContentShip : orchestrateur externe ; gère les idées, scénarios, LLM Claude/Codex, découpage, validation humaine, composition, SEO, publication Postiz.

## Cas d'usage de référence
1. ContentShip soumet une image source et un prompt à ComfyUI.
2. ContentShip obtient un ID, puis attend un webhook ou interroge le statut.
3. Le PC peut être éteint ; le job reste en file.
4. Lors de l'ouverture de session, l'agent valide ses capacités et prend le job.
5. Les assets sont persistés ; ContentShip réutilise leur ID pour animer l'image.
6. ContentShip soumet séparément la voix off, la transcription, les transformations et le rendu Remotion JSON.
7. ContentShip valide les résultats et publie ; RenderHub reste ignorant du contexte éditorial.

## Objectifs mesurables
- Soumission indépendante de la disponibilité du GPU ; réponse asynchrone et identifiant déterministe pour les replays idempotents.
- Aucune perte de job confirmé lors d'un redémarrage normal du serveur.
- Jamais deux jobs actifs simultanément sur un même worker.
- Aucun accès d'une application aux assets ou tâches d'une autre.
- Une chaîne minimale d'image, clip, narration, sous-titres, rendu 1080p produite sur le matériel cible et validée manuellement avant release.
- Installation initiale documentée et reproductible sans préinstallation manuelle des moteurs (hors pilotes et prérequis OS).

## Non-objectifs
Édition vidéo avancée, gestion de marques, rédaction LLM, montage éditorial, réseau social, orchestration de pipeline, service de GPU à des clients non fiables, place de marché, garanties de temps de rendu avant benchmark.
