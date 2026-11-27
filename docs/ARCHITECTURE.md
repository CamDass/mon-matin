# Architecture

```
iPhone (écran d'accueil, plein écran)
   │  HTTPS  https://mon-matin.<tailnet>.ts.net   (Tailscale : seuls tes appareils)
   ▼
Conteneur LXC « mon-matin » (Debian, Proxmox)
   tailscale serve ──► Node.js 24 (127.0.0.1:3080), aucune dépendance npm
                         ├─ /api/*     API JSON (docs/API.md)
                         ├─ /*         appli web (web/), PWA sans étape de build
                         ├─ /audio/*   podcasts audio (futur : Voice Studio)
                         └─ SQLite     /var/lib/mon-matin/mon-matin.db (NVMe)
                                       archives, audio, sauvegardes → HDD 4 To (lien)
   Google Agenda ──(iCal secret, toutes les 15 min)──► événements
   Agents (routine Claude aujourd'hui, Claude Code dans le conteneur demain)
        └─ POST /api/bilans (jeton) ; GET /api/agents/etat (réponses, tâches, projets)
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
- **Google Agenda en lecture par iCal secret** : aucune autorisation OAuth à gérer. L'écriture directe viendra avec les agents.
- **Mémoire** : toute l'histoire dans SQLite + fichiers JSON sur le HDD. Recommandation : les agents reçoivent un résumé des 14 derniers jours et cherchent dans l'archive quand un sujet revient. Notion reste la mémoire de la routine actuelle tant qu'elle tourne.

## Étapes suivantes

1. V1 avec données fictives (ce dépôt) → tests sur l'iPhone.
2. Brancher la routine actuelle : elle dépose son bilan sur `POST /api/bilans` (il faut que la routine puisse joindre le conteneur : soit Claude Code installé **dans** le conteneur et lancé par un minuteur systemd, soit un nœud Tailscale éphémère pour la routine cloud).
3. Scrapers (Outlook, emploi du temps de cours, planning de travail) → alimentent `PUT /api/planning/travail` et les agents.
4. Podcast audio (Voice Studio) → fichier dans `audio/AAAA-MM-JJ.mp3`, lu par l'appli.
5. Widgets iPhone avec l'appli Scriptable sur `GET /api/widget` ; statistiques du homelab dans un conteneur séparé.
