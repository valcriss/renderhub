# RH-39 — console web : navigation, connexion, tableau de bord

État : terminé. Première partie de la console ; les autres écrans relèvent de RH-40 à RH-43. AC-23 n'est donc que partiellement couvert.

## Ce qui est livré

- **Connexion** : email et mot de passe, erreur neutre, message distinct en cas de limitation des tentatives, retour à la connexion quand la session expire, déconnexion confirmée par le serveur avant d'être affichée.
- **Navigation** : latérale sur grand écran, en bandeau défilant sur petit. Les écrans pas encore faits l'annoncent et citent leur ticket.
- **Tableau de bord** : blocage FIFO et son motif, workers (prêts, occupés, hors ligne), jobs par état, stockage, mesures GPU/VRAM/RAM/disque/température, dix derniers jobs. Les statuts sont écrits, la couleur ne fait que les repérer. Les mesures d'un worker hors ligne ne sont pas montrées.
- **Déconnexion signalée** : lecture toutes les 5 s, heure de la dernière mise à jour, bouton de rafraîchissement ; quand le serveur ne répond plus, un bandeau le dit et les anciennes valeurs sont grisées.

Une seule route nouvelle, `GET /api/v1/admin/dashboard` : sous session administrateur, sans paramètres de job, prompt ni secret.

## Choix

- React 19, Vite 8 et Tailwind CSS 4. **shadcn/ui, prévu par l'architecture, n'est pas encore introduit** : ces écrans n'en ont pas besoin ; il sera ajouté avec le premier composant qui le justifie. Interface écrite pour ce projet, thème clair seul, en français.
- Interrogation périodique plutôt qu'un WebSocket administrateur : plus simple, et la perte du serveur se voit aussi bien. À revoir si la file (RH-40) demande mieux.
- Le serveur Fastify sert la console construite, avec une politique CSP sans source externe ni script en ligne, sans mise en cadre, et une page non mise en cache. Pas de conteneur web séparé.
- Pas de bibliothèque de routage : l'écran est dans le fragment de l'adresse.

## Dépendances

react et react-dom 19.3.1, @fastify/static 11.0.0 ; pour la construction, vite 8.4.4, @vitejs/plugin-react 6.3.1, tailwindcss et @tailwindcss/vite 4.3.5, @types/react 19.3.4, @types/react-dom 19.3.0. Licences MIT ; Vite entraîne `lightningcss` (MPL-2.0), utilisé à la construction seulement et absent de la console servie. `npm audit` ne signale rien. `scripts/audit-dependencies.mjs` accepte désormais un paquet embarqué dans l'archive de son parent, couvert par la somme de contrôle de celui-ci (cas de la variante WASM de Tailwind).

## Développement

`npm run build:web` construit la console. `npm run dev -w @renderhub/web` la sert avec rechargement, et relaie `/api` vers `http://127.0.0.1:13000` (`API_URL` pour changer). En développement sur HTTP, le serveur doit avoir `COOKIE_SECURE=false`, comme dans `prototypes/rh02/compose.local.yaml`.

## Vérification

- `npm run check` (36 tests, construction de la console comprise) : service des fichiers et en-têtes, formulation des mesures, navigation.
- `npm run test:db` (103 tests) : route du tableau de bord, accès refusé sans session, absence de prompt, statuts des workers.
- `npm run test:compose-e2e` : la page et son script sont servis par l'image construite.
- Essai manuel dans un navigateur, sur une pile Compose locale avec des données fictives : connexion refusée puis réussie, tableau de bord avec un worker et un job en file, largeur de 375 px, arrêt puis redémarrage du serveur, déconnexion. Il a révélé un texte illisible sur fond sombre, corrigé.

## Limites

- Pas de test automatique de l'interface dans un navigateur.
- Navigation au clavier et contrastes non audités avec un outil ; un seul navigateur essayé.
- Les mesures de l'essai manuel étaient écrites dans la base, non envoyées par un agent.
