# Modèles de personnalité locaux

Le dépôt ne fournit que « Aube » (`agents/personnalite.md`). Ici, chacun peut déposer ses propres
modèles : ils restent sur la machine (ignorés par git) et apparaissent dans Réglages → Assistant,
dans la liste « Modèle », avec la mention « (sur cette machine) ».

## Format

- Un modèle = un fichier `<id>.local.md` (par exemple `zed.local.md`). L'identifiant est le nom du fichier sans `.local.md`.
- Le fichier commence par un titre `# Nom, la voix du bilan du matin` : le nom de l'assistant est le texte du titre avant la première virgule (ou le titre entier s'il n'y en a pas).
- Le reste du fichier est le prompt de personnalité.
- Facultatif : `<id>-contexte.local.md` contient ce que l'assistant sait de l'utilisateur. Il est ajouté au prompt envoyé aux agents sous le titre « Ce que <Nom> sait de l'utilisateur », mais n'est jamais renvoyé par `GET /api/reglages`.

Les fichiers sont relus à chaque appel : une modification s'applique sans redémarrer le serveur.
