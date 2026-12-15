# Ce qu'il reste à connecter

L'appli tourne dès l'installation (avec `--demo`, sur des données fictives). Voici, dans l'ordre, ce qui la branche sur ta vraie vie. Tout se règle dans `/etc/mon-matin/env` sur le conteneur (modèle commenté : `deploy/env.example`), sauf mention contraire.

| # | Quoi | Comment | État |
|---|---|---|---|
| 1 | **Conteneur + Tailscale** | `deploy/install.sh --config …` sur un LXC Debian vierge ; ouvrir le lien Tailscale affiché | prêt |
| 2 | **Ton compte seulement** | ton login Tailscale dans `MONMATIN_LOGINS` | 1 ligne |
| 3 | **Notion** | notion.so/profile/integrations → nouvelle intégration interne → « Secret » dans `MONMATIN_NOTION_TOKEN`. Partage avec l'intégration une page parente (ex. « Mon matin ») ou tes pages existantes (••• → Connexions). Puis `node /opt/mon-matin/deploy/notion-init.mjs --env /etc/mon-matin/env` : il vérifie les pages configurées, reprend celles du même nom et **crée celles qui manquent** au bon format (voir `docs/DEPLOIEMENT.md`) | script prêt |
| 4 | **Claude (bilan du matin)** | sur ton PC : `claude setup-token` (abonnement) → `CLAUDE_CODE_OAUTH_TOKEN` | prêt |
| 5 | **Voice Studio** | `deploy/voicestudio.sh` sur une autre VM/LXC → recopier `MONMATIN_VOIX_URL` et `MONMATIN_VOIX_CLE` ; accepter toi-même la licence du modèle | prêt, réglage de la voix en cours |
| 6 | **Voix de l'assistant** | `voix/preset.json` (dépôt) ; tant qu'il manque, pas d'audio et le téléphone lit le bilan | en cours |
| 7 | **Google Agenda (lecture et écriture)** | Réglages → « Google Agenda » : console.cloud.google.com → nouveau projet → activer « Google Calendar API » → IAM et administration → Comptes de service → créer → Clés → Ajouter une clé JSON → la coller dans l'appli, indiquer l'agenda principal (ton adresse Gmail), puis **partager chaque agenda avec l'adresse du compte de service** (droit « Apporter des modifications aux événements »). Agendas Travail et Cours facultatifs | prêt |
| 7 bis | **Calendriers iCal (cours, travail)** | Réglages → « Calendriers iCal » : coller l'adresse iCal (HyperPlanning de l'école : Emploi du temps → « iCal » → copier l'adresse), choisir « Mes cours » ou « Mon planning de travail ». Les cours s'affichent avec leur matière et leur salle. Priorité : cours = Google > iCal > horaires fixes ; travail = Google > iCal > Notion. L'adresse est un secret : elle ne se met jamais dans le dépôt. Ancienne méthode : `MONMATIN_ICS_URLS` (événements seulement) | prêt |
| 8 | **Vider la démo** | une fois Notion branché : `systemctl stop mon-matin`, supprimer `/var/lib/mon-matin/mon-matin.db*`, `systemctl start mon-matin` | — |
| 9 | **HDD** | montage Proxmox + `install.sh --archives /mnt/archives` (archives des bilans, audio, sauvegardes) | prêt |
| 10 | **Ancienne routine** | la tâche planifiée « Bilan du matin » sur ton PC continue de tourner ; à couper par toi quand le conteneur a fait ses preuves | ta décision |

## Ce qui marche sans rien brancher

- Tâches, projets, idées, agenda (cours fixes), validations, notes pour l'assistant.
- Le bilan du matin tourne sans Notion (avec les tâches de l'appli) et sans Voice Studio (lecture par le téléphone). Il lui faut seulement le jeton Claude.

## Plus tard

| Quoi | Où |
|---|---|
| Mails (Gmail) dans le bilan : l'agent `mails` est prêt, il manque un accès en lecture depuis le conteneur | agents |
| Scraper du planning de travail | conteneur séparé : écrit dans la page Notion « Emploi du temps » (lue toutes les 10 min) ou `PUT /api/planning/travail` avec le jeton. Si l'employeur propose une adresse iCal, un flux « travail » suffit, sans scraper |
| Scraper Outlook | conteneur séparé, écrit dans l'API avec le jeton |
| Widget iPhone : appli Scriptable sur `GET /api/widget` | iPhone |
| Statistiques du homelab : une tuile dans l'Accueil | conteneur séparé |
