# Serveur « Mon matin »

Serveur HTTP sans dépendance npm (Node ≥ 22.13, cible Node 24 LTS) : `node:http`, `node:sqlite`,
`node:fs`, `node:crypto`, `node:test`. Il sert l'API décrite dans [`docs/API.md`](../docs/API.md) et
l'appli web (`web/`). Fuseau fixé à Europe/Paris.

## Commandes (depuis la racine du projet)

```sh
npm run seed    # données de démonstration FICTIVES relatives à aujourd'hui (vide la base de ./data)
npm start       # démarre le serveur (http://127.0.0.1:3080)
npm run dev     # idem, redémarre à chaque modification
npm test        # tests node:test (base dans un dossier temporaire)
```

Le seed refuse de tourner si `MONMATIN_DATA` pointe hors de `./data`, sauf avec `--force`
(`node server/seed.js --force`).

## Variables d'environnement

Modèle commenté : [`deploy/env.example`](../deploy/env.example).

| Variable | Défaut | Rôle |
|---|---|---|
| `MONMATIN_PORT` | `3080` | Port d'écoute. |
| `MONMATIN_HOTE` | `127.0.0.1` | Adresse d'écoute (garder 127.0.0.1 derrière `tailscale serve`). |
| `MONMATIN_DATA` | `./data` (racine du projet) | Dossier des données : `mon-matin.db` (WAL), `bilans/AAAA-MM-JJ.json`, `audio/`. En prod : `/var/lib/mon-matin` ou le HDD. Un chemin relatif est résolu depuis la racine du projet. |
| `MONMATIN_LOGINS` | vide | Logins Tailscale autorisés (virgules). Vide = pas de contrôle. Défini = toute requête doit porter `Tailscale-User-Login` avec une valeur de la liste, sinon 403. |
| `MONMATIN_JETON_AGENTS` | vide | Jeton `Authorization: Bearer …` des routes agents 🔑. Vide = ces routes répondent 503. |
| `MONMATIN_ICS_URLS` | vide | Flux iCal d'événements (virgules ou espaces), relus au démarrage puis toutes les 15 min. `webcal://` est accepté. Pour des cours ou un planning de travail, ajouter plutôt le flux dans Réglages → « Calendriers iCal » (il a un type). |

## Organisation

```
server/
  index.js          démarrage (TZ, écoute, arrêt propre sur SIGTERM/SIGINT)
  seed.js           données de démonstration
  src/
    config.js       variables d'environnement
    db.js           SQLite : schéma, migrations (PRAGMA user_version), identifiants
    router.js       routeur minimal, erreurs HTTP, corps JSON (1 Mo max)
    valider.js      validation des entrées (erreurs 400 en français)
    dates.js        Europe/Paris, libellés (« vendredi 27 novembre », « dans 3 h 55 »)
    planning.js     cours, travail, créneaux libres, charge, statut actuel, prochains éléments
    ics.js          parseur iCal minimal (VEVENT, TZID/Z/date seule, RRULE hebdomadaire)
    ics-cours.js    flux iCal « cours » : matière et salle (HyperPlanning)
    agenda.js       rafraîchissement des flux iCal typés (cours, travail, événements)
    bilans.js       stockage, archive fichier, validations tirées des rappels
    modeles.js      lecture / mise en forme des objets du contrat
    statique.js     fichiers statiques (web/ et /audio/), types MIME, Range
    app.js          assemblage HTTP, en-têtes de sécurité, authentification, journal
    routes/         accueil (+ santé, widget), bilans, projets (+ tâches, idées), planning, validations (+ agents)
  test/             tests node:test
```

## Données

- `MONMATIN_DATA/mon-matin.db` : base SQLite (journal WAL). Le bilan complet est stocké en JSON.
- `MONMATIN_DATA/bilans/AAAA-MM-JJ.json` : copie lisible de chaque bilan reçu (archive, future mémoire longue).
- `MONMATIN_DATA/audio/AAAA-MM-JJ.mp3` : si ce fichier existe, le bilan renvoyé porte
  `podcast.audio_url = "/audio/AAAA-MM-JJ.mp3"` (servi en statique, requêtes Range acceptées).

## Précisions sur le contrat

Points que `docs/API.md` laisse ouverts et la façon dont le serveur les tranche :

- `capture_planning.demandee` est vrai quand `travail_a_jour_jusqu_au` est absent ou **≤ demain**
  (c'est ce que montrent l'exemple de l'accueil et le bilan exemple : planning qui s'arrête demain ⇒ demande affichée).
- Un jour couvert par le planning de travail sans plage ni repos explicite est `"repos"`.
- Un événement avec un début sans fin occupe 1 h pour le calcul des créneaux et du statut.
- `statut_actuel` : si une activité (cours, travail, événement) déborde après 22:30, elle prime sur « nuit ».
  En « libre », `jusqu_a` est le début de la prochaine occupation (trajet compris) ou 22:30.
- `prochains` : les éléments déjà commencés n'y figurent pas (ils sont dans `statut_actuel`) ;
  les événements « toute la journée » d'aujourd'hui y figurent avec `dans: "aujourd'hui"`.
- `taches_du_jour` : seules les priorités `critique` et `important` y entrent.
- `projets_actifs` et `widget.projets` : projets au statut `en_cours`.
- Ré-ingestion d'un bilan : `lu_le` est conservé ; `validations_creees` compte les nouvelles validations ;
  une validation encore en attente est mise à jour, une validation répondue n'est jamais modifiée.
- `POST /api/validations/:id` répond 409 si la validation a déjà été traitée par les agents.
- `POST /api/agents/validations/traitees` → `{ "ok": true, "traitees": n }`.
- `GET /api/agents/etat` : `validations_repondues` = répondues et pas encore traitées ;
  `parametres` = `{ cours, travail_a_jour_jusqu_au, vacances }`.
- `DELETE /api/evenements/:id` d'un événement iCal → 400.
- Fichiers statiques : traversée de chemin → 403 ; `Cache-Control: no-cache` pour html, js, css, json,
  webmanifest et `sw.js`, `max-age=86400` pour le reste. Réponses de l'API : `Cache-Control: no-store`.
