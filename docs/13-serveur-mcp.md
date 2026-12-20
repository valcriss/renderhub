# Serveur MCP

Transport distant Streamable HTTP proposé : /mcp sur HTTPS. SDK TypeScript MCP. Le prototype doit vérifier l'interopérabilité réelle avec ChatGPT et Claude (web/connecteurs ainsi que CLI si possible). Les conditions d'accès aux connecteurs peuvent varier selon le compte/client ; ne pas en garantir la disponibilité.

## Authentification
- OAuth intégré, authorization code + PKCE S256, access/refresh tokens, révocation, discovery Protected Resource Metadata et Authorization Server Metadata. DCR prévu ; CIMD à étudier selon versions effectivement supportées. Client statique si requis. Bibliothèque oidc-provider préférée mais à valider.
- Clés API pour REST et clients MCP les supportant, jamais en URL.
- Admin unique s'authentifie localement et consent explicitement à la liaison du client OAuth à une Application existante (ou création admin). Les jetons délégués n'ont pas de droits admin ; scopes production seulement et audience MCP/API attendue.
- Token absent/invalide => challenge 401 avec découverte conforme au protocole choisi. Vérifier issuer, audience/resource, expiration, scopes, signature/token opaque, PKCE, state, redirect exact, rotation des refresh tokens. Pas de token passthrough vers providers.
- DCR et consentement : aucune auto-attribution de pouvoir sur une autre application, pas de redirect permissif. L'application préautorisée peut être sélectionnée lors du consentement avec session admin. Révocation coupe l'accès et les refresh tokens.
- Pas de SSO externe ni RBAC multi-utilisateurs.

## Outils
| Outil | Entrée | Sortie |
|---|---|---|
| list_providers | filtres | providers publiés |
| list_operations | provider?, cursor? | liste |
| get_operation | operationId, version? | contrat |
| list_workers | aucun | capacités/disponibilité agrégées, pas de secrets/infos autres jobs |
| submit_job | opération, paramètres, inputs, idempotencyKey | job ID, statut |
| get_job | jobId | état/outputs |
| list_jobs | cursor, status? | demandes propriétaires |
| cancel_job | jobId | statut |
| retry_job | jobId, idempotencyKey? | nouveau job |
| list_assets | filtres, cursor | assets propriétaires |
| get_asset | assetId | métadonnées + lien signé |
| import_asset | métadonnées du fichier | instructions HTTPS puis appel à complete_asset_import |
| import_asset_inline | name, contentType, dataBase64 | fichier vérifié et prêt, avec id et sha256 |
| complete_asset_import | uploadId, parts? | asset READY |
| delete_asset | assetId | confirmation ou conflit |
| get_queue_status | aucun | statut et positions propres |
Le contrat de transfert MCP doit préciser ce que le client sait réellement envoyer/télécharger ; proposer upload HTTPS séparé et absence de promesse de prévisualisation native chez tous les clients. Pas d'URL d'import arbitraire, pour éviter SSRF.

## Comportement asynchrone
submit_job ne bloque pas jusqu'à génération ; retour jobId durable même PC éteint. L'agent IA peut revenir ultérieurement, interroger statut et récupérer liens. Ne pas exposer outils administration, installation, déploiement, logs globaux ou code. Les annotations readOnly/destructive des outils sont cohérentes avec leurs effets et n'interfèrent pas avec les confirmations du client.

## Validation réelle
Voir phase 0 : compatibilité actualisée et tests login, consentement, tool discovery, appel réel, expiration/refresh, révocation, isolation, refus d'accès admin. Pas de claim d'intégration opérationnelle avant tests.

## État

`/mcp` et ces outils sont implémentés ([RH-37](81-rh-37-validation.md)). Lors de la [recette avec ChatGPT et Claude](82-rh-38-plan-deploiement.md), ChatGPT n’a pas pu joindre directement le stockage. Le nouvel outil `import_asset_inline` transfère les octets dans le message MCP. Limite de 128 Kio après décodage, ou moins si le plafond global est inférieur. Utiliser du base64 standard avec remplissage, sans préfixe ni blancs. Le client doit disposer des octets exacts et peut imposer une limite inférieure. Ne pas reconstruire un fichier de mémoire. Les fichiers plus grands nécessitent le parcours HTTPS ou un dépôt préalable dans la console.
