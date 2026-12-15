# Architecture

```
iPhone (écran d'accueil, plein écran)
   │  HTTPS  https://mon-matin.<tailnet>.ts.net   (Tailscale : seuls tes appareils)
   ▼
Conteneur LXC « mon-matin » (Debian, Proxmox)
   tailscale serve ──► Node.js 24 (127.0.0.1:3080), aucune dépendance npm
                         ├─ /api/*     API JSON (docs/API.md)
                         ├─ /*         appli web (web/), PWA sans étape de build
                         ├─ /audio/*   podcasts audio (m4a)
                         └─ SQLite     /var/lib/mon-matin/mon-matin.db (NVMe)
                                       archives, audio, sauvegardes → HDD 4 To (lien)
   Google Agenda ◄──(API, compte de service, 5 min)──► événements, plages Travail / Cours (lecture et écriture)
   Flux iCal secrets (15 min, saisis dans Réglages, typés cours / travail / événements) ──► plages Cours / Travail (matière + salle) ou événements (lecture)
   Priorité du planning : cours = Google > iCal > horaires fixes ; travail = Google > iCal > Notion > inconnu
   Notion ◄──(API, 10 min)──► tâches et projets (page Objectifs, dans les deux sens : tout ce qui est créé dans l'appli y est écrit)
                              travail, repos, vacances (page Emploi du temps, lecture)
   mon-matin-bilan.timer (4 h 30) → matin/lancer.sh
        1. preparer.mjs   appli + Notion + Open-Meteo + notes → travail/entrees/
        2. claude -p      agents (meteo-actu, objectifs, planning, mot-du-jour, synthese = l'assistant)
        3. publier.mjs    POST /api/bilans (jeton), notes lues, validations traitées
        4. voix.mjs ──────► Voice Studio (autre VM, processeur) → audio/AAAA-MM-JJ.m4a (ancien chemin ; voir « Voix du podcast »)
```

### Voix du podcast (Azure AI Speech)

Le téléphone lisait le podcast avec sa voix de synthèse (conflits avec Siri). Le serveur fabrique maintenant un mp3 avec Azure AI Speech et l'appli joue le fichier ; la voix du téléphone n'est plus qu'un dernier recours.

