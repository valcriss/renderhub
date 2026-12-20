# RH-30 — ElevenLabs facultatif

L’opération `elevenlabs.text-to-speech` 1.0.0 s’exécute sur le serveur, sans agent Windows. Elle est désactivée par défaut. Aucun échec de Qwen3-TTS ou de Chatterbox ne déclenche un appel externe. Les échantillons des profils locaux restent locaux.

## Activation par l’exploitant

1. Vérifier les droits sur la voix, les conditions de traitement du texte et le tarif du compte. Prévoir une clé dédiée à la synthèse, avec un plafond adapté. Une seule application RenderHub est autorisée par configuration. Ses clients autorisés à soumettre des jobs pourront engager des frais.
2. Dans l’environnement du serveur, renseigner `ELEVENLABS_APPLICATION_ID` avec son UUID en minuscules et `ELEVENLABS_VOICE_ID` avec la voix déjà disponible chez ElevenLabs. Utiliser la clé maître existante `SECRETS_ENCRYPTION_KEY`, conservée séparément de la sauvegarde PostgreSQL. Laisser `ELEVENLABS_ENABLED=false`.
3. Depuis la racine du projet, alimenter l’entrée standard de `npm run --silent seal:elevenlabs -w @renderhub/server` depuis un gestionnaire de secrets ou un fichier protégé. Avec Compose, utiliser `docker compose exec -T server npm run --silent seal:elevenlabs -w @renderhub/server` après prise en compte des variables. Ne jamais placer la clé API en argument, dans le dépôt ou dans les journaux.
4. Enregistrer uniquement la sortie chiffrée dans la variable sensible `ELEVENLABS_ENCRYPTED_KEY`. Elle est liée à l’application et à la voix. Répéter le chiffrement lors d’une rotation ou d’un changement de voix. Passer explicitement `ELEVENLABS_ENABLED=true` et recréer le serveur. Au démarrage, le serveur publie l’opération et active un unique exécuteur logique si la configuration est valide et l’application active.
5. Pour couper le service, remettre le drapeau à `false` et recréer le serveur. Une demande déjà transmise peut être facturée. Annuler les jobs en attente avant tout changement de voix ou désactivation pour éviter qu’un job en tête bloque la FIFO ou parte après réactivation. Révoquer la clé chez le fournisseur si nécessaire.

## Contrat et limites

Soumettre explicitement l’opération avec `parameters.text` (1 à 2 000 caractères) et `parameters.acceptCost` égal à `true`. La console demande l’accord à chaque nouvelle demande. Utiliser une clé d’idempotence pour une même soumission. Le catalogue est commun aux applications, mais l’admission et l’exécution vérifient l’application autorisée. Le nombre de caractères donne une limite par requête. Le montant dépend du contrat du compte.

L’[API de synthèse](https://elevenlabs.io/docs/api-reference/text-to-speech/convert) reçoit le texte et le modèle `eleven_multilingual_v2` pour la voix configurée. Aucun enregistrement local, profil ou secret RenderHub ne lui est envoyé. La clé ElevenLabs reste côté serveur. Les redirections sont refusées. Délai de réponse maximal de 45 secondes, sortie MP3 limitée à 16 Mio et au plafond global des assets. Vérification et publication atomique utilisent le parcours habituel des sorties.

La file, les baux et les tentatives PostgreSQL existants suffisent, sans migration. Aucun nouvel essai automatique après erreur, interruption ou expiration du bail. La relance générique est refusée. Vérifier la consommation du compte avant de soumettre un nouveau job avec un nouvel accord.

## Validation du 20 décembre 2026

- `npm run check` réussit avec 59 tests, dont l’absence de consentement présélectionné. Chiffrement en ligne de commande et relecture vérifiés avec une valeur aléatoire.
- `npm run test:db` utilise PostgreSQL et le stockage objet locaux avec une réponse HTTP simulée. Contrôles de configuration, application, consentement, limite du texte, FIFO, exclusion mutuelle, publication du MP3, erreur 429, refus de relance et expiration de bail.
- À exécuter uniquement avec une autorisation de dépense et une clé dédiée, la recette réelle doit vérifier l’accès du compte à la voix, la lecture du MP3 et la consommation facturée. Aucun appel payant effectué pendant cette validation.
