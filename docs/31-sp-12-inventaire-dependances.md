# SP-12 — inventaire initial des dépendances

État : en cours. Cet inventaire couvre les dépendances déjà introduites dans le socle, pas l'ensemble des providers, modèles et voix du MVP.

## Code du dépôt

`package-lock.json` contient 220 packages tiers avec une version, une URL du registre npm, une empreinte d'intégrité et une licence déclarée. `npm run audit:dependencies` vérifie la présence de ces quatre informations à chaque `npm run check`. Les licences déclarées se répartissent entre MIT (158), Apache-2.0 (40), ISC (8), BSD-2-Clause (5), BSD-3-Clause (6), BlueOak-1.0.0 (2) et 0BSD (1). Depuis [RH-17](44-rh-17-validation.md), `Cargo.lock` contient les crates de l'agent ; le contrôle vérifie leur registre et leur empreinte, pas leur licence. Ce contrôle lit les métadonnées du lockfile. Il ne prouve ni l'origine de chaque archive, ni la compatibilité juridique d'une distribution.

Le serveur utilise Prisma `6.12.0`. Prisma `7.10.1` a été écarté de ce premier socle après une alerte `npm audit` de sévérité élevée dans sa chaîne de dépendances de développement. `npm audit --audit-level=high` ne relève aucune vulnérabilité connue dans les dépendances actuellement installées. Ce choix de version sera revu avant la release.

## Stockage candidat

Le [rapport SP-11](29-sp-11-stockage-s3.md) consigne les versions et digests des images SeaweedFS et RustFS testées. SeaweedFS 4.47 est exclu de la baseline de distribution. RustFS 1.0.7 a été retenu dans [ADR 0001](adr/0001-stockage-s3.md). La licence du tag source est Apache-2.0. La revue des autres couches de l'image et du SBOM reste à effectuer.

## Inventaire encore nécessaire

Les versions exactes, empreintes, sources, licences des poids, conditions de redistribution et droits d'usage restent à relever pour ComfyUI, Wan, LTX-Video, FramePack, Kokoro, Chatterbox, Whisper, FFmpeg, Remotion, leurs dépendances et les voix. Aucun de ces éléments n'est déclaré approuvé ou distribuable à ce stade.