- `server/src/azure-tts.js` : `genererAudio(texte, { cle, region, fetch, journal, maxCaracteres })` → `{ mp3, voix, caracteres, morceaux }`. Requête REST SSML (une seule balise `<voice>`, texte échappé), voix `fr-FR-Vivienne:DragonHDLatestNeural` puis repli `fr-FR-DeniseNeural`, morceaux ≤ 1 500 caractères (paragraphes, sinon phrases) concaténés, une seule voix par fichier (si la voix HD échoue après une nouvelle tentative, tout le texte est refait avec la voix de repli). 401/403/429/5xx/réseau/délai : une nouvelle tentative (1 s ou `Retry-After`, 10 s max), puis repli ; 400 : repli sans nouvelle tentative. Plafond `MONMATIN_AZURE_MAX_CARACTERES` (6 000) : coupe à la fin du dernier paragraphe qui tient. La clé n'apparaît jamais dans une erreur ni un journal.
- `server/src/podcast-audio.js` (`app.audio`) : après chaque import Notion, dépôt de bilan (`POST /api/bilans`) et au démarrage, génère `audio/<date>.mp3` pour aujourd'hui et hier seulement, une génération à la fois, si `SPEECH_KEY` est défini. Écriture dans `.<date>.mp3.part` puis renommage. Marqueur `audio/<date>.json` `{ empreinte (sha1 du texte lu), voix, caracteres, genere_le }` : texte inchangé = aucun appel Azure ; texte changé = régénération ; 2 échecs pour la même empreinte = plus d'essai ce jour-là (compteur en base, remis à zéro par « Régénérer l'audio du jour »). Journal des caractères : `audio/usage.json` `{ "AAAA-MM": { caracteres, par_jour } }`, affiché dans Réglages (« Voix du podcast »).
- **Priorité des fichiers** (`fichierAudio`) : un `<date>.mp3` accompagné de son marqueur `<date>.json` (donc fabriqué par Azure) passe avant tout autre fichier ; sans marqueur, ordre inchangé (m4a, mp3, opus, ogg, wav), donc un fichier Voice Studio reste prioritaire tant qu'Azure n'a rien fabriqué pour la date.
- Appli : le lecteur partagé joue `podcast.audio_url` (élément `<audio playsinline>` caché, `playbackRate` + `preservesPitch`, `navigator.mediaSession` pour l'écran verrouillé). Pendant la préparation (`podcast.audio_etat = 'en_preparation'`) la page Bilan affiche « Audio en préparation… », propose la voix du téléphone et relit le bilan toutes les 15 s ; une lecture en cours n'est jamais interrompue, le fichier sert à la suivante. Si le fichier ne se lit pas, bascule sur la voix du téléphone avec un toast. Le service worker laisse passer `/audio/` (réseau seul, requêtes Range natives).

### Pauses et musique de fond (ffmpeg)

- **Sujets** (`decouperSujets`) : les balises `§` / `§§` séparent les sujets ; sans balise, chaque paragraphe. Azure est appelé sujet par sujet ; au-delà de 18 requêtes elles sont espacées (quota gratuit : 20 par minute).
- **Voix** (`assemblerVoix`) : silences de bord retirés, 2 s pleines entre les sujets, niveau -16 LUFS. Sans ffmpeg, la voix d'Azure est gardée avec ses pauses (un peu plus longues).
- **Morceau** (`app.musique`) : importé dans Réglages, gardé sans silence de début ni de fin dans `data/musique/fond.flac`.
- **Mixage** : `audio/<date>.musique.mp3`, à côté de la voix seule : musique en boucle sous la voix, fondu de 0,5 s au début ; la voix finie, la musique remonte en 3 s jusqu'à -22 LUFS puis s'éteint en 0,5 s. `<date>.musique.json` retient voix, morceau et volume ; tout changement refait la version (aujourd'hui et hier tout de suite, les autres à leur lecture). Un traitement à la fois.
- **Lecteur** : note de musique active par défaut, barrée quand coupée (choix mémorisé sur le téléphone) ; elle passe d'un fichier à l'autre à la même position. Deux fichiers plutôt que deux lecteurs : iOS ne laisse pas régler le volume depuis la page.
- `MONMATIN_FFMPEG` : chemin de ffmpeg (défaut `ffmpeg`, installé par `deploy/install.sh`).

### Bilans lus dans Notion (source « notion »)

Une tâche planifiée Claude dans le cloud peut écrire le bilan chaque matin dans une page Notion (« Mémoire des 7 derniers bilans »). Le réglage `bilan.source = 'notion'` fait de l'appli un lecteur : `server/src/bilans-notion.js` lit la page (recherche automatique ou adresse enregistrée), analyse les blocs (fonction pure `analyserBlocs`), convertit chaque entrée au format bilan de l'appli (`versBilan`, `source: 'notion'`, rien d'inventé) et l'écrit selon des règles qui ne perdent jamais un texte ni `lu_le` (`decider`, `importerBilansNotion`). Le planificateur de `bilan-quotidien.js` ne lance alors plus rien (pas de doublon ni de consommation Claude). Synchro : démarrage, 10 min, 2 min de 6 h à 10 h tant que le texte du jour manque. Détail des règles : `docs/API.md`, « Bilans lus dans Notion ». En source « appli » (défaut), rien ne change : les agents rédigent le bilan.

Si aucune source n'a jamais été choisie et que Notion est connecté, `detecterSource()` (`bilans-notion.js`) passe seule en source `notion` quand la page contient un bilan lisible, et le rattrapage du planificateur l'attend (60 s au plus) ; en source `notion`, les Réglages masquent Assistant, À propos de toi, Ville du bilan et Too Good To Go, qui ne servent qu'à la rédaction par l'appli (`/api/agents/contexte` → `matin/preparer.mjs`).

`bilan-quotidien.js` transmet à `matin/lancer.mjs` la configuration Notion enregistrée dans l'appli par variables d'environnement `MONMATIN_NOTION_*` (jeton masqué dans le journal) ; `lancer.mjs` les retire de l'environnement de `claude` (`envSansNotion`) : seul `preparer.mjs` les lit.

### Météo du jour écrite dans Notion

La tâche cloud lit mal la météo sur le web : `server/src/meteo.js` (`app.meteoNotion`) la prépare pour elle. Planificateur intégré (passage toutes les 30 s) : un relevé par jour à partir de l'heure réglée (Paris, 06:00 par défaut), rattrapé au démarrage le jour même ; après un échec, nouvel essai toutes les 10 minutes, 6 par jour au plus (compteur en base, remis à zéro quand on enregistre les réglages). Inactif sans `OPENWEATHER_API_KEY`, ville et pays.

- OpenWeather, offre gratuite : géocodage, prévisions par créneaux de 3 h et instant présent. « Aujourd'hui » et « Demain » sont les jours de la ville ; pour aujourd'hui, seuls les créneaux à venir sont résumés.
- Page « Météo du jour » : adresse réglée, sinon dernière page utilisée, sinon recherche du titre exact, sinon création sous le parent de la page des bilans (jamais sous les bilans eux-mêmes). Le titre est vérifié avant toute écriture ; le nouveau texte est ajouté avant d'archiver l'ancien ; les sous-pages et bases (et les blocs qui en contiennent) sont gardées.
- En cas d'échec, la page garde l'ancien texte : la date de la 1re ligne permet de le voir.
- La clé reste dans l'environnement : jamais en base, dans l'API, les journaux ou les erreurs, et retirée de l'environnement de Claude Code.

## Filières (onglets de l'appli)

| Onglet | Contenu |
|---|---|
| Accueil | ce que tu fais maintenant (cours, travail, trajet, libre jusqu'à…), bilan du jour (à écouter s'il n'est pas lu, résumé sinon), prochains événements, priorités, nombre à valider |
| Bilan | podcast (audio si disponible, sinon voix du téléphone), météo, actualités, mails, mot du jour, historique de tous les bilans |
| Projets | projets avec avancement calculé par leurs tâches, tâches seules, idées mises de côté (convertibles en tâche ou projet) |
| Agenda | semaine : cours fixes (ou agenda Cours de Google), travail (Notion ou agenda Travail de Google), événements Google, créneaux libres, charge |
| À valider | dates repérées dans les mails et questions des agents, Oui / Non, ajout à Google Agenda |

Tirer vers le bas pour actualiser (tactile, `web/js/tirer.js` : logique du geste sans DOM, puis visuel) : le soleil de l'icône se lève, les rayons servent de jauge (650 ms), relâcher actualise la page affichée ; « Hors ligne » si la lecture échoue.

## Choix

- **Un seul service Node sans dépendance** : `git pull` suffit, rien à compiler, rien à mettre à jour côté npm. `node:sqlite` est intégré à Node depuis la 22.
- **Tailscale fait l'authentification** (seuls tes appareils atteignent l'adresse) ; option `MONMATIN_LOGINS` pour n'accepter que ton compte. Pas de mot de passe dans l'appli. Le chiffrement côté client de la version FTP n'est plus utile ici.
- **Google Agenda par compte de service** (`server/src/google.js`, `synchro-google.js`) : l'appli tourne sans écran, donc pas d'OAuth navigateur. Une clé JSON (Réglages) signe un JWT RS256 (`node:crypto`) échangé contre un jeton sur l'URL de Google écrite en dur ; l'utilisateur partage ses agendas avec l'adresse du compte. Trois agendas : `principal` (événements ; c'est là que l'assistant écrit), `travail` et `cours` (facultatifs) dont les événements horaires deviennent des plages du planning (genre `travail` / `cours` dans `evenements`, jamais affichés deux fois). Lecture toutes les 5 min (-7 / +120 jours, une synchro à la fois, id local conservé, agenda en erreur = événements précédents gardés). Les flux iCal secrets restent possibles ; un événement présent dans les deux (même UID, même jour) n'est servi qu'une fois, Google gagne (filtre à la lecture, rien n'est supprimé). Écriture : fournisseur `google` (ci-dessous) ; une écriture faite pendant une synchro n'est jamais effacée (compteur d'écritures : la liste lue avant l'écriture est jetée et relue).
- **Mémoire** : toute l'histoire dans SQLite + fichiers JSON sur le HDD (voir plus bas).
- **Notion reste ta source** pour les objectifs et l'emploi du temps : tu continues d'écrire là-bas, l'appli recopie. Dans l'autre sens, ce que tu ajoutes dans l'appli arrive sur la page Objectifs (la seule que lit l'automatisation du bilan) :
  - **Envoi** (`server/src/envoi-notion.js`, `synchro-notion.js`) : une tâche hors projet devient une case à cocher (`to_do`) colorée (rouge = critique, jaune = important, bleu = s'en rappeler) sous l'intitulé de sa priorité, sinon en fin de page ; l'échéance s'ajoute au texte (« Titre — avant le 28 février 2027 »). Un projet devient un titre de niveau 3 « Titre — échéance <date longue> » (couleur = priorité) sous un titre de niveau 2 « Projets » (créé en fin de page au besoin), suivi de ses cases. Une tâche ou un projet envoyé est **lié** (`taches.notion_id`, `projets.notion_id` = id du bloc) ; une tâche liée reste d'origine « appli » mais suit les règles des cases Notion (cocher pousse, Notion reste la source, supprimer la case dans Notion supprime la tâche).
  - **Quand** : tout de suite en arrière-plan après création / modification (`app.pousserNotion()`, la réponse HTTP n'attend pas), et à chaque synchro (10 min) : les tâches (pas encore faites) et projets (pas terminés) non liés d'origine appli ou agents y sont envoyés (rattrapage des anciens et des envois ratés). Sans Notion connecté, rien ne change.
  - **Limite de débit** : les blocs d'un même emplacement partent en un seul appel `PATCH /blocks/{id}/children` (100 max) avec `after` ; 340 ms entre deux appels. Si l'API refuse `after` (400), le lot est ajouté en fin de page.
  - **Idempotence** : un verrou par base (`exclusif`) fait attendre l'une derrière l'autre les synchros et envois ; la synchro envoie puis relit la page sous ce même verrou, donc une case que l'appli vient d'écrire n'est jamais prise pour une nouvelle tâche. Le lien est enregistré après chaque appel ; si l'enregistrement a échoué, la case au texte identique non liée (ou le titre de projet identique) est reprise au lieu d'être recréée. Un lien impossible à enregistrer suspend la relecture de la page pour cette synchro.
  - **Rattachement aux projets** : une case sous un titre de projet reste rattachée à son projet par `notion_id` (jamais déduit du texte ; la synchro ne change ni `projet_id` ni `ordre` d'une tâche existante). Une case ajoutée à la main sous le titre d'un projet connu est rattachée à ce projet. Un titre de projet supprimé dans Notion délie le projet : il est recréé (avec ses cases non liées) à la synchro suivante. Les titres de projet ne changent jamais la section de priorité lue.
  - **Modifications** : titre, priorité (couleur) et échéance d'une tâche liée, titre / échéance / priorité d'un projet → mise à jour du bloc (`notion_a_maj`). Notion ne déplace pas un bloc : changer la priorité d'une case ne la change pas de section. Supprimer une tâche ou un projet de l'appli archive ses blocs (file `notion_a_archiver`, réessayée tant que Notion ne répond pas, et ignorée par la synchro pour ne pas ressusciter la tâche). Une tâche venue de Notion (`origine = 'notion'`) garde la règle d'avant : suppression refusée (409), rien n'est renvoyé sauf la coche.
  - **Erreurs** : elles s'ajoutent à `erreurs` de l'état de synchro (`GET /api/notion`, Réglages) ; la tâche reste locale et repart à la synchro suivante.
  - **Assistant** : ses tâches créées avec Notion passent par le même placement et les mêmes couleurs (`emplacementCase`, `blocCase`), sous le titre du projet quand il est connu ; ce sont des tâches « notion » (texte de la case = titre).

## L'assistant et sa mémoire

- La personnalité se choisit dans Réglages : Aube (`agents/personnalite.md`, dans le dépôt) ou un modèle local `agents/personnalites/<id>.local.md` (hors dépôt, voir `agents/personnalites/LISEZMOI.md`). Ce que l'assistant sait de toi : « À propos de toi » dans Réglages, stocké dans la base.
- Chaque bilan contient une entrée `memoire` ; le bilan suivant relit les 14 dernières. La page Notion « Mémoire » n'est lue que tant que l'appli n'a encore aucun bilan.
- Les notes laissées depuis l'Accueil (« j'étais à la salle ») sont lues au bilan suivant, puis marquées lues.
- Les agents du bilan n'écrivent rien dehors : ni Notion, ni mail, ni agenda. Seul l'assistant de la note (ci-dessous) écrit : dans l'appli, et dans la page Objectifs de Notion pour les tâches.

## Assistant de la note

Une note envoyée depuis l'Accueil déclenche un **arbre de décision** de petits appels Claude Code (routeur sur Sonnet, niveaux 1 et 2 sur Haiku puis Sonnet en cas de doute ; réglages `assistant.modele_routeur`, `assistant.modele`, `assistant.modele_escalade`), un à la fois sur la file, sans aucun outil. Chaque niveau prend une décision étroite avec le seul contexte utile, répond par un JSON validé par un schéma (`server/src/assistant/schema.js`), et son prompt commence par `NIVEAU: <nom>`. Le texte de la note est toujours présenté comme une donnée, jamais comme une consigne.

```
note ──► 0 routeur ──► demandes [{ domaine, texte }]            (agenda | taches | projets | vacances | memoire)
              │
              ├─ memoire : aucune action, gardée pour le bilan
              └─ par demande, en parallèle :
                   1 choix-<domaine>  : { operation, cibles[ids], certitude, phrase? }   (liste du domaine seulement)
                      └─ invalide, certitude < 0,7 ou signal du code → même niveau, modèle d'escalade, contexte enrichi (escalade: true)
                 puis, en séquence, dans l'ordre de la note :
                   garde-fous du code
                   2 params-<domaine> : paramètres exacts (enregistrements visés + table de calendrier)
                   écriture + inverse journalisé
```

- **Niveau 0** : la note et la date à Paris. Le routeur reformule chaque demande de façon autonome, sans calculer de date.
- **Niveau 1** : agenda (événements de J-1 à J+30), tâches (ouvertes + terminées depuis 7 jours, projets), vacances. Il rend l'opération et les ids cibles, jamais de date.
- **Règles** : `agents/assistant-regles.md` (génériques, versionnées) et `<dossier des données>/assistant-regles.md` (personnelles, hors dépôt, éditables dans Réglages) sont relues à chaque appel (6 000 caractères au plus, 3 000 pour les personnelles) et injectées dans un bloc `<regles>` avant la date de chaque prompt. Elles portent les habitudes (durées, trajets, priorités) ; les formats, les opérations et les garde-fous restent dans le code. Format : docs/ASSISTANT-REGLES.md.
- **Niveau 2** : l'opération choisie, les enregistrements complets des seuls éléments visés et une **table de calendrier calculée par le code** (J à J+60 : date, jour, aujourd'hui/demain, semaine ISO) : le modèle copie ses dates dans la table. Pour l'agenda, les plages fixes des 8 prochains jours (cours, travail, vacances, calculées par `planning.js` ; « travail inconnu » n'est pas un repos ; trajet usuel `TRAJET_MIN`) sont jointes sous la table. Sans heure de fin, un événement dure 1 h (règle du code).
- **Escalade** : Haiku d'abord aux niveaux 1 et 2. Le même niveau est refait avec `assistant.modele_escalade` (Sonnet) et un contexte enrichi (règles, plages fixes, listes complètes : tâches sans plafond, agenda de J-7 à J+60) quand la réponse est invalide ou en délai, que `certitude < 0,7`, ou que le code voit un signal : création d'agenda dont le jour ou l'heure n'est pas dans la demande (« après », « tout à l'heure », « ce soir »), deux candidats de proximité presque égale (`contextes.js`). La demande est marquée `escalade: true` dans `assistant_notes.demandes`. Si la seconde réponse échoue, une première décision valide est gardée.
- **Projets** : domaine `projets` (créer, modifier, terminer) ; `projets.creer` accepte `taches` (12 au plus) créées dans le projet, une action chacune ; `taches.creer` accepte aussi un lot (`taches`, `projet_id` commun). Projet et tâches passent par l'envoi groupé de l'appli (`app.pousserNotion()`, `envoi-notion.js`) ; l'annulation supprime les tâches puis le projet et met leurs blocs Notion en file d'archivage (`notion_a_archiver`).
- **Garde-fous (code, pas modèle)** : `certitude < 0,7` → rien, signalé « pas sûr » (la `phrase` du modèle est gardée) ; création d'agenda sans jour dit dont le jour n'est pas aujourd'hui ou dont le début est passé, id absent du contexte, date hors de la table, plus de 3 suppressions dans une demande, plusieurs cibles pour un déplacement, événement d'un agenda externe (ICS : lisible, non modifiable), vacances venant de Notion → refusés avec la raison. Une demande qui échoue (JSON illisible, délai) n'empêche pas les autres ; si toutes échouent, la note passe en erreur et reste gardée pour le bilan.
- **Accès** : tâches locales ou Notion (`origine = 'notion'`, `notion_id`). Avec Notion configuré, créer ajoute une case sous l'intitulé de priorité de la page Objectifs (après la dernière case de la section), terminer / rouvrir / renommer passent par `PATCH /blocks/{id}`, changer la priorité recrée la case sous le bon intitulé (Notion ne déplace pas un bloc), supprimer **archive** le bloc puis retire la ligne. Agenda via `server/src/agenda-ecriture.js`, une interface de fournisseur **asynchrone** (`lister, lire, instantane, creer, deplacer, modifier, supprimer, restaurer, retirer`) : « google » (choisi automatiquement quand Google est configuré avec un agenda principal) ou « appli ». Avec Google : créer écrit chez Google puis en local (source `google`, libellé « … (Google) ») ; si Google est en panne passagère l'événement reste local avec `google_a_pousser = 1` (id Google choisi d'avance, un 409 = déjà créé) et le libellé dit « (pas encore dans Google) » ; déplacer / modifier / supprimer : Google d'abord, puis local, et si Google échoue, refus clair sans rien changer. Les anciens événements `manuel` restent locaux. Modifiables : l'agenda principal (une occurrence de série = son propre id, donc seule cette occurrence change) ; pas `travail` / `cours`, ICS ni événements sur plusieurs jours. L'annulation rejoue l'étape avec le `fournisseur` enregistré dans l'action (suppression annulée = PATCH `status: confirmed`, sinon recréation). Aucune transaction SQLite n'est ouverte pendant un appel réseau. Vacances : ajouter et supprimer.
- **Annuler** : chaque action enregistre dans `assistant_actions` ses étapes inverses (archiver ↔ restaurer, ancien texte, ancienne ligne, événement restauré) et des instantanés avant / après. « Annuler » défait toute la note, dans l'ordre inverse, pendant 24 h.

Fichiers : `server/src/assistant/` (`index.js` file, service et escalade, `regles.js`, `signaux.js`, `niveaux.js`, `prompts.js`, `contextes.js`, `calendrier.js`, `operations.js`, `annulation.js`, `notion-taches.js`, `appel.js`, `schema.js`).

## Format de la page Notion des bilans

Chaque entrée : `## Bilan du mercredi 9 décembre 2026`, `### Sujets traités` (puces « Monde : … »), `### Annoncé pour la suite`, `### Texte du podcast envoyé`. Le texte du podcast est gardé tel quel en base ; l'appli le découpe en rubriques à la lecture (`server/src/bilan-rubriques.js`, module pur).

**Balises (prioritaires)**, lignes seules, jamais prononcées (`texteLu` les retire) :

- `§§ METEO`, `§§ MONDE`, `§§ FRANCE`, `§§ INFORMATIQUE`, `§§ JOURNEE`, `§§ OBJECTIFS`, `§§ MOT`, `§§ PENSEE`, `§§ COURRIER` ouvrent une rubrique (casse, accents et espaces libres ; un nom inconnu devient une rubrique de ce titre) ;
- `§ Titre court` ouvre un sujet dans la rubrique en cours ;
- une balise peut être seule dans un bloc Notion ou en tête d'un paragraphe, suivie d'un retour à la ligne ;
- un titre Notion « Météo », « Monde »… placé sous « Texte du podcast envoyé » compte comme `§§ Météo` ;
- le texte avant la première balise est l'ouverture (omise si elle est courte : date, bonjour).

**Sans balise** : la rubrique de chaque paragraphe est devinée d'après son début (« À Lille, … degrés », « Dans le monde », « En France », « En informatique », « Ta journée », « Objectifs », « Mot du jour », « Une pensée », « Pour finir »…). Un paragraphe non reconnu continue la rubrique précédente. Sous 3 rubriques reconnues : une seule rubrique « Le bilan ». Les sujets de Monde, France et Informatique reçoivent un titre quand un libellé des « Sujets traités » (« Ukraine : … ») apparaît dans les 120 premiers caractères du paragraphe. Une amorce redondante (« Ta journée. », « Mot du jour : ») est retirée de l'affichage seulement.

**Sans texte** (jours anciens) : une rubrique par sujet, découpée en puces sur « ; » (hors parenthèses et guillemets), les puces sans intérêt (« rien de nouveau vérifié »…) étant retirées. Les annonces deviennent « À venir » (date à gauche, texte à droite).

## Étapes suivantes

1. Régler la voix de l'assistant (`voix/preset.json`).
2. Mails dans le bilan (lecture Gmail depuis le conteneur).
3. Scrapers (Outlook, emploi du temps de cours).
4. Widget iPhone (Scriptable, `GET /api/widget`) ; statistiques du homelab dans un conteneur séparé.
