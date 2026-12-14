# Déploiement sur le homelab (Proxmox + Tailscale)

## En bref

Sur ton PC, prépare un fichier privé (jamais dans Git) : `deploy/config.prive.env` (modèle `deploy/env.example`). Tout y est facultatif : Notion, Claude et « À propos de toi » se règlent aussi dans l'appli. Puis, sur un LXC Debian vierge (section 1) :

```bash
apt-get update && apt-get install -y git
```

```bash
git clone https://github.com/<toi>/mon-matin.git /opt/mon-matin
```

Copie le fichier privé dans `/root/` du conteneur (par `scp` ou `pct push` depuis l'hôte), puis :

```bash
bash /opt/mon-matin/deploy/install.sh --config /root/config.prive.env
```

Installe : Node 24, ffmpeg, l'appli (service `mon-matin`), Claude Code, le bilan du matin (minuteur 4 h 30), la sauvegarde (3 h 30), Tailscale. Il reste à coller les secrets (Notion, Claude, Voice Studio) dans `/etc/mon-matin/env` : voir `docs/A-CONNECTER.md`. Notion se branche ensuite avec `deploy/notion-init.mjs`, qui crée les pages si tu n'en as pas (section 8). Voice Studio s'installe sur une autre machine (section 7).

Matériel : i5 6e gen, 32 Go de RAM, SSD SATA 250 Go, NVMe 500 Go, HDD externe 4 To.

## 1. Créer le conteneur (interface Proxmox)

| Réglage | Valeur |
|---|---|
| Modèle | Debian 12 (ou 13) standard |
| Non privilégié | oui |
| Options | `nesting=1` |
| Cœurs | 2 |
| RAM | 2 Go (l'appli seule prend ~80 Mo ; la marge sert aux futurs agents Claude dans le conteneur) |
| Disque racine | 8 Go sur le **NVMe** (la base SQLite y vit : rapide et fiable) |
| Réseau | DHCP sur `vmbr0` |

## 2. Tailscale dans le conteneur

Ton compte Tailscale est déjà connecté au homelab : le conteneur sera **un appareil de plus** sur le même compte, avec son propre nom (`mon-matin`) et son certificat HTTPS. C'est plus propre que de passer par le Tailscale de l'hôte Proxmox (une adresse par service, et l'interface Proxmox reste à part).

Sur l'**hôte** Proxmox, conteneur arrêté, ajoute à `/etc/pve/lxc/<ID>.conf` :

```
lxc.cgroup2.devices.allow: c 10:200 rwm
lxc.mount.entry: /dev/net/tun dev/net/tun none bind,create=file
```

Dans la console Tailscale (une fois pour tout le tailnet) : **DNS → MagicDNS activé** et **HTTPS Certificates activé**.

## 3. HDD pour l'archive (facultatif mais prévu)

Base SQLite sur le NVMe ; archive des bilans, audio des podcasts et sauvegardes sur le HDD.

Sur l'hôte (HDD monté par exemple en `/mnt/hdd`) :

```bash
mkdir -p /mnt/hdd/mon-matin
pct set <ID> -mp0 /mnt/hdd/mon-matin,mp=/mnt/archives
```

Conteneur non privilégié : un utilisateur `uid N` du conteneur correspond à `100000 + N` sur l'hôte. Après l'installation (qui crée l'utilisateur `monmatin`), regarde son uid dans le conteneur avec `id -u monmatin`, puis sur l'hôte :

```bash
chown -R 100<uid>:100<uid> /mnt/hdd/mon-matin
```

(ex. uid 999 → `chown -R 100999:100999 /mnt/hdd/mon-matin`). Puis relance l'installation avec `--archives /mnt/archives`.

## 4. Installer

Dans le conteneur, en root :

```bash
apt-get update && apt-get install -y git
```

```bash
git clone <url-de-ton-depot> /opt/mon-matin
```

```bash
bash /opt/mon-matin/deploy/install.sh --demo --archives /mnt/archives
```

Le script installe Node 24, crée l'utilisateur `monmatin`, `/etc/mon-matin/env` (avec un jeton des agents aléatoire), le service systemd, la sauvegarde quotidienne (3 h 30, 14 gardées), puis Tailscale. Au premier `tailscale up`, il affiche un lien de connexion : ouvre-le et valide avec ton compte. Pour éviter le lien : `TS_AUTHKEY=tskey-… bash …/install.sh`.

`--demo` remplit la base avec des données fictives pour tester tout de suite. Sans `--archives`, tout reste sur le disque du conteneur.

À la fin : `tailscale serve status` affiche l'adresse, du type `https://mon-matin.<ton-tailnet>.ts.net`.

## 5. Sur l'iPhone (sans App Store)

1. Appli Tailscale installée et connectée (même compte).
2. Safari → `https://mon-matin.<ton-tailnet>.ts.net`.
3. Bouton Partager → **Sur l'écran d'accueil** → Ajouter.

L'icône « Mon matin » s'ouvre en plein écran, comme une appli. Il faut que Tailscale soit actif sur le téléphone (option « VPN à la demande » de Tailscale pour qu'il se connecte tout seul).

## 6. Mettre à jour

```bash
bash /opt/mon-matin/deploy/update.sh
```

`git pull`, tests, sauvegarde de la base, redémarrage ; retour automatique à la version précédente si les tests échouent.

Ou, depuis l'appli : Réglages → bouton « Mise à jour » (tout en bas). L'unité `mon-matin-maj.path` (installée par `services.sh`) surveille `maj.demande` dans le dossier des données et lance `deploy/maj-depuis-appli.sh` en root, qui exécute `update.sh` ; état et journal dans `maj.etat` et `maj.log`. Sur un serveur installé avant ce bouton, lance une fois `bash /opt/mon-matin/deploy/update.sh` pour installer l'unité.

## 7. Voice Studio (podcast audio, sur une autre VM ou LXC)

Le homelab n'a pas de carte graphique : la synthèse tourne sur le processeur, lentement (compter 3 à 8 minutes par minute d'audio). Le bilan démarre à 4 h 30 et la voix a jusqu'à 2 h 30 : ça passe. Machine conseillée : Debian, 4 cœurs, 8 Go de RAM, 20 Go de disque ; en LXC, options `nesting` et `keyctl`.

```bash
git clone https://github.com/<toi>/mon-matin.git /opt/mon-matin && bash /opt/mon-matin/deploy/voicestudio.sh
```

Le script installe Docker, lance Voice Studio et affiche `MONMATIN_VOIX_URL` et `MONMATIN_VOIX_CLE` à recopier dans `/etc/mon-matin/env` du conteneur mon-matin. **Licence du modèle** : non commerciale, à lire et accepter toi-même (le script affiche comment). Le réglage de la voix est dans `voix/preset.json` (dépôt) ; sans ce fichier, pas d'audio et l'appli lit le bilan avec la voix du téléphone. Contrôle qualité : chaque morceau est retranscrit et régénéré s'il est mal prononcé.

### Voix Azure (recommandée)

Le serveur fabrique le mp3 du podcast avec Azure AI Speech (ressource « Speech », palier gratuit : 500 000 caractères neuraux par mois ; les voix HD peuvent être facturées). Dans `/etc/mon-matin/env` :

```
SPEECH_KEY=<clé de la ressource Speech>
SPEECH_REGION=westeurope
```

puis `systemctl restart mon-matin`. Facultatif : `MONMATIN_AZURE_VOIX` (défaut `fr-FR-Vivienne:DragonHDLatestNeural`), `MONMATIN_AZURE_VOIX_REPLI` (`fr-FR-DeniseNeural`), `MONMATIN_AZURE_MAX_CARACTERES` (6000). La clé ne se saisit jamais dans l'appli. En local, mets-la dans `.env` à la racine du projet (ignoré par Git, chargé au démarrage sans écraser l'environnement). Essai sans bilan : `npm run essai:voix` (écrit `essai-voix.mp3` dans le dossier des données). Réglages → « Voix du podcast » montre l'état, les caractères du mois, la dernière erreur et le bouton « Régénérer l'audio du jour ». Un mp3 Azure passe avant un ancien fichier Voice Studio de la même date.

## 8. Notion

L'appli lit trois pages : **Objectifs** (cases à cocher = tâches, synchronisées dans les deux sens), **Emploi du temps** (planning de travail, lecture seule) et **Mémoire de l'assistant** (lue seulement avant le premier bilan). Elle les retrouve par leur adresse, pas par leur nom.

1. notion.so/profile/integrations → « Nouvelle intégration » → Interne → copie le « Secret » dans `MONMATIN_NOTION_TOKEN`.
2. Dans Notion, partage avec l'intégration une page qui servira de dossier (par exemple « Mon matin ») : ••• → Connexions → ajouter l'intégration. Si tu as déjà tes pages, partage-les (ou la page qui les contient).
3. Lance :

```bash
node /opt/mon-matin/deploy/notion-init.mjs --env /etc/mon-matin/env
```

Pour chaque page :
- adresse déjà dans `/etc/mon-matin/env` → vérifiée (erreur claire si elle n'est pas partagée, jamais de doublon) ;
- sinon, page partagée du même nom (« Objectif(s) », « Emploi du temps », « Mémoire de l'assistant ») → reprise ;
- sinon → **créée** sous la page parente (`--parent <adresse>`, `MONMATIN_NOTION_PARENT`, ou choisie dans une liste si tu es au terminal), déjà au bon format : sections Critique / Important / S'en rappeler / Philosophie ; semaine en cours à remplir ; section Vacances.

Les adresses sont écrites dans `/etc/mon-matin/env`, puis `systemctl restart mon-matin`. Le script ne modifie ni ne supprime jamais une page existante ; on peut le relancer sans risque. `install.sh` le lance tout seul si le jeton est déjà dans la config (option `--notion-parent <adresse>`). Avec Notion, n'utilise pas `--demo` : les tâches fictives se mêleraient aux tiennes.

### Météo du jour (OpenWeather)

Utile quand le bilan est écrit par une tâche planifiée qui lit Notion : le serveur remplit chaque matin la page « Météo du jour ».

1. Crée un compte gratuit sur openweathermap.org et copie la clé (« API keys » ; une clé neuve peut mettre quelques heures à marcher). L'offre gratuite suffit, sans « One Call ».
2. Ajoute `OPENWEATHER_API_KEY=<clé>` dans `/etc/mon-matin/env`, puis `systemctl restart mon-matin`. La clé ne se saisit jamais dans l'appli.
3. Réglages → « Météo » : ville, pays, heure (06:00, Paris), case « Relever la météo chaque matin », Enregistrer puis « Actualiser maintenant ».
4. La page « Météo du jour » est reprise si elle existe (titre exact), sinon créée à côté de la page des bilans. Si la création est impossible, crée-la toi-même et connecte l'intégration (••• → Connexions). Ne la range pas sous la page des bilans.
5. Dans la consigne de la tâche planifiée, demande de lire « Météo du jour » et de ne l'utiliser que si la date de sa 1re ligne est celle du jour.

## 9. Le bilan du matin

Chaque jour à 4 h 30 (`mon-matin-bilan.timer`) : `matin/lancer.sh` prépare les entrées (appli, Notion, météo, notes), lance les agents Claude Code (l'assistant) dans `/var/lib/mon-matin/matin/<date>/`, dépose le bilan dans l'appli, puis fabrique l'audio. Journal : `/var/lib/mon-matin/matin/<date>/journal.txt`.

Lancer à la main (test) :

```bash
systemctl start mon-matin-bilan
```

```bash
journalctl -u mon-matin-bilan -f
```

Sans la voix : `sudo -u monmatin env $(sudo cat /etc/mon-matin/env | xargs) bash /opt/mon-matin/matin/lancer.sh --sans-voix`.

## 10. Notifications

Rien à installer ni à configurer sur le serveur : après la mise à jour, tout se passe dans l'appli. Le conteneur doit seulement pouvoir sortir en HTTPS vers Internet.

1. Sur l'iPhone (iOS 16.4 ou plus), ouvre Mon matin **depuis l'icône de l'écran d'accueil** (section 5), Tailscale actif.
2. Réglages → Notifications → « Activer sur cet appareil » → autoriser.
3. « Envoyer un essai ».

Même chose sur le PC (Chrome, Edge ou Firefox ; le navigateur doit tourner pour recevoir). Les choix (lesquelles, combien, à quelles heures, même pendant un cours ou le travail) sont communs à tous les appareils ; toutes les heures sont permises, la journée allant de 6 h à 6 h. Les notifications arrivent même sans Tailscale : elles passent par les serveurs d'Apple, Google, etc., chiffrées ; leur texte s'affiche sur l'écran verrouillé. Il n'en faut Tailscale que pour ouvrir l'appli.

Essai sans réponse : Réglages → Notifications affiche l'erreur à côté de l'appareil ; `journalctl -u mon-matin | grep notifications`. Sur l'iPhone, vérifie aussi Réglages → Notifications → Mon matin, et les modes Concentration.

## Réglages (`/etc/mon-matin/env`)

Toutes les variables sont décrites dans `deploy/env.example`. Les principales :

| Variable | Rôle |
|---|---|
| `MONMATIN_LOGINS` | logins Tailscale autorisés (ton adresse de compte). Vide = tout appareil du tailnet |
| `MONMATIN_ICS_URLS` | adresses iCal secrètes de Google Agenda |
| `MONMATIN_JETON_AGENTS` | jeton des agents (généré à l'installation) |
| `MONMATIN_NOTION_*` | jeton d'intégration et pages Objectifs, Emploi du temps, Mémoire |
| `CLAUDE_CODE_OAUTH_TOKEN` | jeton de ton abonnement Claude (`claude setup-token` sur ton PC) |
| `MONMATIN_VILLE`, `MONMATIN_METEO_LAT/LON` | météo du bilan |
| `OPENWEATHER_API_KEY` | météo du jour écrite dans Notion |
| `MONMATIN_VOIX_URL`, `MONMATIN_VOIX_CLE` | Voice Studio (ancienne voix) |
| `SPEECH_KEY`, `SPEECH_REGION` | voix Azure AI Speech du podcast (région par défaut `westeurope`) |

Après modification : `systemctl restart mon-matin` (le bilan relit le fichier à chaque lancement). Ce que l'assistant sait de toi : Réglages → « À propos de toi ». Un modèle de personnalité personnel : `agents/personnalites/<id>.local.md` dans `/opt/mon-matin` (voir `agents/personnalites/LISEZMOI.md`).

## Diagnostic

```bash
journalctl -u mon-matin -n 100 --no-pager
```

```bash
curl -s http://127.0.0.1:3080/api/sante
```
