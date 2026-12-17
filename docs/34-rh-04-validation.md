# RH-04 — administrateur, sessions et force brute

État : terminé. L'API expose la connexion administrateur. Aucune autre route d'administration n'existe encore.

## Réalisation du 17 décembre 2026

| Route sous `/api/v1/admin` | Effet |
|---|---|
| `POST /auth/login` | Ouvre une session et renvoie le jeton CSRF |
| `GET /auth/session` | Renvoie l'administrateur connecté et le jeton CSRF |
| `POST /auth/logout` | Révoque la session |

- L'administrateur est identifié par son email, comme dans les spécifications. La migration renomme `login` en `email` sans supprimer le compte. Un compte créé avec RH-02 garde son ancienne valeur et son hash scrypt, qui n'est plus accepté : il faut recréer ce compte.
- Mot de passe haché en Argon2id (`node:crypto`, 19 MiB, 2 passes).
- Session opaque en cookie `rh_session` (HttpOnly, SameSite=Strict, Secure), 12 h au plus, 1 h d'inactivité. Seul le SHA-256 du jeton est stocké.
- En-tête `x-csrf-token` exigé pour toute méthode d'écriture d'une session.
- Par fenêtre de 15 minutes dans Redis : 5 échecs par adresse, 50 tentatives au total. Redis indisponible ferme la connexion (503).
- Audit en base : création, connexion réussie, échec, blocage et déconnexion. Ni mot de passe ni jeton.
- Toute route ajoutée dans le plugin `adminAuth` exige une session, sauf `config.public`.

## Exploitation

Créer le compte une fois, le mot de passe (20 caractères au moins) étant lu sur l'entrée standard :

```sh
docker compose exec -T -e ADMIN_EMAIL=admin@example.invalid server npm run seed:admin -w @renderhub/server < mot-de-passe.txt
```

Le cookie `Secure` exige HTTPS : `COOKIE_SECURE=false` est réservé aux essais locaux. Derrière un reverse proxy, renseigner `TRUST_PROXY`, sinon tous les clients partagent la même limite par adresse.

## Vérification

- `npm run check` et `npm run test:db` (PostgreSQL et Redis jetables) : réussis.
- Compose local avec image reconstruite : amorçage, connexion, refus sans CSRF, déconnexion, blocage à la sixième tentative, mot de passe absent des logs.

## Limites

- La limite globale permet à un attaquant disposant de nombreuses adresses de bloquer aussi l'administrateur pendant la fenêtre.
- Pas de changement ni de réinitialisation du mot de passe, alors que [le guide de déploiement](20-deploiement.md) prévoit de faire changer le mot de passe initial. Aucun ticket ne le couvre explicitement.
- Pas de second facteur. Pas d'écran de connexion, qui relève de RH-39.
- Non redéployé sur un hôte Linux distant.
