# RH-50 — plan de la recette de bout en bout

Plan du 23 décembre 2026, validé et exécuté. Résultats dans la [validation](89-rh-50-validation.md).

## Objet

Un client externe fictif, qui ne passe que par l'API publique avec sa clé, produit une courte vidéo de budget fictive : image, clip, narration, sous-titres, composition, fichier final (AC-27). L'orchestration reste hors de RenderHub. La recette mesure aussi les critères manuels AC-17 à AC-21 et la tenue d'un PC éteint ou redémarré.

## Relevé en lecture seule

- Serveur : `renderhub-server:20fd7bd`, quatre conteneurs sains. La route Traefik ferme `/api/v1/worker/*` et ne déclare pas `/ws/workers` : aucun agent ne peut se raccorder.
- `ALLOW_TEST_PROVIDER=true`, et deux jobs `mock` de la recette RH-38 sont en file. En FIFO stricte, ils bloqueraient les suivants.
- PC : agent 0.1.0 installé, démarrage automatique, non enrôlé ; RTX 4070 Laptop 8 Gio ; 492 Go libres sur `C:`.
- Aucun moteur ni modèle dans `%LOCALAPPDATA%\RenderHub`. Des copies des essais précédents existent sur `D:` (`RenderHub-recipe`, `renderhub-rh28`, `-rh29`, `-rh31`, `-rh32`, `-rh34`).

## Proposition

Faire la recette sur le serveur déployé, avec l'agent installé. Une pile locale ne prouverait ni le passage par Internet ni la reprise de l'agent tel qu'il est livré.

## Préparation

| Étape | Qui |
|---|---|
| 1. Sauvegarder `dynamic.yml`, ouvrir `/api/v1/worker/*` et `/ws/workers` | Agent |
| 2. Retirer `ALLOW_TEST_PROVIDER` et redéployer | Agent, dans Infrastructure |
| 3. Annuler les deux jobs `mock` | Utilisateur, dans la console |
| 4. Créer l'application fictive « Recette budget » et sa clé ; garder la clé chiffrée sur le PC | Utilisateur |
| 5. Déclarer le worker et l'enrôler (`renderhub-agent enroll https://renderhub.asterie.eu`, jeton saisi sans écho) | Utilisateur |
| 6. Revoir les licences, puis publier moteurs, modèles et opérations du catalogue | Utilisateur ; l'agent peut préparer l'import |
| 7. Copier dans le dossier de l'agent les fichiers déjà présents sur `D:` | Agent |
| 8. Fournir un enregistrement de sa propre voix et attester le consentement dans un profil vocal | Utilisateur |

L'agent vérifie chaque fichier par son empreinte et télécharge ce qui manque ou ne peut pas être repris, en particulier les environnements Python. Au pire, sans reprise : environ 8 Gio de moteurs et 40 Gio de modèles (PyTorch, PyPI, GitHub, Hugging Face, nodejs.org, npm). Chatterbox ajoute environ 6 Gio.

ElevenLabs reste désactivé : service payant et optionnel.

## Déroulé

| Essai | Ce qui est fait | Critères |
|---|---|---|
| A. Chaîne nominale | `comfyui.text-to-image`, `comfyui.ltx-image-to-video`, `qwen3tts.text-to-speech`, `whisper.generate-subtitles`, `remotion.video`, fichier final téléchargé et contrôlé à l'écoute et à l'écran | AC-18, AC-19, AC-27 |
| B. Variantes | `comfyui.image-to-video` (Wan), `chatterbox.text-to-speech`, interpolation et agrandissement | AC-17, AC-18 |
| C. Rendu long | 5 minutes en 1080p30, profils `preview` et `standard`, puis `hq` et NVENC ; synchronisation et cache | AC-20 |
| D. PC éteint | Jobs soumis agent arrêté, puis PC allumé : exécution dans l'ordre | AC-21, AC-27 |
| E. Redémarrage | Redémarrage du PC pendant un job : reprise, sans sortie en double | AC-21 |
| F. Pause et plages | Pause locale, plage horaire fermée, une seule tâche à la fois | AC-21 |

Pour l'essai A et les suivants, un script (`scripts/recipe-budget.mjs`, à écrire) lit la clé dans l'environnement, soumet les jobs, enchaîne les identifiants des sorties et relève pour chacun l'attente, la durée et la taille du résultat.

## Résultat attendu

Un document de validation avec les temps mesurés, les fichiers produits, les limites constatées et les critères qui restent partiels. Un moteur de qualité insuffisante est noté comme tel, pas masqué.

## Retour arrière

Restaurer la copie de `dynamic.yml`, révoquer le worker dans la console, rétablir la révision précédente de `renderhub`. Les fichiers copiés dans `%LOCALAPPDATA%\RenderHub` peuvent être supprimés sans toucher aux originaux de `D:`.

## Risques

- Les routes worker deviennent publiques. Elles exigent le credential individuel du worker, et l'enrôlement est limité à 10 essais par adresse sur 15 minutes. Elles peuvent être refermées après la recette.
- L'agent exécute des jobs venus d'un serveur public sur le PC, avec les droits de la session.
- Aucune sauvegarde automatique du serveur : les données de la recette sont fictives.

## Déroulement

Le 23 décembre 2026 :

- Route Traefik de `renderhub` ouverte aux chemins d'agent (copie précédente : `dynamic.yml.bak-rh50`). Vérifié : console en 200 ; `/mcp`, `/api/v1/worker/sync` et `/ws/workers` en 401 sans identifiant.
- Révision 4 de `renderhub` : `ALLOW_TEST_PROVIDER` retiré. Retour : révision 3.
- Tous les fichiers des moteurs et modèles ont été repris depuis `D:` (tailles vérifiées ; l'agent contrôlera les empreintes). Rien n'est à télécharger d'après ce relevé ; les environnements Python restent à construire.

Les étapes 3 à 6 sont regroupées dans `node scripts/recipe-budget-setup.mjs https://renderhub.asterie.eu`, lancé par l'utilisateur depuis la racine du dépôt : licences affichées et acceptées, mot de passe saisi sans écho, clé écrite chiffrée dans `%LOCALAPPDATA%\RenderHub\rh50-key.dpapi`, jeton d'enrôlement transmis à l'agent sans affichage. Le script a été exécuté après deux corrections (saisie du mot de passe, chiffrement de la clé depuis PowerShell 7).
