# Paquets du design system

Archives de [Backoffice Design System](https://github.com/valcriss/backend-design-system), utilisées par la
console (`apps/web`). Elles sont versionnées ici pour que la CI, l'image du serveur et un nouveau clone se
construisent sans jeton GitHub Packages.

| Archive | Contenu |
|---|---|
| `valcriss-backoffice-ds-tokens` | jetons CSS `--ds-*` |
| `valcriss-backoffice-ds-ui` | composants React et leur feuille de style |
| `valcriss-backoffice-ds-agent` | règles et contrats lus par les agents de développement |

La version 0.2.0 a ajouté `TextArea`, `MultiSelect` et la propriété `type` de `TextInput` à la version 0.1.3
publiée. La version 0.3.0 ajoute la variante `success` de `Badge`. Elle n'est **pas publiée** : elle a été construite depuis la copie de travail du design system.

## Mettre à jour

Dans le dépôt du design system, construire puis empaqueter chacun des trois paquets :

```powershell
pnpm exec turbo run build --filter="@valcriss/backoffice-ds-*"
```

```powershell
pnpm --dir packages/ui pack --pack-destination <RenderHub>/vendor
```

Puis changer le nom des archives dans `apps/web/package.json`, lancer `npm install` et `npm run check`.
Toute nouvelle archive prend un nouveau numéro de version.

## Licences

- Design system : même auteur que RenderHub ; son dépôt **ne déclare pas encore de licence**.
  `scripts/audit-dependencies.mjs` accepte ces trois archives à ce titre, et elles seules.
- Icônes Font Awesome Free 6.7.2, © Fonticons, Inc., [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/),
  incluses dans le paquet des composants (`src/internal/FONT-AWESOME.md`).
- React Aria Components 1.23.0 (Apache-2.0), depuis le registre npm.
