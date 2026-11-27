# Mon matin

Appli personnelle du homelab : bilan du matin, projets / tâches / idées, agenda (cours, travail, Google Agenda), validations des agents. Accès par Tailscale, installable sur l'écran d'accueil de l'iPhone.

- Architecture : `docs/ARCHITECTURE.md`
- API : `docs/API.md`
- Déploiement Proxmox / LXC / Tailscale / iPhone : `docs/DEPLOIEMENT.md`
- Agents du bilan (prompts et formats) : `agents/`

## Développement (Windows ou Linux, Node ≥ 22.13)

```bash
npm run seed
```

```bash
npm run dev
```

Puis http://127.0.0.1:3080. Données fictives.

```bash
npm test
```

## Production

Sur le conteneur, en root : `bash /opt/mon-matin/deploy/install.sh --demo`, puis `bash /opt/mon-matin/deploy/update.sh` à chaque mise à jour.

## Polices

Figtree et Instrument Sans, hébergées dans `web/fonts/` (SIL Open Font License 1.1, textes dans `web/fonts/OFL-*.txt`). Aucun appel à Google Fonts.
