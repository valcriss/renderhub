# RH-45 — mise à jour vérifiée de l'agent

État : terminé. La clé publique du projet est dans `apps/agent/release-key.pub` (la clé privée est gardée par l'administrateur, hors du dépôt) et la reprise après coupure a été vérifiée sur une vraie session le 23 décembre 2026. AC-02 et AC-22 sont couverts dans les limites ci-dessous.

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

## Coupure sur une vraie session

Le 23 décembre 2026 sur ce PC : agent 0.1.0 installé par le MSI, construit avec la clé du projet ; version d'essai 0.1.1 signée par l'administrateur ; mise à jour lancée à la main (`update apply`), agent non associé à un serveur, puis fermeture de session pendant le contrôle de santé. Heures locales :

| Heure | Fait constaté (journaux de l'agent et de Windows) |
|---|---|
| 06:54:31 | 0.1.1 installée et démarrée |
| 06:54:40 | fermeture de session, qui interrompt la mise à jour |
| 06:54:50 | ouverture de session |
| 06:55:21 | la clé `Run` démarre la 0.1.1 restée en place |
| 06:56:12 | la reprise `RunOnce` a restauré la 0.1.0 et relancé l'agent |

`update.json` indique `rolled_back`, `status` répond `0.1.0` et `running: yes`, l'identifiant d'installation est inchangé et l'entrée `RunOnce` a disparu. La nouvelle version a donc tourné environ 50 secondes après la réouverture, avant la reprise.

Défaut trouvé à cette occasion et corrigé : le journal intermédiaire notait la nouvelle version comme version d'origine. La restauration ne la lisait pas ; un test couvre ce journal.

Non essayé : une mise à jour réussie demandée par le serveur déployé, avec la clé du projet (la réussite a été essayée sur la pile Compose avec une clé de test), et une coupure de courant.
