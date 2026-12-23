# Console — Backoffice Design System

**Date : 22 décembre 2026.** La console utilise le design system de l'exploitant à la place de Tailwind CSS,
à sa demande. Cela remplace, pour la console, la partie « Tailwind/shadcn » de D14.

## Ce qui a changé
- Composants `@valcriss/backoffice-ds-ui`, jetons `--ds-*`, mise en page dans `apps/web/src/styles.css`.
  Tailwind CSS est retiré. Les paquets sont dans [`vendor/`](../vendor/README.md).
- Menu latéral groupé, menu de compte, replié derrière un bouton « Menu » sur écran étroit.
- Les créations, imports, renommages, manifestes et confirmations s'ouvrent dans des fenêtres de dialogue.
- Les réglages d'un worker, le webhook, le Playground et le consentement restent dans la page.
- Composants ajoutés au design system pour la console : `TextArea`, `MultiSelect`, `TextInput` de type
  email, mot de passe, adresse et heure.

## Statuts et progression (23 décembre 2026)
Les statuts s'affichent avec `Badge` (file, historique, job et ses essais, Playground, assets, catalogue,
versions de l'agent, activité du tableau de bord). La couleur suit le sens, le mot dit toujours le statut.

| Sens | Variante | Exemples |
|---|---|---|
| En attente, reprise, à surveiller | `warning` | En file, Nouvel essai, Brouillon, purge en attente |
| En cours | `primary` | Réservé, En cours, Envoi des résultats, Installation |
| Réussi | `success` | Terminé, Publié, Prêt, Réussie |
| En échec | `danger` | Échoué, Bail expiré, version incomplète |
| Annulé ou retiré | `secondary` | Annulé, Obsolète, Supprimé |

La file, la fiche d'un job et le Playground montrent l'avancement avec `ProgressBar` et son pourcentage écrit.
Sans mesure du serveur, aucune barre n'est affichée : la console n'invente pas d'avancement.
La fiche d'un worker montre de même le téléchargement d'un provider ou d'un modèle, avec les volumes reçu et attendu.

## Présentation des écrans
- Sous le titre de chaque page, une phrase dit à quoi elle sert (`purpose` dans `screens.ts`).
- Le Playground nomme d'abord en mots courants, puis donne l'identifiant technique entre parenthèses. Les aides
  et exemples des champs sont dans `field-help.ts` : une version publiée est immuable, ces textes ne peuvent pas
  vivre dans son manifeste. Un titre ou une description du manifeste passe avant.
- File d'attente : le travail en cours est au-dessus de l'attente. Opérations : un seul tableau.
- Les aperçus des assets et des voix s'ouvrent dans une boîte de dialogue.

## Politique de sécurité du contenu
Elle ne change pas. React Aria injecte une balise `<style>` au premier bouton, que la politique refuserait :
`apps/web/index.html` porte l'identifiant qui lui fait sauter cette injection, et la règle correspondante est
dans `styles.css`. Le scénario navigateur échoue à la moindre violation, y compris si une mise à jour de React
Aria change cet identifiant ou injecte autre chose.

## Écarts aux règles du design system
- Textes en français écrits dans les écrans, sans couche de traduction (le MVP est en français, P09).
- Pas de thème sombre ni de choix de densité.
- La pagination par curseur garde deux boutons : `Pagination` demande un nombre total de pages.
- Le choix « Journal / Audit » utilise `Radio`, faute d'onglets.
- Les champs n'ont plus de limite de longueur ni de motif côté navigateur, sauf la zone de texte : le serveur
  reste seul juge et sa réponse est affichée.
- Les icônes du menu se répètent : le design system en propose six.

## Validation
- `npm run check` : typage, lint, audit des dépendances, construction, 60 tests.
- `npm run test:compose-e2e` : connexion, chaque écran, création et renommage en fenêtre, réglages d'un
  worker, manifeste, Playground avec fichier et aperçu, essai d'un brouillon, file, relance, consentement
  OAuth, révocation, menu en largeur mobile, aucune violation de la politique de sécurité.
- **Non essayés dans le navigateur** : publication au catalogue, import d'une version de l'agent, création
  d'une voix, import d'un asset depuis l'écran Assets, webhook, clés API.
