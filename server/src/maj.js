// Mise à jour de l'appli depuis l'interface (Réglages).
// Mode « serveur » : l'appli ne peut rien écrire dans /opt/mon-matin ; elle dépose un fichier
// maj.demande dans le dossier des données, que l'unité systemd mon-matin-maj.path détecte pour lancer
// deploy/maj-depuis-appli.sh (root) → deploy/update.sh. Ce script écrit maj.etat et maj.log.
// Mode « local » (PC, npm start) : simple `git pull --ff-only` dans le dossier de l'appli.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ErreurHttp } from './router.js';

const MAX_EN_COURS_MS = 15 * 60 * 1000;
const LIGNES_JOURNAL = 30;
const MSG_NON_GIT = 'Ce dossier n’est pas un clone Git : récupère la nouvelle version à la main.';
const MSG_REDEMARRER = 'Redémarre l’appli (npm start) pour utiliser la nouvelle version.';

/** Exécute une commande sans shell ; ne rejette jamais : { code, sortie }. */
function lancerCommande(cmd, args, cwd) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: 120_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const sortie = `${stdout ?? ''}${stderr ?? ''}`;
      if (!err) return resolve({ code: 0, sortie });
      resolve({ code: typeof err.code === 'number' ? err.code : 1, sortie: sortie || err.message });
    });
  });
}

export function creerMaj({ config }) {
  const dossier = config.dossierDonnees;
  const f = (nom) => path.join(dossier, nom);
  const git = [].concat(config.binGit ?? 'git');
  let localEnCours = false;

  const existe = (p) => { try { return fs.existsSync(p); } catch { return false; } };

  function mode() {
    if (existe(config.uniteMaj)) return 'serveur';
    if (!existe(path.join(config.dossierApp, '.git'))) return 'indisponible';
    return 'local';
  }

  function lireEtat() {
    try {
      const e = JSON.parse(fs.readFileSync(f('maj.etat'), 'utf8'));
      return e && typeof e === 'object' ? e : null;
    } catch {
      return null;
    }
  }

  function ecrireEtat(e) {
    fs.writeFileSync(f('maj.etat'), `${JSON.stringify(e)}\n`, { mode: 0o640 });
  }

  function lireJournal() {
    try {
      return fs.readFileSync(f('maj.log'), 'utf8').replace(/\s+$/, '').split('\n').slice(-LIGNES_JOURNAL).join('\n');
    } catch {
      return '';
    }
  }

  function debutDemande() {
    try { return fs.statSync(f('maj.demande')).mtime; } catch { return null; }
  }

  /** Une mise à jour est-elle en cours (demande déposée ou état « en_cours » récent) ? */
  function enCours(maintenant = Date.now()) {
    const d = debutDemande();
    if (d && maintenant - d.getTime() < MAX_EN_COURS_MS) return true;
    const e = lireEtat();
    if (e?.etat === 'en_cours') {
      const debut = Date.parse(e.debut);
      return !Number.isFinite(debut) || maintenant - debut < MAX_EN_COURS_MS;
    }
    return false;
  }

  function lire() {
    const m = mode();
    const e = lireEtat() ?? {};
    let etat = e.etat ?? 'aucune';
    let message = e.message ?? null;
    let debut = e.debut ?? null;
    if (etat !== 'en_cours' && debutDemande() && m === 'serveur') {
      etat = 'en_cours'; // demande déposée, pas encore prise par systemd
      debut = debutDemande().toISOString();
    } else if (etat === 'en_cours' && !enCours()) {
      etat = 'echec';
      message = 'La mise à jour semble bloquée (plus de 15 minutes).';
    }
    return {
      mode: m,
      etat,
      debut,
      fin: e.fin ?? null,
      version_avant: e.version_avant ?? null,
      version_apres: e.version_apres ?? null,
      message: m === 'indisponible' ? MSG_NON_GIT : message,
      journal: lireJournal(),
    };
  }

  async function version() {
    const r = await lancerCommande(git[0], [...git.slice(1), 'rev-parse', '--short', 'HEAD'], config.dossierApp);
    return r.code === 0 ? r.sortie.trim().split('\n')[0] : null;
  }

  async function pullLocal(debut, versionAvant) {
    const r = await lancerCommande(git[0], [...git.slice(1), 'pull', '--ff-only'], config.dossierApp);
    try { fs.writeFileSync(f('maj.log'), r.sortie, { mode: 0o640 }); } catch { /* journal facultatif */ }
    const apres = await version();
    let etat = 'echec';
    let message = 'La récupération a échoué : voir le journal.';
    if (r.code === 0) {
      if (/already up to date|déjà à jour/i.test(r.sortie)) {
        etat = 'deja_a_jour';
        message = 'Déjà à jour.';
      } else {
        etat = 'ok';
        message = MSG_REDEMARRER;
      }
    }
    ecrireEtat({ etat, debut, fin: new Date().toISOString(), version_avant: versionAvant, version_apres: apres, message });
    localEnCours = false;
  }

  /** Lance la mise à jour (202 côté route). */
  async function lancer() {
    const m = mode();
    if (m === 'indisponible') throw new ErreurHttp(400, MSG_NON_GIT);
    if (localEnCours || enCours()) throw new ErreurHttp(409, 'Une mise à jour est déjà en cours.');
    const debut = new Date().toISOString();
    if (m === 'serveur') {
      try {
        fs.writeFileSync(f('maj.demande'), `${JSON.stringify({ demande: debut })}\n`, { mode: 0o640 });
      } catch (e) {
        throw new ErreurHttp(500, `Impossible de demander la mise à jour : ${e.message}`);
      }
      return { mode: m, etat: 'en_cours', debut };
    }
    localEnCours = true;
    try {
      const avant = await version();
      ecrireEtat({ etat: 'en_cours', debut, version_avant: avant });
      try { fs.writeFileSync(f('maj.log'), '', { mode: 0o640 }); } catch { /* facultatif */ }
      pullLocal(debut, avant).catch(() => { localEnCours = false; });
    } catch (e) {
      localEnCours = false;
      throw new ErreurHttp(500, `Impossible de lancer la mise à jour : ${e.message}`);
    }
    return { mode: m, etat: 'en_cours', debut };
  }

  return { lire, lancer, mode };
}
