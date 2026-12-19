# RH-20 — ressources, planification et pause

État : terminé. L'administrateur règle par worker une pause, des plages horaires dans une zone IANA et des seuils ; l'agent mesure le PC, applique ces règles et dit au serveur pourquoi il ne prend pas de job. Le tray et la console permettent une pause locale et un arrêt d'urgence. L'écran d'administration (RH-40) n'existe pas encore : tout passe par l'API.

## Règles (`PUT /api/v1/admin/workers/{workerId}/resources`)

| Champ | Effet |
|---|---|
| `paused` | Aucun nouveau job. Celui en cours finit |
| `timezone`, `windows` | Jours (1 lundi à 7 dimanche) et heures `HH:MM` **locales** de la zone. Une fenêtre dont la fin précède le début passe minuit et appartient au jour où elle commence. Sans fenêtre : toujours ouvert. La zone est obligatoire avec des fenêtres |
| `endPolicy` | `finish` (défaut) : la tâche en cours se termine, rien ne démarre ensuite. `cancel` : elle est arrêtée à la fin de la fenêtre |
| `limits.minFreeDiskBytes` | Espace libre minimal du disque de l'agent. Admission **et** pendant le job |
| `limits.maxGpuTemperatureC` | Température GPU. Admission, et pendant le job après 3 mesures chaudes de suite (15 s) |
| `limits.maxRamPercent`, `maxVramPercent` | Admission seulement : le job remplit lui-même la mémoire, ces seuils ne peuvent pas le juger |

- Le changement incrémente la révision souhaitée et prévient l'agent (`config.changed`). Il s'applique dès réception, sans installation. Un changement de catalogue (`PUT .../config`) conserve les règles.
- Les règles inconnues du contrat sont ignorées, jamais stockées. Une zone inconnue, une fenêtre sans zone, ou un début égal à la fin donnent 422.
- Valeurs d'exemple dans les tests : 22:00–06:00 en semaine à Paris, 50 Gio libres, 80 % de RAM, 85 °C. Ce sont des exemples, non des valeurs sûres : à fixer après observation du PC.

## Ce que fait l'agent

- **Mesure toutes les 5 s** : RAM (`GlobalMemoryStatusEx`), disque libre du dossier de données, charge du processeur, et, par NVML chargé à l'exécution depuis le pilote (`nvml.dll`, aucune dépendance ajoutée), température, VRAM et charge du premier GPU NVIDIA. Sans NVML, les mesures GPU sont inconnues et l'agent le journalise.
- **Décide** : `paused` (administrateur), `local_pause`, `out_of_schedule`, `disk_low`, `ram_high`, `vram_high`, `temperature_high`, `metric_unknown`, `invalid_policy`. Dans cet ordre, la première raison l'emporte.
- **Prudence** : un seuil réglé dont la mesure manque (pas de NVML pour une température) refuse le job (`metric_unknown`). Des règles illisibles aussi (`invalid_policy`), y compris une zone qu'il ne connaît pas. En cours de job, une mesure absente n'arrête rien.
- **Jamais deux tâches** : la réservation n'a lieu que si l'agent est disponible et n'a aucune tentative en cours ; l'unique boucle d'exécution et le verrou d'instance de RH-17 restent seuls responsables.
- **Arrêt contrôlé** : pendant le calcul, une raison d'arrêt (fin de fenêtre en mode `cancel`, température, disque, arrêt d'urgence) abandonne le job, tue le moteur comme une annulation, et déclare la tentative en échec `WORKER_UNAVAILABLE` (ou `RESOURCE_EXHAUSTED` pour le disque), retentable. Pendant l'envoi des fichiers déjà calculés, seul l'arrêt d'urgence coupe.
- **Dernières règles retenues** : elles survivent à un redémarrage et à une coupure du serveur.
- **Console** : `renderhub-agent pause`, `resume`, `emergency-stop` (agit même si l'agent est arrêté : la pause reste), et `status` montre la pause locale et la disponibilité. **Tray** : « Suspendre / Reprendre les nouvelles tâches », « Arrêt d'urgence (annule la tâche en cours) » et la raison d'indisponibilité à la place de « Connecté ». Les deux actions sont journalisées.

## Ce que montre le serveur

- `GET /admin/workers` : `resources`, `availability` (`available`, `reason`), `metrics` (dernière mesure, valeurs nulles si non mesurées) et `metricsAt`.
- Le job en tête de file indique `worker_paused` (pause de l'administrateur : le serveur refuse aussi la réservation d'un agent qui l'ignorerait) ou `worker_unavailable` (raison annoncée par l'agent). `worker.metrics` est envoyé à chaque battement (15 s) ; un échantillon qui ne respecte pas le contrat est ignoré sans fermer la connexion.
- Ajouts : migration `20261219100000_worker_resources` (colonnes `metrics`, `metrics_at`), code d'erreur `WORKER_UNAVAILABLE`, dépendance Rust `jiff` (MIT ou Unlicense, base des fuseaux IANA embarquée, aucune donnée système requise).

## Vérification

`npm run check` (28 tests), `npm run test:db` (92 tests dont 4 nouveaux) et `npm run check:agent` (28 tests Rust dont 12 sur les règles et 2 sur les mesures, fmt et clippy) réussissent. `npm run test:agent-e2e` réussit avec le vrai agent :

- les mesures du PC arrivent au serveur ;
- pause de l'administrateur : le job en cours finit, le suivant attend en `worker_paused`, puis passe à la reprise ;
- hors plage : l'agent dit `out_of_schedule`, le job attend en `worker_unavailable`, puis passe quand la fenêtre s'ouvre ;
- fin de fenêtre en mode `cancel` : le job de 2 min est arrêté (« stopped: end of the schedule window »), retourne en `retrying` ;
- `pause` / `resume` en console, puis `emergency-stop` pendant un calcul : arrêt, retour en file, pause locale conservée.

Les règles de calendrier sont testées sans horloge réelle, dont le passage à l'heure d'été (28 mars 2027) et d'hiver (31 octobre 2027) pour une plage de nuit, et le cas d'une plage qui passe minuit.

Mesure réelle sur ce PC (RTX 4070 Laptop) par NVML : 8 Gio de VRAM (251 658 240 octets utilisés au repos), 51 °C, charge GPU 0 %, RAM 34,0 Go au total, disque 532 Go libres.

## Limites et à exécuter

- **À exécuter sur le PC** : le tray (les clics sur les nouvelles entrées du menu) n'est pas testé automatiquement ; seule la console et la logique le sont. L'essai d'une vraie température dépassée et d'un disque presque plein n'a pas été fait : seuls des seuils sur valeurs simulées le sont.
- Le déclenchement d'un arrêt prend au plus 5 s de mesure plus 2 s de surveillance. Aucune mesure fine du coût CPU de l'échantillonnage.
- Seul le premier GPU NVIDIA est mesuré. Un GPU AMD ou Intel donne des mesures inconnues.
- Un job arrêté pour sa plage, sa température ou son disque consomme une de ses 3 tentatives (retries bornés) : plusieurs arrêts de suite peuvent le faire échouer.
- Les seuils protègent l'admission et la durée du job ; ils ne garantissent pas la mémoire réellement consommée (P12), et les protections du constructeur restent indépendantes.
- La mesure du disque porte sur le disque du dossier de données ; les dossiers de sortie des moteurs placés ailleurs ne sont pas suivis.
- Pas d'écran d'administration ni d'historique des mesures : seule la dernière est conservée.
