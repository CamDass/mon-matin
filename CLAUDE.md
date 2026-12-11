# Mon matin : consignes pour Claude Code

Appli web personnelle (PWA) : bilan du matin rédigé par des agents Claude Code, tâches et projets synchronisés avec Notion, agenda. Node ≥ 22.13, aucune dépendance npm.

## Quand quelqu'un ouvre ce dossier et demande de l'installer

1. Vérifier Node (`node --version` ≥ 22.13) et Claude Code (`claude --version` ; sinon `npm install -g @anthropic-ai/claude-code`).
2. Lancer `npm start` (en arrière-plan) puis faire ouvrir http://127.0.0.1:3080.
3. L'appli guide la suite dans son écran d'arrivée : jeton Notion (facultatif), connexion à Claude (l'appli détecte la session de Claude Code ; si besoin, l'utilisateur lance `claude auth login` lui-même dans un terminal, puis « Revérifier » ; abonnement Pro/Max, aucune clé d'API obligatoire), « À propos de toi ». Ne pas demander ces secrets dans la conversation : ils se saisissent dans l'appli et restent dans `data/` sur la machine.
4. Serveur Linux (Proxmox, LXC, Tailscale) : `docs/DEPLOIEMENT.md`.

## Règles du dépôt

- Aucune donnée personnelle ni secret dans le dépôt : `data/`, `*.prive.*`, `agents/*.local.md` sont ignorés.
- Tests : `npm test` (node:test). Données fictives : `npm run seed`.
- Le bilan du matin est lancé par le serveur à l'heure réglée (Réglages) ; à la main : `node matin/lancer.mjs`.
- Docs : `docs/ARCHITECTURE.md`, `docs/API.md`, `docs/A-CONNECTER.md`.
