# Sécurité et menaces

## Modèle de confiance
Un admin unique est de confiance ; applications et données entrantes ne le sont pas. Un agent est une machine identifiée, limitée aux jobs réservés. Les providers/custom nodes peuvent exécuter du code natif/Python : environnement virtuel n'est pas sandbox. Le PC personnel n'est pas une infrastructure multi-tenant hostile. Ne pas installer de code inconnu ni donner de privilèges excessifs.

| Menace | Contrôle obligatoire |
|---|---|
| Vol de clés API | Secrets aléatoires forts, hash au repos, affichage unique, révocation immédiate, HTTPS |
| Accès croisé | Filtre applicationId sur toutes lectures/écritures/references, tests IDOR, 404 non propriétaire |
| Jeton worker compromis | Révocation, preuve attempt/bail, permissions limitées, aucune admin/API client |
| Brute force admin | Password hashing robuste (Argon2id proposé), rate limit, session sécurisée HttpOnly/SameSite, CSRF, expiration |
| OAuth mal configuré | Bibliothèque éprouvée, PKCE S256, issuer/audience/resource, redirect exact, scopes, discovery, rotation, révocation |
| Workflow arbitraire | Catalogue admin/version, mapping validation, pas de code/arguments shell clients |
| Modèle/nœud malveillant | Source approuvée, hash/signature, revue licence, versions épinglées, compte non élevé, isolation des répertoires |
| Path traversal/zip slip | Normaliser/valider chemins, refuser chemins absolus, liens ou sorties de workspace |
| SSRF | Pas d'URLs distantes clients ; contrôle DNS/egress des webhooks et téléchargements admin |
| Fichier malveillant ou énorme | MIME, quotas de taille/durée, staging, inspection média process limité, checksum, timeout |
| Fuite S3 | Bucket privé, URL signées scope/TTL, pas de secret dans logs, revalidation ownership |
| Réexécution tardive | Fencing token, tentative, idempotence, commit atomique, protection against duplicate |
| Update compromis | Binaire signé/empreinte confiance ancrée, vérification avant exécution, ancien binaire préservé |
| Abus ressources | Limites requêtes/paramètres, admission, rétentions logs/cache, pause admin, seuils |
| Fuite de données vocales | Provenance/consentement, isolation, opt-in cloud, effacement explicite de références |
| Secrets en logs | Redaction tokens, URLs signées, credentials, données sensibles ; accès admin |
| Journaux et injection UI | Échapper données, CSP appropriée, contenu non exécutable |

## Secrets
Configuration .env hors Git, valeurs réelles générées installation, chiffrement serveur des secrets webhook/ElevenLabs et OAuth selon bibliothèque ; clé maître conservée hors dump courant et sauvegardée séparément. Credential worker via stockage protégé OS ; aucun token en clair dans SQLite lorsque évitable. S3 et DB non exposés publiquement. Rotation avec révocation.

## Maintenance
Scans dépendances et images dans CI, SBOM et notices tiers proposés, procédure sécurité et signalement, pas de secrets tests. Mise à jour auto des providers seulement sur version approuvée par admin ; démontrer provenance et règles de rollback. Toute exécution de code tiers reste un risque résiduel.
