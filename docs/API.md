# Contrat d'API — Mon matin V1

Contrat partagé entre le serveur (`server/`) et l'appli (`web/`). **Toute divergence est un bug.**
Tout est en JSON UTF-8, préfixe `/api`. Fuseau : Europe/Paris (le serveur fixe `process.env.TZ = 'Europe/Paris'`).

## Conventions

- Dates `AAAA-MM-JJ`, heures `HH:MM`, horodatages ISO 8601 avec décalage (`2026-11-27T07:12:00+01:00`).
- Identifiants : chaînes générées par le serveur (`prj_xxxxxxxx`, `tch_xxxxxxxx`, `ide_xxxxxxxx`, `evt_xxxxxxxx`, `vac_xxxxxxxx`) ; les validations gardent l'id fourni par les agents.
- Erreur : statut HTTP 4xx/5xx et corps `{ "erreur": "message en français" }`.
- Priorité : `"critique" | "important" | "rappel"`.
- Test : toute route qui dépend de l'heure accepte `?maintenant=<ISO>` pour simuler une heure (utile aux tests et à la démo).
- Authentification :
  - En production, le serveur écoute sur `127.0.0.1` et `tailscale serve` le publie en HTTPS. Si `MONMATIN_LOGINS` (liste séparée par des virgules) est défini, toute requête doit porter l'en-tête `Tailscale-User-Login` avec une valeur de la liste, sinon 403.
  - Routes « agents » (marquées 🔑) : en-tête `Authorization: Bearer <MONMATIN_JETON_AGENTS>`, sinon 401.
  - Exceptions au contrôle de login : `GET /api/sante`, et toute requête portant le jeton des agents valide (agents et scrapers locaux n'ont pas d'en-tête Tailscale).
  - En dev (`MONMATIN_LOGINS` vide), pas de contrôle de login.

## Modèle

```ts
Plage       { debut: "HH:MM", fin: "HH:MM", libelle?: string }
Evenement   { id, titre, date, debut: "HH:MM"|null, fin: "HH:MM"|null, toute_journee: bool, lieu?: string, source: "ics"|"manuel"|"mail" }
Tache       { id, titre, priorite, fait: bool, fait_le: ISO|null, projet_id: string|null, echeance: date|null,
              duree_min: int|null, note: string|null, origine: "appli"|"notion"|"agents", cree_le: ISO, ordre: int }
Projet      { id, titre, description: string|null, priorite, statut: "a_demarrer"|"en_cours"|"en_pause"|"termine",
              echeance: date|null, prochaine_action: string|null, avancement_manuel: int|null,
              avancement: int,            // calculé : round(100 × tâches faites / tâches) s'il y a des tâches, sinon avancement_manuel ?? 0
              nb_taches: int, nb_faites: int, cree_le: ISO, maj_le: ISO }
Idee        { id, texte, tags: string[], cree_le: ISO, archivee: bool, convertie_en: { type: "tache"|"projet", id }|null }
Validation  { id, type: "date"|"rappel"|"question", titre, detail: string|null, date: date|null, heure: "HH:MM"|null,
              question: string, statut: "en_attente"|"oui"|"non", repondu_le: ISO|null,
              lien_agenda: string|null,   // URL Google Agenda pré-remplie, calculée par le serveur si date présente
              non_notifie: bool, source: { type: "gmail"|"agents"|"appli", ref?: string, expediteur?: string }|null,
              bilan_date: date|null, cree_le: ISO }
Note        { id, texte, cree_le: ISO, lue_le: ISO|null }   // note laissée à l'assistant depuis l'Accueil, lue au bilan suivant
JourPlanning { date, libelle: "jeudi 27 novembre", vacances: bool, cours: Plage[], travail_statut: "connu"|"repos"|"inconnu",
               travail: Plage[], evenements: Evenement[], creneaux_libres: Plage[], charge: "vide"|"chargee"|"tres_pleine"|"inconnue" }
```

