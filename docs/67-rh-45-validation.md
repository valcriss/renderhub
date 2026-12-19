# RH-45 — mise à jour vérifiée de l'agent

État : drain, signature, mise à jour, retour arrière et écran de la console réalisés et essayés. **Le ticket reste ouvert** : le démarrage à l'ouverture de session et la reprise après coupure ne sont pas vérifiés sur une vraie session, et la clé du projet n'existe pas encore. AC-02 et AC-22 ne sont pas couverts.

## Ce qui est en place

- `apps/update` (issu de [SP-13](66-sp-13-mise-a-jour.md)) : vérification Ed25519, échange des programmes, restauration, et l'outil `renderhub-release` (clé et signature).
- Console « Versions de l'agent » : import d'une version signée, mise à jour d'un worker, suivi, annulation. Seule la version du serveur est déployable.
- Serveur : migration `agent_updates` ; un worker en cours de mise à jour ne reçoit aucun nouveau job (motif `worker_updating`). La réussite est constatée sur la version annoncée par l'agent, pas sur sa déclaration.
- Agent : attend la fin du job en cours, vérifie signature et version avant de télécharger, puis une copie de lui-même arrête, remplace, relance et contrôle. Le contrôle exige la nouvelle version, l'agent en vie et connecté au serveur, sinon restauration.
- Reprise après coupure : une entrée `RunOnce` de l'utilisateur, posée pendant la mise à jour puis retirée. Aucun service, aucune élévation.

## Publier une version

```powershell
cargo build --release -p renderhub-update
.\target\release\renderhub-release.exe keygen <fichier hors du dépôt>
```

La clé publique affichée va dans `apps/agent/release-key.pub` ; la clé privée reste chez vous, sauvegardée, jamais committée. **Tant que ce fichier est vide, l'agent refuse toute mise à jour** (`UPDATE_KEY_MISSING`). Pour chaque version : réunir les deux programmes dans un dossier, `renderhub-release.exe sign <dossier> <version> <clé>`, puis importer les quatre fichiers dans la console.

## Essais

| Essai | Résultat |
|---|---|
| `npm run check`, `npm run test:db` (119), `npm run check:agent`, licences (139 crates) | réussis |
| Pile Compose jetable, agent réel 0.0.9 → 0.1.0 avec un programme de fond qui ne démarre pas | restaurée en 0.0.9, agent actif, console « annulée » (144 s) |
| Même pile, version 0.1.0 correcte | 0.1.0 active et connectée, même installation (76 s) |
| Console : import et demande de mise à jour (fichiers et worker fictifs) | réussis |

Essais faits sur le PC de développement, compte non élevé, avec une clé de test détruite ensuite et un agent hors du dossier installé par le MSI. La dernière retouche (le retour arrière n'exige plus le serveur) est postérieure aux essais réels ; les tests automatiques ont été relancés.

## Limites

- Les agents antérieurs à ce ticket ne savent pas se mettre à jour : une première installation par MSI reste nécessaire.
- La demande est vue à la synchronisation suivante, jusqu'à une minute plus tard.
- Après une mise à jour, la liste des applications Windows garde l'ancienne version et une « réparation » MSI la remettrait.
- Pas de publication automatique (GitHub Release) ni de certificat Authenticode.
- Le remplacement de la clé publique passe par une réinstallation.

## À exécuter sur votre PC

1. Les étapes de démarrage de session de [SP-13](66-sp-13-mise-a-jour.md).
2. Créer la clé du projet (ci-dessus).
3. Couper la session pendant une mise à jour, la rouvrir : l'ancienne version doit être restaurée.
