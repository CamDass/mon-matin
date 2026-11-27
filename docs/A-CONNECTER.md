# Ce qu'il reste à connecter

La V1 tourne avec des données fictives. Voici, dans l'ordre conseillé, ce qui la branche sur ta vraie vie.

| # | Quoi | Comment | Où | État |
|---|---|---|---|---|
| 1 | **Conteneur + Tailscale** | `deploy/install.sh --demo` sur un LXC Debian vierge | Proxmox | prêt |
| 2 | **Ton compte seulement** | mettre ton login Tailscale dans `MONMATIN_LOGINS` | `/etc/mon-matin/env` | 1 ligne |
| 3 | **Google Agenda (lecture)** | Google Agenda → Paramètres de l'agenda → « Adresse secrète au format iCal » → `MONMATIN_ICS_URLS` (plusieurs agendas séparés par des virgules) | `/etc/mon-matin/env` | prêt côté serveur |
| 4 | **Planning de travail** | `PUT /api/planning/travail` (plages + repos + « à jour jusqu'au ») : à la main au début, puis par un scraper | API | route prête, pas d'écran de saisie |
| 5 | **Cours fixes et vacances** | cours dans `parametres.cours` (déjà remplis avec ton emploi du temps), vacances via `POST /api/vacances` | API | prêt |
| 6 | **Vider la démo** | supprimer `/var/lib/mon-matin/mon-matin.db` puis redémarrer, une fois tes vraies données branchées | conteneur | — |
| 7 | **Bilan du matin → appli** | les agents déposent leur bilan avec `POST /api/bilans` et le jeton `MONMATIN_JETON_AGENTS`. Deux options : Claude Code installé **dans le conteneur** et lancé par un minuteur systemd (recommandé : tout reste sur le homelab), ou la routine cloud actuelle reliée au tailnet par une clé Tailscale éphémère | conteneur | contrat prêt, agents à brancher |
| 8 | **Valeurs des agents** | copier `agents/config.exemple.json` en `agents/config.local.json` (URL Notion, lien Too Good To Go) — déjà fait sur ton PC, à recopier dans le conteneur | conteneur | — |
| 9 | **Connecteurs des agents** | Gmail, Google Calendar, Notion (la routine actuelle n'a pas Gmail ni Calendar) | Claude | à faire |
| 10 | **Réponses de l'appli → agents** | les agents lisent `GET /api/agents/etat` (Oui / Non, tâches, projets, idées) puis `POST /api/agents/validations/traitees` | API | prêt |
| 11 | **Tâches et projets** | aujourd'hui dans Notion « objectif » : soit les agents recopient Notion → appli chaque matin, soit l'appli devient la source et Notion est abandonné (recommandé à terme) | décision | à trancher |
| 12 | **Podcast audio** | Voice Studio (conteneur séparé) écrit `audio/AAAA-MM-JJ.mp3` dans le dossier des données ; l'appli le lit à la place de la voix du téléphone | HDD | lecteur prêt |
| 13 | **HDD** | montage Proxmox + `install.sh --archives /mnt/archives` (archives des bilans, audio, sauvegardes) | Proxmox | prêt |
| 14 | **Mémoire longue** | les agents lisent l'historique des bilans dans SQLite / `bilans/*.json` au lieu de la mémoire Notion à 7 jours | agents | à faire |
| 15 | **Scrapers** | Outlook, emploi du temps de cours, planning de travail → conteneur séparé, écrivent dans l'API avec le jeton | conteneur séparé | à faire |
| 16 | **Widget iPhone** | appli Scriptable qui lit `GET /api/widget` | iPhone | route prête |
| 17 | **Stats du homelab** | conteneur séparé ; une tuile dans l'Accueil plus tard | conteneur séparé | à faire |

Rien de tout ça n'est nécessaire pour ouvrir l'appli : la démo marche dès l'étape 1.
