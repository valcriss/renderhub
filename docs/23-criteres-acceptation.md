# Critères d'acceptation du MVP

Les identifiants AC-* sont utilisés dans le backlog. Tests réels indiqués M ; automatisés A. Les critères sont des conditions de recette, pas des résultats acquis.

| ID | Critère vérifiable | Mode |
|---|---|---|
| AC-01 | Compose autonome lance UI/REST/MCP/DB/Redis/S3, admin unique ; health/ready et secrets non publics | A/M |
| AC-02 | MSI Windows 11 installe l'agent, démarrage ouverture session, tray facultatif, pas de service ni port entrant | M |
| AC-03 | Token d'enrollment consommé une fois, expiry/revocation effectives, credential individuel | A |
| AC-04 | Configuration révisionnée appliquée après reconnexion, état réel et erreurs visibles | A/M |
| AC-05 | Providers/models approuvés installés automatiquement et intégrité contrôlée, pas de téléchargement pour un job | A/M |
| AC-06 | Catalogue publié versionné, découverte/Playground depuis schema, workflow client arbitraire refusé | A |
| AC-07 | Job accepté même worker absent, ID durable, replay idempotent sans doublon | A |
| AC-08 | FIFO globale strict, réservation atomique, une tâche/worker, deux workers possibles, blocage explicite | A |
| AC-09 | WSS progression et REST sync, connexion sortante, coupure et reconnexion intelligentes | A/M |
| AC-10 | Reprise upload sans recalcul, fencing d'ancien attempt et commit canonique unique | A |
| AC-11 | Annulation durable, retries bornés, erreurs classées et historique | A |
| AC-12 | Assets permanents, import, checksum, preview, download et réutilisation par ID | A/M |
| AC-13 | Isolation application/job/asset, refus cross-app et suppression protégée | A |
| AC-14 | Webhook signé, réémission idempotente côté client, polling backup | A |
| AC-15 | MCP production uniquement, tools jobs/assets, API keys et OAuth aucun droit admin | A/M |
| AC-16 | Connexion OAuth ChatGPT et Claude réelle, tool submission, refresh/révocation et isolation | M |
| AC-17 | Au moins un workflow image et un vidéo exécutent un clip avec RTX 4070 8 Go ; les 3 candidats testés, limitations/écarts décidés | M |
| AC-18 | Narration française testée avec Qwen3-TTS et Chatterbox (D31), profils vocaux réutilisables, consentement au clonage et provenance vérifiés, sorties WAV répétables à graine fixe. ElevenLabs optionnel et désactivable. | M |
| AC-19 | Whisper transcrit français et sous-titres alignés ; FFmpeg conversions/frames validées sans shell libre | A/M |
| AC-20 | Remotion JSON rendu preview et standard 5 min 1080p30, sync A/V, profils, benchmark et cache ; HQ/NVENC testés ou indisponibilité clairement affichée | M |
| AC-21 | Horaires/seuils et pause/arrêt respectés ; une seule tâche locale ; métriques datées | A/M |
| AC-22 | Update agent ciblé avec vérification/rollback, mismatch interdit jobs ; reboot/relogin comportement correct | A/M |
| AC-23 | Console écrans et Playground utilisables, données réelles, statut et erreurs visibles, actions admin auditables | A/M |
| AC-24 | Logs natifs, rotation, santé, pas de dépendance Sentry | A |
| AC-25 | Procédures backup/restore externes documentées et testées ; files réconciliées, pas de perte de données confirmées | A/M |
| AC-26 | CI standard green, build, distribution version unique, GHCR/MSI/GitHub Releases, licence/notice vérifiées | A/M |
| AC-27 | Chaîne ContentShip simulée par client API : image -> vidéo + voix -> sous-titres -> composition -> asset final, orchestration externe seule | A/M |

## Validation de sortie
Les AC non réalisables sur matériel ou licence doivent déclencher une décision explicite de remplacement/replanification. Aucun faux résultat, aucune compatibilité généralisée à partir d'un seul benchmark. Tester versions et configurations exactes.
