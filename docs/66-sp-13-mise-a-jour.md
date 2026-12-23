# SP-13 — prototype d'installation et de mise à jour de l'agent

État : terminé. Prototype essayé ; le démarrage à l'ouverture de session de l'agent installé par le MSI a été vérifié le 23 décembre 2026. AC-02 et AC-22 relèvent de [RH-45](67-rh-45-validation.md) et ne sont pas couverts.

## Prototype

Le code a depuis été repris dans `apps/update` ([RH-45](67-rh-45-validation.md)) ; les commandes ci-dessous sont celles de l'essai, au commit `854008e` :

- une version est décrite par `release.json` (numéro, plateforme, taille et SHA-256 des deux programmes) signé en **Ed25519** avec la clé du projet ; rien n'est lu avant la vérification de la signature ;
- seuls `renderhub-agent.exe` et `renderhub-agentw.exe` peuvent être écrits ; une version égale ou plus ancienne est refusée, même bien signée ;
- la mise à jour arrête l'agent, sauvegarde programmes et base locale, échange les fichiers, vérifie la version annoncée, relance et vérifie que l'agent reste en vie ; sinon elle restaure ;
- un journal (`update.json`) permet à `recover` de revenir en arrière après une coupure.

```powershell
cargo build --release -p renderhub-sp13-update
.\target\release\renderhub-sp13-update.exe keygen test.key
.\target\release\renderhub-sp13-update.exe sign <dossier> 0.1.1 test.key
.\target\release\renderhub-sp13-update.exe apply <installation> <données> <dossier> <clé publique>
```

Dépendance ajoutée : `ed25519-dalek` 3.0.0 et 8 crates, licences permissives (contrôle `audit-crate-licenses`).

## Essais

PC de développement, Windows 11, compte **non élevé**, le 19 décembre 2026.

| Essai | Résultat |
|---|---|
| 4 tests automatiques (signature, altérations, ancienne version, échec et restauration, coupure simulée) | réussis |
| Version signée dont le programme de fond ne démarre pas (vrais binaires 0.1.0) | refusée après environ 18 s, 0.1.0 restaurée et de nouveau active |
| Mise à jour 0.1.0 → 0.1.1 par échange de fichiers, agent actif | environ 7 s, 0.1.1 active, même identifiant d'installation |
| Même version présentée à nouveau | refusée |
| MSI par utilisateur : installation puis mise à niveau, agent actif | réussies sans élévation ; mise à niveau d'environ 30 s |
| MSI : installer l'ancienne version par-dessus la nouvelle | refusé (1603) |
| MSI : retour par désinstallation puis réinstallation | réussi, données conservées |

Script de l'essai MSI : `prototypes/sp13/try-msi.ps1`, avec deux MSI construits de la même source aux versions 0.1.0 et 0.1.1.

## Comparaison et recommandation pour RH-45

| | Échange de fichiers | Mise à niveau MSI |
|---|---|---|
| Sans élévation | oui | oui |
| Retour arrière | local, automatique | désinstaller puis réinstaller : un intervalle sans agent |
| Arrêt et relance | maîtrisés | à faire par l'appelant |
| État connu de Windows | garde la version d'origine | exact |

Après la mise à niveau MSI, l'agent tournait encore mais son journal ne montre aucun redémarrage : c'est très probablement l'ancien programme resté en mémoire.

**Recommandation** : MSI pour la première installation, échange de fichiers par un programme de mise à jour séparé ensuite.

## À traiter dans RH-45

- La mise à jour lancée depuis une copie hors du dossier d'installation, et `recover` appelé à l'ouverture de session **depuis un programme qui existe encore** : après une coupure entre deux renommages, un programme peut manquer.
- Le contrôle de santé doit aussi vérifier la connexion au serveur et la version attendue ([étape 6](19-mises-a-jour.md)) ; ici, seuls la version et le maintien en vie le sont.
- Après un échange de fichiers, une « réparation » par Windows Installer remettrait la version d'origine, et la liste des applications l'affiche toujours.
- Garde de la clé privée, hors du dépôt, et remplacement de la clé publique : non traités.
- La signature Ed25519 ne supprime pas l'avertissement « éditeur inconnu » de Windows à la première installation (pas de certificat Authenticode).
- Un agent qui refuserait de s'arrêter n'est pas forcé.

## Démarrage à l'ouverture de session

Le 23 décembre 2026 sur ce PC, avec un MSI non signé construit par `scripts/build-msi.ps1` au commit `9215d34` : installation par l'utilisateur, `autostart enable`, puis nouvelle session. Ouverture de session à 06:44:24 (heure locale, après un démarrage de Windows à 06:44:02) ; l'agent installé, lancé par la clé `Run`, démarre à 06:44:53. `status` répond `running: yes` et le journal ne signale aucune erreur d'icône.

Recette suivie :

1. Installer un MSI construit par `scripts/build-msi.ps1`.
2. `& "$env:LOCALAPPDATA\Programs\RenderHub Agent\renderhub-agent.exe" autostart enable`
3. Fermer la session Windows puis la rouvrir : `status` doit répondre `running: yes`, sans fenêtre.
4. Nettoyage, au choix : `autostart disable`, `stop`, puis désinstaller.
