# RH-51 — préparation de la release publique

État au 23 décembre 2026 : **préparée, non publiée**. Aucun tag, aucune image publique, aucune GitHub Release.

## Critère du ticket

| Attendu | État |
|---|---|
| Recette signée | [RH-50](89-rh-50-validation.md) exécutée ; la recette des binaires d'une release reste à faire |
| Licences et notices | `NOTICE` et notices tierces produites pour le MSI et l'image ; points ouverts ci-dessous |
| Apache-2.0 pour le code original | `LICENSE` à la racine, dans le MSI et dans l'image |
| Version unique | `npm run check:version`, dans `npm run check` et dans le workflow (égalité avec le tag) |
| GHCR et MSI | `.github/workflows/release.yml`, **jamais exécuté** |
| Guide utilisateur | [91](91-guide-utilisateur.md), non rejoué sur une machine vierge |

## Ce que fait le workflow

Au push d'un tag `X.Y.Z` : version, `npm run check`, base de données, scénario Compose, sauvegarde et
restauration, agent Windows, licences et vulnérabilités des crates, construction et essai du MSI. Ensuite
seulement : image `ghcr.io/valcriss/renderhub-server:X.Y.Z` avec SBOM et provenance, puis **brouillon** de
release avec le MSI, les notices et `SHA256SUMS`. Une personne relit et publie le brouillon.

L'image est poussée dès le tag. Pour retenir la publication, donner à l'environnement GitHub `release` un
relecteur obligatoire avant le premier tag.

La signature de mise à jour des agents reste hors de la CI : la clé privée ne quitte pas l'administrateur, qui
signe les deux programmes puis importe les fichiers dans la console.

## Décisions de l'exploitant, le 23 décembre 2026

- **MSI non signé** : publié tel quel, sans certificat (P11). Windows affiche un avertissement.
- **MiniMax H3** : les manifestes restent au catalogue avec leur avertissement de licence, l'opération en
  brouillon et sans aucun poids distribué. L'autorisation écrite de MiniMax n'est pas reçue.
- **Première version** : `1.0.0`. Un serveur `1.0.0` ne donne aucun job à un agent `0.1.0` : mettre à jour les
  deux ensemble.

## Décision encore ouverte

**Licence du design system (bloquant).** `vendor/` contient les archives du Backoffice Design System, développé
par les mêmes auteurs, dont le dépôt ne déclare aucune licence, alors que la console publiée l'embarque. Les
auteurs peuvent le distribuer, mais ceux qui reçoivent RenderHub n'ont aucun droit écrit sur cette partie. Il
suffit de le déclarer sous Apache-2.0, dans RenderHub ou dans son propre dépôt. Le paquet GHCR, privé à la
première publication, devra aussi être rendu public.

## Restes avant le tag

- Vérifier les composants sous GPL de l'image de base Alpine : le SBOM de l'image les liste ; indiquer dans les
  notes de release où trouver leurs sources (dépôt `aports` d'Alpine).
- Les couches des images PostgreSQL, Redis et RustFS sont référencées par Compose et non redistribuées ; celles
  de RustFS n'ont pas été revues (SP-12).
- Quelques paquets npm ne livrent aucun texte de licence : les notices donnent alors seulement leur
  identifiant.
- Rejouer le guide sur une machine vierge, avec l'image et le MSI du brouillon, et exécuter les critères AC-25 à
  AC-27 sur ces binaires.
- Ajouter le changement de mot de passe administrateur reste hors périmètre : le guide le signale.

## Vérifications du 23 décembre 2026

- `npm run check` et `npm run test:compose-e2e` (image construite avec ses notices).
- MSI construit puis extrait (`msiexec /a`) : programmes, `LICENSE.txt`, `NOTICE.txt`,
  `THIRD-PARTY-NOTICES.txt`. `scripts/test-msi.ps1` n'est pas exécutable sur ce PC, où l'agent est installé.
- Notices : 250 paquets npm, 139 crates.
- `packaging/server/release.yaml` validé par `docker compose config`, sans image à télécharger.
