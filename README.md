# Mon matin

Appli web personnelle à ouvrir sur ton téléphone. Chaque matin, un assistant (agents Claude Code) te prépare un bilan, en texte ou en podcast : météo, actualités, ta journée, tes objectifs, un mot du jour. Elle gère aussi tes tâches, synchronisées avec Notion, tes projets et ton agenda.

## Démarrer (PC Windows, Mac ou Linux)

Il faut Node.js 22.13 ou plus et [Claude Code](https://code.claude.com) (`npm install -g @anthropic-ai/claude-code`).

```bash
git clone https://github.com/CamDass/mon-matin.git
cd mon-matin
npm start
```

Ouvre ensuite http://127.0.0.1:3080. L'écran d'arrivée te guide en trois étapes :

1. **Notion** (facultatif) : colle le jeton d'une intégration Notion. L'appli crée les pages Objectifs, Emploi du temps et Mémoire si tu ne les as pas.
2. **Claude** : l'appli repère la session de Claude Code de ta machine. Si besoin, lance `claude auth login` dans un terminal (abonnement Pro ou Max, aucune clé d'API), puis clique sur « Revérifier ». Sur un serveur sans navigateur, colle le jeton donné par `claude setup-token` lancé sur ton ordinateur.
3. **À propos de toi** (facultatif) : ce que l'assistant doit savoir pour personnaliser ton bilan.

La personnalité de l'assistant, son nom, l'heure du bilan et la ville de la météo se changent ensuite dans **Réglages**. Tout reste sur ta machine, dans `data/`.

Tu peux aussi ouvrir le dossier avec Claude Code et lui demander « installe l'appli » : `CLAUDE.md` lui explique quoi faire.

## Sur un serveur (Proxmox, LXC, Tailscale, iPhone)

Voir `docs/DEPLOIEMENT.md`.

## Développement

```bash
npm run seed   # données fictives
npm run dev
npm test
```

- Architecture : `docs/ARCHITECTURE.md`
- API : `docs/API.md`
- Agents du bilan : `agents/` ; préparation, dépôt et voix : `matin/`

## Polices

Figtree et Instrument Sans, hébergées dans `web/fonts/` (SIL Open Font License 1.1, textes dans `web/fonts/OFL-*.txt`).