Le **bilan** est l'objet produit par l'agent de synthèse : format `agents/schemas/bilan.schema.json` (champs utilisés par l'appli : `date`, `genere_le`, `meteo`, `planning`, `taches`, `projets`, `rappels`, `mails`, `mot_du_jour`, `podcast { texte, mots, audio_url? }`, `bilan_rapide { markdown, sources }`, `actualites?`, `erreurs`). Le serveur ajoute `lu_le` (ISO|null).

### Règles de planning (calcul serveur)

- Cours fixes (configurables, `parametres.cours`) : lundi, mardi, jeudi, vendredi 14:00-18:00 ; mercredi 09:00-18:00 ; rien le week-end ; rien pendant une plage de vacances.
- Travail : saisi (plages par date, jours de repos). Date > `travail_a_jour_jusqu_au` → `travail_statut: "inconnu"`. Jour marqué repos → `"repos"`. Jamais d'horaire supposé.
- Créneaux libres : journée utile 07:00-22:00, moins cours, travail, événements (non toute la journée), moins 30 min de trajet avant et après chaque cours ou travail ; garder ≥ 15 min.
- Charge : `vide` (ni cours ni travail), `chargee`, `tres_pleine` (cours ET travail sans bloc libre de 2 h, ou fin après 20:00), `inconnue` si travail inconnu.

## Routes

### Santé
`GET /api/sante` → `{ "ok": true, "version": "1.0.0", "maintenant": ISO }`

### Accueil
`GET /api/accueil[?maintenant=ISO]` →
```json
{
  "maintenant": "2026-11-27T10:05:00+01:00",
  "salutation": "Bonjour",
  "date_libelle": "vendredi 27 novembre",
  "statut_actuel": { "type": "travail", "libelle": "Au travail", "depuis": "09:30", "jusqu_a": "12:30",
                     "suite": "Libre de 13 h à 13 h 30, puis cours à 14 h" },
  "bilan": { "date": "2026-11-27", "disponible": true, "lu": false, "lu_le": null,
             "accroche": "4 à 9 °C, averses le matin. 3 éléments à valider.", "mots": 920 },
  "meteo": { "min_c": 4, "max_c": 9, "conditions": "Couvert", "conseil": "Parapluie" },
  "prochains": [ { "type": "cours", "titre": "Cours", "date": "2026-11-27", "debut": "14:00", "fin": "18:00", "lieu": null, "dans": "dans 3 h 55" } ],
  "aujourdhui": "<JourPlanning>",
  "demain": "<JourPlanning>",
  "a_valider": 3,
  "taches_du_jour": [ "<Tache>" ],
  "projets_actifs": [ { "id": "prj_x", "titre": "Portfolio", "avancement": 40, "priorite": "critique", "prochaine_action": "…" } ],
  "capture_planning": { "demandee": true, "message": "Ton planning de travail s'arrête demain, samedi 28 novembre." },
  "notes_en_attente": 1
}
```
- `statut_actuel.type` : `"cours" | "travail" | "evenement" | "trajet" | "libre" | "nuit"` (nuit = avant 07:00 ou après 22:30).
- `prochains` : 6 prochains éléments (cours, travail, événements) à partir de maintenant, sur 7 jours, triés.
- `taches_du_jour` : jusqu'à 5 tâches non faites, critiques puis importantes, échéance la plus proche d'abord.
- `capture_planning.demandee` : vrai si `travail_a_jour_jusqu_au` ≤ demain (ou absent).

### Bilans
- `GET /api/bilans` → `[ { "date", "genere_le", "lu_le", "accroche", "mot_du_jour": "alacrité" } ]` (plus récent d'abord, 60 max)
- `GET /api/bilans/dernier` et `GET /api/bilans/:date` → bilan complet + `lu_le` ; 404 si absent.
- `POST /api/bilans/:date/lu` → `{ "lu_le": ISO }` (idempotent : garde la première lecture).
- 🔑 `POST /api/bilans` (corps = bilan) → `{ "ok": true, "date", "validations_creees": n }`. Remplace le bilan de la même date. Crée une Validation par rappel `a_valider` du bilan (`id` du rappel, `non_notifie` = `!notification.envoyee`, `lie_a` → date détectée pour remplir date/heure/source) ; ne touche jamais une validation déjà répondue.

### Projets, tâches, idées
- `GET /api/projets[?statut=en_cours]` → `Projet[]` (non terminés d'abord, puis priorité, puis échéance).
- `POST /api/projets` `{ titre, priorite?, description?, echeance?, prochaine_action?, statut? }` → `Projet` (201).
- `GET /api/projets/:id` → `Projet & { taches: Tache[] }`.
- `PATCH /api/projets/:id` (champs modifiables : titre, description, priorite, statut, echeance, prochaine_action, avancement_manuel) → `Projet`.
- `DELETE /api/projets/:id` → `{ "ok": true }` (les tâches du projet sont supprimées).
- `GET /api/taches[?projet=<id>|aucun][&fait=0|1]` → `Tache[]`.
- `POST /api/taches` `{ titre, priorite?, projet_id?, echeance?, duree_min?, note? }` → `Tache` (201).
- `PATCH /api/taches/:id` (titre, priorite, fait, projet_id, echeance, duree_min, note, ordre) → `Tache` ; `fait: true` remplit `fait_le`. Sur une tâche `origine: "notion"`, changer `fait` coche ou décoche la case dans Notion (envoi immédiat, sinon à la synchro suivante).
- `DELETE /api/taches/:id` → `{ "ok": true }` ; 409 pour une tâche venue de Notion (à supprimer dans Notion).
- `GET /api/idees[?archivee=0|1]` → `Idee[]`.
- `POST /api/idees` `{ texte, tags? }` → `Idee` (201).
- `PATCH /api/idees/:id` (texte, tags, archivee) → `Idee`. `DELETE /api/idees/:id`.
- `POST /api/idees/:id/convertir` `{ "vers": "tache"|"projet", "priorite"? }` → `{ "idee": Idee, "tache"|"projet": … }` (l'idée est archivée avec `convertie_en`).

### Planning et agenda
- `GET /api/planning?debut=AAAA-MM-JJ&jours=7` (défauts : aujourd'hui, 7 ; max 31) → `{ "a_jour_jusqu_au": date|null, "jours": JourPlanning[] }`.
- `PUT /api/planning/travail` `{ "plages": [ { "date", "debut", "fin", "libelle"? } ], "repos": [date], "inconnus": [date], "a_jour_jusqu_au": date }` → remplace travail, repos et jours inconnus sur les dates fournies → `{ "ok": true }`. Avec Notion configuré, la page « Emploi du temps » fait la même chose toutes les 10 min.
- `GET /api/vacances` → `[ { id, debut, fin, libelle } ]` ; `POST /api/vacances` `{ debut, fin, libelle? }` ; `DELETE /api/vacances/:id`.
- `POST /api/evenements` `{ titre, date, debut?, fin?, lieu?, toute_journee? }` → `Evenement` (source manuel). `DELETE /api/evenements/:id` (manuel seulement).
- `POST /api/agenda/rafraichir` → relit les flux iCal de `MONMATIN_ICS_URLS` → `{ "ok": true, "evenements": n, "erreurs": [] }`. Le serveur le fait aussi toutes les 15 min. Sans URL configurée : `{ ok: true, evenements: 0, erreurs: ["aucun flux iCal configuré"] }`.

### Validations
- `GET /api/validations[?statut=en_attente|repondues|toutes]` (défaut en_attente) → `Validation[]` (date la plus proche d'abord).
- `POST /api/validations/:id` `{ "reponse": "oui"|"non" }` → `Validation`. On peut changer d'avis tant que les agents ne l'ont pas traitée.

### Notes pour l'assistant
- `GET /api/notes[?limite=30]` → `Note[]` (plus récentes d'abord, lues ou non). `POST /api/notes` `{ texte }` → `Note` (201). `DELETE /api/notes/:id` (non lue seulement).

### Notion
- `GET /api/notion` → `{ "configure": bool, "pages": { "objectifs", "emploi_du_temps", "memoire" }, "derniere": { ok, erreurs, objectifs, emploi_du_temps, le }|null }`.
- `POST /api/notion/synchroniser` → lance la synchro tout de suite (sinon toutes les 10 min) → même objet que `derniere`.
- Objectifs : une case à cocher = une tâche ; priorité tirée de la section (Critique / Important / S'en rappeler) ou de la couleur. Emploi du temps : lignes « Lundi 2 : 09:30 à 19:00 », « Mardi 1er décembre : repos », « Jeudi 3 au dimanche 6 décembre : inconnu », section vacances.

### Widget (Scriptable, iPhone)
`GET /api/widget` → `{ "statut": "Au travail jusqu'à 12 h 30", "prochain": "Cours à 14 h", "a_valider": 3, "bilan_lu": false, "projets": [ { "titre", "avancement" } ] }`

### Agents 🔑
- `GET /api/agents/etat` → `{ "taches": Tache[], "projets": Projet[], "idees": Idee[], "validations_repondues": Validation[], "parametres": {...} }`
- `POST /api/agents/validations/traitees` `{ "ids": [..] }` → marque comme prises en compte (champ interne `traitee_le`).
- `GET /api/agents/contexte[?maintenant=ISO]` → `{ "notes": Note[] (non lues), "memoire": [ { date, memoire, podcast } ] (14 derniers bilans), "taches", "planning": { a_jour_jusqu_au, jours (8) } }`. Utilisé par `matin/preparer.mjs`.
- `POST /api/agents/notes/lues` `{ "ids": [..] }` → marque les notes comme lues par l'assistant.

## Données de démonstration

`npm run seed` (ou `node server/seed.js`) : vide la base de dev et crée des données **fictives relatives à aujourd'hui** (bilan du jour non lu, bilan d'hier lu, 3 projets dont un à 40 %, tâches seules, idées, travail de la semaine, 2 événements, 1 vacances future, 3 validations en attente). Rien de personnel.
