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

## Décisions qui reviennent à l'exploitant

1. **Licence du design system.** `vendor/` contient les archives du Backoffice Design System, dont le dépôt ne
   déclare aucune licence, alors que la console publiée l'embarque. Il faut lui en donner une (MIT ou
   Apache-2.0 conviendraient) puis reconstruire les archives. **Bloquant.**
2. **MSI non signé.** Le publier tel quel (avertissement de Windows) ou acheter un certificat. Décision P11 du
   MVP : pas de certificat.
3. **MiniMax H3.** Le catalogue public contient des manifestes sans aucun poids, et l'opération reste en
   brouillon. La licence exclut plusieurs territoires sans autorisation écrite, non reçue. Les garder avec cet
   avertissement, ou les retirer avant la release.
4. **Numéro de la première version** (`0.1.0` aujourd'hui) et **visibilité du paquet GHCR** à passer en public
   après le premier push.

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
