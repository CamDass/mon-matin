# Déploiement sur le homelab (Proxmox + Tailscale)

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

## Réglages (`/etc/mon-matin/env`)

| Variable | Rôle |
|---|---|
| `MONMATIN_LOGINS` | logins Tailscale autorisés (ton adresse de compte). Vide = tout appareil du tailnet |
| `MONMATIN_ICS_URLS` | adresses iCal secrètes de Google Agenda (Paramètres de l'agenda → « Adresse secrète au format iCal ») |
| `MONMATIN_JETON_AGENTS` | jeton des agents pour déposer le bilan |

Après modification : `systemctl restart mon-matin`.

## Diagnostic

```bash
journalctl -u mon-matin -n 100 --no-pager
```

```bash
curl -s http://127.0.0.1:3080/api/sante
```
