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
   Google Agenda ──(iCal secret, 15 min)──► événements
   Notion ◄──(API, 10 min)──► tâches (page Objectifs, coches dans les deux sens)
                              travail, repos, vacances (page Emploi du temps, lecture)
   mon-matin-bilan.timer (4 h 30) → matin/lancer.sh
        1. preparer.mjs   appli + Notion + Open-Meteo + notes → travail/entrees/
        2. claude -p      agents (meteo-actu, objectifs, planning, mot-du-jour, synthese = l'assistant)
        3. publier.mjs    POST /api/bilans (jeton), notes lues, validations traitées
        4. voix.mjs ──────► Voice Studio (autre VM, processeur) → audio/AAAA-MM-JJ.m4a
```

## Filières (onglets de l'appli)

| Onglet | Contenu |
|---|---|
| Accueil | ce que tu fais maintenant (cours, travail, trajet, libre jusqu'à…), bilan du jour (à écouter s'il n'est pas lu, résumé sinon), prochains événements, priorités, nombre à valider |
| Bilan | podcast (audio si disponible, sinon voix du téléphone), météo, actualités, mails, mot du jour, historique de tous les bilans |
| Projets | projets avec avancement calculé par leurs tâches, tâches seules, idées mises de côté (convertibles en tâche ou projet) |
| Agenda | semaine : cours fixes, travail, événements Google, créneaux libres, charge |
| À valider | dates repérées dans les mails et questions des agents, Oui / Non, ajout à Google Agenda |

## Choix

- **Un seul service Node sans dépendance** : `git pull` suffit, rien à compiler, rien à mettre à jour côté npm. `node:sqlite` est intégré à Node depuis la 22.
- **Tailscale fait l'authentification** (seuls tes appareils atteignent l'adresse) ; option `MONMATIN_LOGINS` pour n'accepter que ton compte. Pas de mot de passe dans l'appli. Le chiffrement côté client de la version FTP n'est plus utile ici.
- **Google Agenda en lecture par iCal secret** : aucune autorisation OAuth à gérer. L'ajout d'un événement passe par un lien pré-rempli dans « À valider ».
- **Mémoire** : toute l'histoire dans SQLite + fichiers JSON sur le HDD (voir plus bas).
- **Notion reste ta source** pour les objectifs et l'emploi du temps : tu continues d'écrire là-bas, l'appli recopie.

## L'assistant et sa mémoire

- La personnalité est dans `agents/kron.md` (dépôt, sans donnée personnelle) ; ce qu'il sait de toi est dans `/etc/mon-matin/kron-contexte.md` (hors dépôt).
- Chaque bilan contient une entrée `memoire` ; le bilan suivant relit les 14 dernières. La page Notion « Mémoire » n'est lue que tant que l'appli n'a encore aucun bilan.
- Les notes laissées depuis l'Accueil (« j'étais à la salle ») sont lues au bilan suivant, puis marquées lues.
- Les agents n'écrivent rien dehors : ni Notion, ni mail, ni agenda. Seule l'appli coche les cases Notion, quand tu coches dans l'appli.

## Étapes suivantes

1. Régler la voix de l'assistant (`voix/preset.json`).
2. Mails dans le bilan (lecture Gmail depuis le conteneur).
3. Scrapers (Outlook, emploi du temps de cours).
4. Widget iPhone (Scriptable, `GET /api/widget`) ; statistiques du homelab dans un conteneur séparé.
