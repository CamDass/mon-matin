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
  - Écritures (`POST`, `PUT`, `PATCH`, `DELETE`) venues de la page d'un autre site : 403. Le serveur lit `Sec-Fetch-Site` (seuls `same-origin` et `none` passent), à défaut `Origin` (même hôte que `Host` ou `X-Forwarded-Host`). Les agents et les scripts, qui n'envoient ni l'un ni l'autre, ne sont pas concernés.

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
JourPlanning { date, libelle: "jeudi 27 novembre", vacances: bool, cours: Plage[], cours_source: "google"|"ics"|"fixe",
               travail_statut: "connu"|"repos"|"inconnu", travail_source: "google"|"ics"|"notion"|null,
               travail: Plage[], evenements: Evenement[], creneaux_libres: Plage[], charge: "vide"|"chargee"|"tres_pleine"|"inconnue" }
// Plage { debut, fin, libelle?, lieu? } : pour un cours, libelle = matière, lieu = salle
```

Le **bilan** est l'objet produit par l'agent de synthèse : format `agents/schemas/bilan.schema.json` (champs utilisés par l'appli : `date`, `genere_le`, `meteo`, `planning`, `taches`, `projets`, `rappels`, `mails`, `mot_du_jour`, `podcast { texte, mots, audio_url? }`, `bilan_rapide { markdown, sources }`, `actualites?`, `erreurs`). Le serveur ajoute `lu_le` (ISO|null).

### Règles de planning (calcul serveur)

- **Chaîne de sources**, de la plus fiable à la moins fiable. Une source en couvre les jours d'aujourd'hui à son dernier événement (un jour sans événement y est un jour sans cours ou sans travail) ; au-delà, on passe à la suivante.
  - Cours : 1. agenda Google « cours » (`cours_source: "google"`) ; 2. flux iCal de type « cours » (`"ics"`) ; 3. horaires fixes (`"fixe"`).
  - Travail : 1. agenda Google « travail » ; 2. flux iCal de type « travail » ; 3. page Notion « Emploi du temps » ou `PUT /api/planning/travail` (`"notion"`) ; 4. `travail_statut: "inconnu"` (`travail_source: null`).
- Cours fixes (configurables, `parametres.cours`) : lundi, mardi, jeudi, vendredi 14:00-18:00 ; mercredi 09:00-18:00 ; rien le week-end ; rien pendant une plage de vacances (les vacances ne changent rien aux cours d'un agenda ou d'un flux).
- Travail saisi : plages par date, jours de repos. Date > `travail_a_jour_jusqu_au` → `travail_statut: "inconnu"`. Jour marqué repos → `"repos"`. Jamais d'horaire supposé.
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
  "statut_actuel": { "type": "travail", "libelle": "Au travail", "lieu": null, "depuis": "09:30", "jusqu_a": "12:30",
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
- `meteo` (ou `null`) : dans l'ordre, la météo du bilan du jour ; sinon le relevé OpenWeather du jour (météo écrite dans Notion) ; sinon, pour un bilan Notion, la fourchette de températures écrite dans sa rubrique Météo (`conditions` et `conseil` à `null`).
- `statut_actuel.type` : `"cours" | "travail" | "evenement" | "trajet" | "libre" | "nuit"` (nuit = avant 07:00 ou après 22:30).
- `prochains` : 6 prochains éléments (cours, travail, événements) à partir de maintenant, sur 7 jours, triés.
- `taches_du_jour` : jusqu'à 5 tâches non faites, critiques puis importantes, échéance la plus proche d'abord.
- `capture_planning.demandee` : vrai si `travail_a_jour_jusqu_au` ≤ demain (ou absent).

### Bilans
- `GET /api/bilans` → `[ { "date", "genere_le", "lu_le", "accroche", "mot_du_jour": "alacrité" } ]` (plus récent d'abord, 60 max)
- `GET /api/bilans/dernier` et `GET /api/bilans/:date` → bilan complet + `lu_le` ; 404 si absent.
- `POST /api/bilans/:date/lu` → `{ "lu_le": ISO }` (idempotent : garde la première lecture).
- `POST /api/bilans/notion` → synchronise maintenant les bilans de la page Notion (source « notion » seulement, sinon 409) → `{ "ok": bool, "erreurs": [string], "nombre": n, "page": { id, titre, url, auto, autres }|null, "resume": { crees, remplaces, identiques, conserves, futures, demos_supprimes, nombre } }`. Une erreur Notion (`ok: false`) ne supprime rien. Voir « Bilans lus dans Notion » plus bas.
- `podcast.audio_url` : `/audio/AAAA-MM-JJ.mp3` (ou autre format) quand un fichier existe. `podcast.audio_etat` (sans fichier, seulement si `SPEECH_KEY` est défini, pour aujourd'hui et hier) : `"en_preparation"` (génération Azure à venir ou en cours) ou `"echec"` (2 échecs pour ce texte). Voir « Voix du podcast ».
- `podcast.audio_musique_url` : `/audio/AAAA-MM-JJ.musique.mp3?v=…`, le même podcast avec la musique de fond (3,5 s de plus, la musique remonte à la fin), quand un morceau est configuré. Sinon `podcast.musique_etat` : `"en_preparation"` (mixage lancé par cette lecture) ou `"echec"`. Voir « Musique de fond ».
- `GET /audio/<fichier>` : mp3, m4a, opus, ogg, wav seulement (le marqueur `.json` et `usage.json` ne sont pas servis) ; requêtes `Range` → 206 (Safari l'exige), `Cache-Control: no-cache` + ETag (un audio régénéré garde son nom).
- 🔑 `POST /api/bilans` (corps = bilan) → `{ "ok": true, "date", "validations_creees": n }` ; lance en arrière-plan la fabrication de l'audio Azure si `SPEECH_KEY` est défini. Remplace le bilan de la même date. Crée une Validation par rappel `a_valider` du bilan (`id` du rappel, `non_notifie` = `!notification.envoyee`, `lie_a` → date détectée pour remplir date/heure/source) ; ne touche jamais une validation déjà répondue.

### Projets, tâches, idées
- `GET /api/projets[?statut=en_cours]` → `Projet[]` (non terminés d'abord, puis priorité, puis échéance).
- `POST /api/projets` `{ titre, priorite?, description?, echeance?, prochaine_action?, statut? }` → `Projet` (201). Avec Notion connecté, le projet est ajouté en arrière-plan à la page Objectifs (titre de niveau 3 sous « Projets ») ; renommer ou changer échéance / priorité met le titre à jour.
- `GET /api/projets/:id` → `Projet & { taches: Tache[] }`.
- `PATCH /api/projets/:id` (champs modifiables : titre, description, priorite, statut, echeance, prochaine_action, avancement_manuel) → `Projet`.
- `DELETE /api/projets/:id` → `{ "ok": true }` (les tâches du projet sont supprimées ; avec Notion, le titre du projet et ses cases y sont archivés en arrière-plan).
- `GET /api/taches[?projet=<id>|aucun][&fait=0|1]` → `Tache[]`.
- `POST /api/taches` `{ titre, priorite?, projet_id?, echeance?, duree_min?, note? }` → `Tache` (201). Avec Notion connecté, la tâche est ajoutée en arrière-plan à la page Objectifs comme case à cocher colorée (rouge / jaune / bleu selon la priorité), sous l'intitulé de sa priorité ou sous le titre de son projet, avec l'échéance dans le texte (« — avant le 28 février 2027 »). Elle garde `origine: "appli"` ; la réponse n'attend pas Notion. Sans réponse de Notion, l'envoi est repris à la synchro suivante.
- `PATCH /api/taches/:id` (titre, priorite, fait, projet_id, echeance, duree_min, note, ordre) → `Tache` ; `fait: true` remplit `fait_le`. Sur une tâche liée à Notion (case lue dans Notion, ou envoyée par l'appli), changer `fait` coche ou décoche la case, et changer `titre`, `priorite` ou `echeance` d'une tâche envoyée par l'appli met la case à jour (texte et couleur), en envoi immédiat sinon à la synchro suivante.
- `DELETE /api/taches/:id` → `{ "ok": true }` ; 409 pour une tâche venue de Notion (à supprimer dans Notion). Une tâche envoyée par l'appli est supprimée et sa case archivée dans Notion en arrière-plan.
- `GET /api/idees[?archivee=0|1]` → `Idee[]`.
- `POST /api/idees` `{ texte, tags? }` → `Idee` (201).
- `PATCH /api/idees/:id` (texte, tags, archivee) → `Idee`. `DELETE /api/idees/:id`.
- `POST /api/idees/:id/convertir` `{ "vers": "tache"|"projet", "priorite"? }` → `{ "idee": Idee, "tache"|"projet": … }` (l'idée est archivée avec `convertie_en`).

### Planning et agenda
- `GET /api/planning?debut=AAAA-MM-JJ&jours=7` (défauts : aujourd'hui, 7 ; max 31) → `{ "a_jour_jusqu_au": date|null, "jours": JourPlanning[] }`.
- `PUT /api/planning/travail` `{ "plages": [ { "date", "debut", "fin", "libelle"? } ], "repos": [date], "inconnus": [date], "a_jour_jusqu_au": date }` → remplace travail, repos et jours inconnus sur les dates fournies → `{ "ok": true }`. Avec Notion configuré, la page « Emploi du temps » fait la même chose toutes les 10 min.
- `GET /api/vacances` → `[ { id, debut, fin, libelle } ]` ; `POST /api/vacances` `{ debut, fin, libelle? }` ; `DELETE /api/vacances/:id`.
- `POST /api/evenements` `{ titre, date, debut?, fin?, lieu?, toute_journee? }` → `Evenement` (201). Sans Google : source `manuel`. Avec Google configuré (agenda principal) : écrit dans Google puis en local (source `google`) ; si Google est en panne passagère (réseau, 5xx, quota) l'événement est gardé en local, envoyé à la synchro suivante, et la réponse porte `pas_encore_dans_google: true` ; sinon (droit manquant, agenda introuvable…) 502 avec un message clair et rien n'est créé. `DELETE /api/evenements/:id` : événements `manuel` ou de l'agenda principal Google (supprimés chez Google d'abord ; 404/410 = déjà supprimé ; échec chez Google = 502, rien ne change) ; 400 pour un flux ICS, un événement sur plusieurs jours ou une plage Travail / Cours.
- `POST /api/agenda/rafraichir` → relit les flux iCal (ceux de `MONMATIN_ICS_URLS` et ceux enregistrés dans l'appli, toutes les 15 min) **et**, si Google est configuré, Google Agenda (toutes les 5 min) → `{ "ok": true, "evenements": n, "erreurs": [] }`. Sans URL ni Google : `{ ok: true, evenements: 0, erreurs: ["aucun flux iCal configuré"] }`.
- Un événement d'un flux ICS déjà présent dans Google (même UID iCal, même jour) n'est servi qu'une fois (Google gagne ; la ligne ICS n'est pas supprimée). Les événements horaires des agendas Google **Travail** et **Cours** ne sont pas des `Evenement` : ce sont des plages `travail` / `cours` du jour (`libelle` = titre, `lieu` si présent). De aujourd'hui jusqu'au dernier événement horaire de l'agenda Cours, elles remplacent les cours fixes (jour sans événement = pas de cours ; les vacances ne retirent que les cours fixes) ; jusqu'au dernier événement de l'agenda Travail, elles remplacent les plages Notion / manuelles (jour sans événement = repos) et `a_jour_jusqu_au` est au moins cette date (plus de capture réclamée). Au-delà, comportement d'avant.

### Validations
- `GET /api/validations[?statut=en_attente|repondues|toutes]` (défaut en_attente) → `Validation[]` (date la plus proche d'abord).
- `POST /api/validations/:id` `{ "reponse": "oui"|"non" }` → `Validation`. On peut changer d'avis tant que les agents ne l'ont pas traitée.

### Notes pour l'assistant
- `GET /api/notes[?limite=30][&en_attente=1]` → `Note[]`, plus récentes d'abord, lues ou non. Avec `en_attente=1` : seulement les notes que le bilan n'a pas encore lues (`lue_le` nul), de la plus ancienne à la plus récente. Chaque note porte `assistant` : `null` (non confiée à l'assistant) ou `{ etat: "en_cours"|"fait"|"erreur"|"annule", phrase, nb_actions, peut_annuler }`, où `phrase` est lisible (« L'assistant a fait 2 changements », « En cours… », « Rien à faire », « Pas sûr, laissé au bilan », « Changements annulés », « Pas traitée par l'assistant, laissée au bilan »). Même source que `GET /api/notes/:id/assistant`.
- `DELETE /api/notes/:id` → `{ ok: true }`. Retire une note non lue de la file du bilan ; ce que l'assistant a déjà changé (tâches, agenda…) reste en place. Ses lignes `assistant_notes` / `assistant_actions` sont supprimées avec elle (clé étrangère `ON DELETE CASCADE`) : l'annulation n'est alors plus possible. 404 si la note n'existe pas ou a déjà été lue par le bilan ; 409 si l'assistant la traite encore (`en_cours`).
- `POST /api/notes` `{ texte }` → `Note & { assistant: { etat: "en_cours" } | null }` (201, tout de suite). La note est toujours gardée pour le bilan du matin. Si Claude Code est connecté, l'assistant la traite en arrière-plan (une note à la fois) ; sinon `assistant` vaut `null`.

#### Assistant des notes
Un arbre de petits appels Claude Code (routeur sur Sonnet, niveaux 1 et 2 sur Haiku, escalade vers Sonnet : réglages `assistant.modele_routeur`, `assistant.modele` et `assistant.modele_escalade` de la table `parametres`, modifiables dans Réglages), sans aucun outil (`-p --output-format json --max-turns 1 --tools ""`), chacun avec une seule décision et un JSON validé par un schéma : 0) le routeur découpe la note en demandes (`agenda`, `taches`, `projets`, `vacances`, `memoire`) ; 1) pour chaque demande, l'opération et les cibles (ids du contexte) avec une `certitude` ; 2) les paramètres exacts, avec les seuls enregistrements visés et une table de calendrier calculée par le code (le modèle ne calcule jamais une date). Les règles de l'utilisateur (`agents/assistant-regles.md` + `<dossier des données>/assistant-regles.md`, voir docs/ASSISTANT-REGLES.md) sont injectées dans chaque prompt. Escalade : un niveau 1 ou 2 invalide (JSON, schéma, délai), à `certitude` < 0,7, ou signalé par le code (création d'agenda dont le jour ou l'heure ne figure pas dans la demande, deux candidats presque à égalité) est refait avec le modèle d'escalade et un contexte enrichi ; la demande porte alors `escalade: true`. Garde-fous du code : certitude < 0,7 → « pas sûr » ; création d'agenda sans jour dit (« après les cours ») : seulement aujourd'hui et pour un début à venir, sinon « Pas sûr de la date : rien créé » ; id inconnu, date hors de la table (60 jours), plus de 3 suppressions, événement d'un agenda externe (ICS), vacances de Notion → refusés et signalés ; chaque action appliquée garde son inverse. L'assistant n'écrit pas de réponse, au plus une `phrase` courte. Détail : docs/ARCHITECTURE.md, « Assistant de la note ».
- Projets : l'assistant crée (avec ses tâches, `taches`, 12 au plus, une action journalisée par tâche), modifie et termine des projets. Un projet et ses tâches créés par l'assistant sont écrits en local puis envoyés dans Notion par l'envoi groupé de l'appli (`app.pousserNotion()`) ; un seul « Annuler » retire les tâches puis le projet (blocs Notion mis en file d'archivage). Une tâche existante au titre du projet n'est pas modifiée : le doublon est signalé dans la `phrase`.
- Notion (si configuré) : l'assistant crée, termine, rouvre, renomme, change la priorité (la case est recréée sous le bon intitulé) et supprime (le bloc est archivé) les cases de la page Objectifs ; sans Notion, tout reste local.
- `GET /api/notes/:id/assistant` → `{ etat: "en_cours"|"fait"|"erreur"|"annule", demandes: [{ domaine, texte, extrait?, escalade?: true }], actions: [{ type, libelle, domaine }], ignorees: [{ type, domaine, raison }], phrase?: string, erreur?: string, peut_annuler: bool }`. `libelle` est court et en français (« Tâche ajoutée : Dentiste », « Événement déplacé : Réunion → jeu. 10 déc. 15 h »). `raison` est claire (« pas sûr », « événement d'un agenda externe (non modifiable) », « id inconnu… »). 404 si la note n'a pas été confiée à l'assistant. `erreur` (réponse illisible, délai dépassé…) : la note reste notée pour le bilan ; si une seule demande échoue, les autres continuent (elle figure alors dans `ignorees`).
- `POST /api/notes/:id/annuler` → même objet, `etat: "annule"`. Annule toute la note : rejoue en sens inverse l'inverse de chaque action (table `assistant_actions` : Notion archivé/restauré, texte et coche rétablis, événement restauré, ligne locale réécrite). Une seule fois et dans les 24 h suivant le traitement, sinon 409 ; 409 aussi si Notion est injoignable (les actions déjà défaites restent défaites, on peut réessayer).

### Notion
- `GET /api/notion` → `{ "configure": bool, "pages": { "objectifs", "emploi_du_temps", "memoire" }, "derniere": { ok, erreurs, objectifs, emploi_du_temps, le }|null }`.
- `POST /api/notion/synchroniser` → lance la synchro tout de suite (sinon toutes les 10 min) → même objet que `derniere` (503 si Notion n'est pas relié). C'est le bouton « Actualiser maintenant » de Réglages → Notion : il relit **tout** ce qui vient de Notion (tâches et projets, planning de travail, repos, vacances) et, quand le bilan est en mode « Lu dans Notion », relit aussi les bilans : la réponse porte alors `bilans: { ok, nombre, erreurs, page, resume }` (son propre résultat, `ok` ne le prend pas en compte). Elle commence par envoyer les tâches et projets de l'appli pas encore dans Notion ; `envoi: { taches, projets, reprises }` n'apparaît que si quelque chose est parti. Les erreurs d'envoi (immédiat ou synchro) sont dans `erreurs` / `ok`.
- Objectifs : une case à cocher = une tâche ; priorité tirée de la section (Critique / Important / S'en rappeler) ou de la couleur. Emploi du temps : lignes « Lundi 2 : 09:30 à 19:00 », « Mardi 1er décembre : repos », « Jeudi 3 au dimanche 6 décembre : inconnu », section vacances.

### Installation (Claude)
- `GET /api/installation/claude` → `{ "installe": bool, "version": string|null, "connecte": bool, "methode": "compte"|"jeton"|"cle"|null, "abonnement": string|null }` : lit `claude auth status`, donc la session de Claude Code de la machine. L'appli ne pilote pas la connexion (`claude auth login` se lance dans un terminal) ; le front propose « Revérifier ».
- `POST /api/installation/claude/jeton` `{ "jeton" }` : enregistre un jeton `claude setup-token` (`sk-ant-oat…`) ou une clé d'API (`sk-ant-api…`) → même objet que le `GET`. `DELETE /api/installation/claude` oublie le jeton ou la clé enregistrés.

### Réglages et personnalité de l'assistant
- `GET /api/reglages` → `{ "personnalite": { "nom", "prompt", "prompt_defaut", "personnalise", "modele": "aube", "modeles": [ { "id", "nom", "local" } ] }, "a_propos", "bilan": { "actif", "heure", "modele", "source": "appli"|"notion", "page_bilans": id|null, "notion": { "derniere_synchro": ISO|null, "ok": bool|null, "page": { "id", "titre", "url", "auto", "autres" }|null, "erreurs": [string], "nombre": n, "resume": {…}|null, "en_cours": bool } }, "meteo", "too_good_to_go" }`. `prompt_defaut` est le texte du modèle choisi ; `prompt` celui en vigueur (personnalisé ou non). Le contexte d'un modèle local (`<id>-contexte.local.md`) n'y figure jamais.
- `PUT /api/reglages/personnalite` `{ "modele" }` choisit un modèle (400 si inconnu) et remet à zéro le nom et le texte personnalisés ; `{ "nom", "prompt" }` les personnalise (`prompt` vide ou identique au modèle = retour au texte du modèle). Réponse : `GET /api/reglages`.
- `PUT /api/reglages/assistant` `{ "modele"?, "modele_escalade"?, "modele_routeur"?: "haiku"|"sonnet"|"opus", "regles"?: texte }` (400 sinon) : modèles de l'assistant des notes (niveaux 1 et 2, seconde chance, routeur) et règles personnelles (`<dossier des données>/assistant-regles.md`, 3 000 caractères au plus ; vide = fichier supprimé). Lus dans `GET /api/reglages`, clé `assistant` : `{ modele, modele_escalade, modele_routeur, modeles, regles, regles_max }`.
- `PUT /api/reglages/bilan` `{ "actif"?, "heure"?, "modele"?, "source"?: "appli"|"notion", "page_bilans"?: adresse ou id de page Notion | null }` (400 si la page est illisible). Passer en source « notion », ou changer la page, lance tout de suite une récupération (la réponse contient son résultat dans `bilan.notion`).
- `POST /api/bilan/lancer` : 409 en source « notion » (l'appli n'écrit pas de bilan) ; 409 aussi si un bilan tourne déjà. `GET /api/bilan/execution` : `prochain` vaut `null` en source « notion ».
- Modèles : « Aube » (`agents/personnalite.md`, dans le dépôt) et ceux de `agents/personnalites/<id>.local.md` (ignorés par git, propres à la machine ; voir `agents/personnalites/LISEZMOI.md`). Fichiers relus à chaque appel ; modèle introuvable : retour à Aube.

### Météo du jour écrite dans Notion
- `GET /api/reglages/meteo-notion` (aussi dans `GET /api/reglages`, clé `meteo_notion`) → `{ "actif": bool, "ville", "pays": "FR"|null, "pays_nom", "heure": "06:00", "page": id|null, "cle_presente": bool, "en_cours": bool, "dernier_succes": ISO|null, "derniere_erreur": { "le", "message" }|null, "page_url": string|null }`. Jamais la clé. (Distinct de `meteo`, la ville du bilan rédigé par l'appli.)
- `PUT /api/reglages/meteo-notion` `{ "actif"?, "ville"?, "pays"?: nom français ou code ISO à 2 lettres, "heure"?: "HH:MM" (Paris), "page"?: adresse ou id de page Notion | null }` → `GET /api/reglages`. 400 : pays inconnu, virgule dans la ville, page ou heure illisible, activation sans ville ni pays. La ville est vérifiée au relevé.
- `GET /api/meteo[?maintenant=ISO]` → `{ "meteo": { "source": "openweather", "ville", "temp_c", "ressenti_c", "conditions", "min_c", "max_c", "texte": "averses jusqu'à 11 h, 9 °C l'après-midi", "releve_le": ISO }|null }`. Relevé OpenWeather en direct pour la ligne météo de l'accueil, appelé à l'ouverture de la page : un relevé de moins d'1 minute est réutilisé, sinon nouveau relevé (le client n'envoie pas non plus la requête si la précédente date de moins d'1 minute) ; le serveur en refait aussi un toutes les heures. Lieu : ville + pays des réglages météo Notion, sinon la ville du bilan. En cas de panne, l'ancien relevé est gardé 3 h au plus ; `null` sans clé, sans lieu ou sans relevé. Jamais d'erreur HTTP. `GET /api/accueil` porte ce relevé dans `meteo` quand il existe (sinon la météo du bilan : `min_c`, `max_c`, `conditions`, `conseil`).
- `POST /api/reglages/meteo-notion/actualiser` → relève et écrit maintenant (même inactif) → objet du GET. 503 sans `OPENWEATHER_API_KEY`, 400 sans ville ou pays. Un échec du relevé n'est pas une erreur HTTP : voir `derniere_erreur`.

### Voix du podcast (Azure AI Speech)
- `GET /api/reglages/voix` (aussi dans `GET /api/reglages`, clé `voix`) → `{ "configuree": bool, "region", "voix_configuree", "voix_repli", "plafond_caracteres", "en_cours": bool, "derniere": { "date", "voix", "caracteres", "genere_le" }|null, "mois": { "mois": "AAAA-MM", "caracteres", "gratuits": 500000 }, "derniere_erreur": { "le", "date", "message" }|null }`. Jamais la clé, pas même sa fin.
- `POST /api/reglages/voix/regenerer` → même objet ; repart de zéro pour l'audio du jour (efface mp3, marqueur et compteur d'échecs, attend la fin de la génération). 503 sans `SPEECH_KEY`, 409 sans texte de podcast aujourd'hui. Un échec de génération n'est pas une erreur HTTP : voir `derniere_erreur`.

### Musique de fond
- `GET /api/reglages/musique` (aussi dans `GET /api/reglages`, clé `musique`) → `{ "nom": string|null, "volume": 2, "volume_min": 0.5, "volume_max": 10, "en_cours": bool, "erreur": string|null }`.
- `POST /api/reglages/musique?nom=<fichier>` : corps = le MP3 lui-même, `Content-Type: audio/mpeg` (415 sinon), 30 Mo maximum (413). Remplace le morceau. 400 si le fichier n'est pas un MP3 lisible, 503 sans ffmpeg.
- `PUT /api/reglages/musique` `{ "volume": 0.5 à 10 }` : pourcentage du morceau ramené à un niveau de référence (1 à 3 conseillé).
- `DELETE /api/reglages/musique` → retire le morceau et les versions avec musique.

### Bilans lus dans Notion
Réglage `bilan.source` : `appli` (défaut, l'appli rédige son bilan avec les agents) ou `notion` (elle affiche ceux qu'une tâche planifiée externe écrit dans la page Notion « Mémoire des N derniers bilans » ou « Bilans du matin »). En source `notion`, le planificateur de l'appli ne lance plus rien, `prochain` est `null`, et `POST /api/bilan/lancer` répond 409.
- Source automatique : tant qu'aucune source n'a été enregistrée (un simple `PUT` de l'heure ne compte pas), au démarrage et après `POST /api/installation/notion` (dont la réponse et `GET /api/installation` portent `bilan_source`), si Notion est connecté et que la page contient au moins un bilan lisible, la source passe en `notion` (enregistrée) et l'import a lieu ; sinon elle reste `appli`, et le planificateur de bilans attend la fin de cette détection (60 s au plus) avant son rattrapage. Un choix explicite n'est jamais modifié ; désactivée avec `config.synchroNotion = false`.
- Page : `page_bilans` (adresse ou id, mémorisé) ; vide → recherche Notion d'une page au titre correspondant (la plus récemment modifiée si plusieurs, la page choisie est affichée). `notion.memoire` n'est jamais réutilisée.
- Synchro : au démarrage, au changement de source, toutes les 10 min, et toutes les 2 min entre 6 h et 10 h (Paris) tant que le bilan du jour n'a pas de texte de podcast ; une seule à la fois. Désactivée par `config.synchroNotion = false` (tests).
- Format lu : `## Bilan du mercredi 9 décembre 2026` (le plus récent d'abord), `### Sujets traités` (puces « Météo : … », « Monde : … »), `### Annoncé pour la suite`, `### Texte du podcast envoyé` (paragraphes). Titres tolérants (1er, accents, casse, titres repliables, éléments imbriqués) ; une entrée dont le jour de la semaine ne correspond pas à la date est ignorée avec une erreur ; les sous-pages sont ignorées.
- Bilan produit : `{ source: "notion", date, genere_le, accroche, bilan_rapide: { markdown, sources: [] }, notion: { sujets: [{ rubrique, texte }], annonces }, podcast?: { texte, mots }, rappels: [], erreurs: [] }`. Pas de météo chiffrée ni de champ structuré inventé, et jamais de rappel ni de validation. `genere_le` : heure de dernière modification de la page pour l'entrée la plus récente si elle est du jour, sinon `AAAA-MM-JJT06:30:00` (heure de Paris).
- Lecture (`GET /api/bilans/…`, `/api/bilans/dernier`) d'un bilan `source: "notion"` : calculée à chaque lecture, rien n'est réimporté et le texte stocké reste brut. `podcast.texte` est le texte sans balises `§` (ce que lisent la voix, l'accueil et `/api/agents/contexte`), `podcast.mots` est recalculé, `accroche` devient la 1re (ou les 2 premières) phrase(s) de la météo du texte (110 caractères max) quand il y en a une, et deux champs s'ajoutent : `rubriques: [ { id, titre, blocs: [ { titre|null, paragraphes: [string] } ], puces? } ]` (ordre : météo, ma journée, objectifs, monde, france, informatique, courrier, autres, mot du jour, pensée ; `puces: true` quand il n'y a pas de texte et que la rubrique vient des sujets) et `venir: [ { quand, texte } ]` (année en cours omise). Les paragraphes ne sont jamais réécrits. Voir « Format de la page Notion des bilans » dans `docs/ARCHITECTURE.md`.
- Règles d'écriture : contenu identique (empreinte, hors `genere_le`) → rien n'est touché ; `lu_le` est toujours gardé ; un bilan `demo` est remplacé ; une entrée AVEC texte remplace un bilan de l'appli ; une entrée SANS texte n'écrase jamais un bilan qui a un texte (l'automatisation retire le texte le lendemain : celui de la veille reste) mais comble une date absente ; date future ignorée ; erreur Notion = rien de supprimé. Après le premier import réussi, les bilans `demo` restants sont supprimés (base + `bilans/AAAA-MM-JJ.json`).
- `GET /api/accueil` : `bilan` porte en plus `avec_texte` (le bilan a un texte de podcast : sinon pas de bouton « Écouter ») et `source` (`"notion"`|null).

### Calendriers iCal (cours, travail, événements)
Un flux iCal a un **type** : `cours` (plages du planning ; matière et salle), `travail` (plages du planning) ou `evenement` (agenda). Réglage SQLite `ics` : `[ { id, nom, url, genre } ]` ; les adresses de `MONMATIN_ICS_URLS` s'y ajoutent en type `evenement` (`source: "env"`, non retirables d'ici). **L'adresse est secrète** (elle porte l'identifiant) : jamais renvoyée, seulement son hôte ; masquée dans les journaux.
- `GET /api/reglages/ics` → `{ "flux": [ { id, nom, genre, hote, source: "appli"|"env", derniere: { le, ok, nombre, erreur }|null } ] }`.
- `POST /api/reglages/ics` `{ "url", "genre": "cours"|"travail"|"evenement" (défaut « evenement »), "nom"? }` → 201 état + `ajoute: { id, nombre }`. `webcal://` accepté ; 10 flux au plus ; 400 si l'adresse est invalide, déjà ajoutée, ou ne répond pas (le flux est lu tout de suite et **n'est pas gardé** en cas d'échec).
- `DELETE /api/reglages/ics/:id` → état ; retire les événements du flux (400 pour un flux du serveur, 404 inconnu).
- `POST /api/reglages/ics/actualiser` → relit tous les flux maintenant → état.
- Cours HyperPlanning (écoles) : le titre est la **matière** et le lieu la **salle**, lus dans `DESCRIPTION` (`Matière : …`, `Salle : …`, `Mémo : …`) ; « Matière à préciser » devient le mémo ; sans salle, un cours « e-learning » ou « distanciel » a pour lieu « En ligne » ; plus de deux salles : « Salle 1, Salle 2 +3 ». Un flux d'un autre format garde son `SUMMARY` et son `LOCATION`. Heures UTC converties en heure de Paris.
- Fenêtre -7 / +120 jours. Un flux en erreur garde ses événements précédents.

### Google Agenda (compte de service)
Aucun OAuth navigateur : une clé JSON de compte de service, et l'utilisateur partage ses agendas avec l'adresse `client_email` (droit « Apporter des modifications aux événements »). Réglage SQLite `google` : `{ client_email, private_key, agendas: { principal, travail, cours } }`. La clé privée n'est **jamais** renvoyée.
- `GET /api/reglages/google` → `{ "configure": bool (clé + agenda principal), "client_email": string|null, "agendas": { principal, travail, cours }, "derniere": { le, ok, erreurs, nombre }|null }`.
- `PUT /api/reglages/google` `{ "cle_json"?: string, "agendas"?: { principal?, travail?, cours? } }` : `cle_json` est facultative si une clé est déjà enregistrée (on ne garde que `client_email` et `private_key` ; 400 si `type` n'est pas `service_account` ou si la clé est illisible). Les trois agendas doivent être différents ; vide ou null = non configuré. Chaque agenda est testé en lecture ; la clé est enregistrée même si un agenda échoue. → même objet que le GET plus `resultats: { principal?: { ok, erreur? }, travail?, cours? }`.
- `DELETE /api/reglages/google` : oublie la clé et les agendas, retire les événements `google` locaux → état comme le GET.
- `POST /api/reglages/google/synchroniser` : synchro immédiate (503 si Google n'est pas configuré) → état avec `derniere`.
- Lecture : fenêtre -7 / +120 jours, occurrences de séries développées, événements annulés et refusés ignorés, journée entière (fin exclusive chez Google) et événements sur plusieurs jours découpés par jour comme pour l'ICS ; l'id local d'un événement connu est conservé ; un agenda en erreur garde ses événements précédents.

### Mise à jour de l'appli
- `GET /api/maj` → `{ "mode": "serveur"|"local"|"indisponible", "etat": "aucune"|"en_cours"|"ok"|"deja_a_jour"|"echec", "debut", "fin", "version_avant", "version_apres", "message", "journal" }` (`journal` : 30 dernières lignes de `maj.log`). Un état « en_cours » de plus de 15 min est rendu comme « echec ».
- `POST /api/maj` → 202 `{ mode, etat, debut }`. 409 si une mise à jour est déjà en cours, 400 si le mode est « indisponible » (dossier sans `.git`). Mode « serveur » (unité `/etc/systemd/system/mon-matin-maj.path` présente) : écrit `maj.demande` dans le dossier des données, que `mon-matin-maj.path` détecte pour lancer `deploy/maj-depuis-appli.sh` (root → `update.sh`, écrit `maj.etat` et `maj.log`). Mode « local » : `git pull --ff-only` dans le dossier de l'appli, sans tests ni redémarrage.

### Notifications
Web Push (RFC 8291/8292) sans dépendance ; code dans `server/src/notifications.js` et `push.js`. Les clés VAPID sont créées au premier appel et gardées en base ; rien à configurer.
- `GET /api/notifications` → `{ "cle_publique", "reglages": { "actif", "pendant_activite", "motivation": { "actif", "par_jour", "debut", "fin" }, "bilan": { "actif", "heure" }, "echeances": { "actif", "heure" }, "retard": { "actif", "heure" } }, "appareils": [ { "id", "nom", "cree_le", "erreur" } ] }`. Jamais la clé privée ni les adresses d'abonnement.
- `PUT /api/notifications` : mêmes champs que `reglages`, tous facultatifs. `par_jour` de 1 à 6 ; toutes les heures sont acceptées. La journée va de 6 h à 6 h : `motivation.debut` doit précéder `motivation.fin` dans cet ordre (22:00 → 02:00 est valable ; une fin à 06:00 est la fin de la journée).
- `POST /api/notifications/abonnement` `{ "endpoint", "keys": { "p256dh", "auth" } }` (`PushSubscription.toJSON()`) → comme le `GET`, plus `id`. 400 si l'adresse n'est pas un service de push connu (Apple, Google, Mozilla, Microsoft), 415 sans `Content-Type: application/json`, 409 au-delà de 10 appareils.
- `DELETE /api/notifications/appareils/:id` → retire un appareil.
- `POST /api/notifications/essai` `{ "id"? }` → envoie un essai (à un appareil ou à tous) : comme le `GET`, plus `{ "envoyes", "erreurs" }`. 409 sans appareil. Un abonnement périmé (404/410) est retiré.

Quand elles partent (heure de Paris, vérifié chaque minute ; journée de 6 h à 6 h, sauf le bilan qui suit le calendrier). « Libre » = ni cours ni travail (30 min de trajet comprises) ni événement horaire ; `pendant_activite` supprime cette attente.
- **Motivation** : `par_jour` moments libres tirés au sort entre `debut` et `fin`, à une heure d'écart au moins. Un planning de travail inconnu compte comme libre. Le texte vient des projets en cours et des tâches à faire.
- **Échéances** (du jour et du lendemain) et **retard** : une fois par jour chacun, au premier moment libre dans les 6 h à partir de l'heure réglée ; rien s'il n'y a rien.
- **Bilan** : une fois, à partir de l'heure réglée (pendant 6 h au plus), s'il n'est pas déjà lu ; attend l'audio Azure 20 min au plus. Envoyé même pendant le travail.

### Widget (Scriptable, iPhone)
`GET /api/widget` → `{ "statut": "Au travail jusqu'à 12 h 30", "prochain": "Cours à 14 h", "a_valider": 3, "bilan_lu": false, "projets": [ { "titre", "avancement" } ] }`

### Agents 🔑
- `GET /api/agents/etat` → `{ "taches": Tache[], "projets": Projet[], "idees": Idee[], "validations_repondues": Validation[], "parametres": {...} }`
- `POST /api/agents/validations/traitees` `{ "ids": [..] }` → marque comme prises en compte (champ interne `traitee_le`).
- `GET /api/agents/contexte[?maintenant=ISO]` → `{ "notes": Note[] (non lues), "memoire": [ { date, memoire, podcast } ] (14 derniers bilans), "taches", "planning": { a_jour_jusqu_au, jours (8) }, "personnalite": { nom, prompt } }`. `personnalite` est effective : nom et prompt personnalisés, sinon ceux du modèle choisi, avec en plus (modèle local) le contexte `## Ce que <Nom> sait de l'utilisateur`. Utilisé par `matin/preparer.mjs`.
- `POST /api/agents/notes/lues` `{ "ids": [..] }` → marque les notes comme lues par l'assistant.

## Données de démonstration

`npm run seed` (ou `node server/seed.js`) : vide la base de dev et crée des données **fictives relatives à aujourd'hui** (bilan du jour non lu, bilan d'hier lu, 3 projets dont un à 40 %, tâches seules, idées, travail de la semaine, 2 événements, 1 vacances future, 3 validations en attente). Rien de personnel.
