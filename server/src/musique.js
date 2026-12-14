// Musique de fond du podcast : data/musique/fond.flac (morceau importé) et data/audio/<date>.musique.mp3 (voix + musique).
//   - deux fichiers par bilan : la voix seule, inchangée, et la version avec musique ; l'appli passe de l'un à l'autre
//   - <date>.musique.json retient avec quelle voix, quel morceau et quel volume la version a été faite
//   - un seul traitement ffmpeg à la fois
import fs from 'node:fs';
import path from 'node:path';
import { ecrireParametre, lireParametre } from './db.js';
import { ajouterJours } from './dates.js';
import { fichierAudio } from './bilans.js';
import { partiesParis } from './bilan-quotidien.js';
import { ErreurHttp } from './router.js';
import { melanger, preparerMorceau, VERSION_MELANGE } from './musique-ffmpeg.js';

export const VOLUME_DEFAUT = 2; // % (1 à 3 conseillé sous la voix)
export const VOLUME_MIN = 0.5;
export const VOLUME_MAX = 10;
export const TAILLE_MAX_MORCEAU = 30 * 1024 * 1024;

/** En-tête d'un MP3 : étiquette ID3 ou début de trame MPEG. */
const estMp3 = (b) => b.length > 1024 && (b.subarray(0, 3).toString('latin1') === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0));

export function creerMusique({ db, config }) {
  const dossier = path.join(config.dossierDonnees, 'musique');
  const dossierAudio = path.join(config.dossierDonnees, 'audio');
  const morceau = path.join(dossier, 'fond.flac');
  const marqueur = (date) => path.join(dossierAudio, `${date}.musique.json`);
  const sortie = (date) => path.join(dossierAudio, `${date}.musique.mp3`);

  let file = Promise.resolve();
  let travaux = 0;
  const enAttente = new Set(); // dates déjà dans la file
  const rates = new Map(); // date → signature en échec : pas de nouvel essai tant que rien ne change
  let erreur = null;
  let arrete = false;

  const journal = (m) => { if (config.journal) console.log(`musique : ${m}`); };
  const retirerFichier = (f) => { try { fs.rmSync(f, { force: true }); } catch { /* absent */ } };
  const lire = () => ({ volume: VOLUME_DEFAUT, ...(lireParametre(db, 'musique', {}) ?? {}) });
  const present = () => !!lire().nom && fs.existsSync(morceau);

  function enFile(travail) {
    travaux++;
    const p = file.then(travail);
    file = p.catch(() => {}).finally(() => { travaux--; });
    return p;
  }

  /** Change dès que la voix, le morceau, le volume ou la façon de mélanger changent. */
  function signature(voix) {
    const st = fs.statSync(path.join(dossierAudio, voix));
    const m = lire();
    return `${voix}:${st.size}:${Math.round(st.mtimeMs)}:${m.version}:${m.volume}:${VERSION_MELANGE}`;
  }
  function aJour(date, sig) {
    try {
      return JSON.parse(fs.readFileSync(marqueur(date), 'utf8')).signature === sig && fs.existsSync(sortie(date));
    } catch {
      return false;
    }
  }

  /** Fabrique la version avec musique d'une date si elle manque. Ne rejette jamais. */
  function preparer(date) {
    if (arrete || enAttente.has(date) || !present()) return file;
    enAttente.add(date);
    return enFile(async () => {
      enAttente.delete(date);
      const voix = fichierAudio(config.dossierDonnees, date);
      if (arrete || !voix || !present()) return;
      const sig = signature(voix);
      if (aJour(date, sig)) return;
      const tmp = path.join(dossierAudio, `.${date}.musique.part`);
      try {
        const m = lire();
        await melanger(config.ffmpeg, { voix: path.join(dossierAudio, voix), morceau, sortie: tmp, volume: m.volume, lufsMorceau: m.lufs });
        fs.renameSync(tmp, sortie(date));
        fs.writeFileSync(marqueur(date), `${JSON.stringify({ signature: sig })}\n`);
        rates.delete(date);
        erreur = null;
        journal(`${date} : version avec musique prête.`);
      } catch (e) {
        retirerFichier(tmp);
        rates.set(date, sig);
        erreur = e.message;
        journal(`${date} : ${e.message}`);
      }
    });
  }

  /** Version avec musique d'une date : { url }, { etat: 'en_preparation' | 'echec' } ou null. La lance si elle manque. */
  function version(date) {
    if (!present()) return null;
    const voix = fichierAudio(config.dossierDonnees, date);
    if (!voix) return null;
    const sig = signature(voix);
    // « ?v= » : un nouveau volume garde le nom du fichier, le lecteur doit pourtant le recharger.
    if (aJour(date, sig)) return { url: `/audio/${date}.musique.mp3?v=${Math.round(fs.statSync(sortie(date)).mtimeMs)}` };
    if (rates.get(date) === sig) return { etat: 'echec' };
    preparer(date);
    return { etat: 'en_preparation' };
  }

  /** Après un changement : refait tout de suite aujourd'hui et hier, les autres dates à leur prochaine lecture. */
  function refaire(maintenant) {
    rates.clear();
    erreur = null;
    const aujourdhui = partiesParis(maintenant).date;
    for (const date of [aujourdhui, ajouterJours(aujourdhui, -1)]) preparer(date);
  }

  async function importer(contenu, nom, maintenant = new Date()) {
    if (!estMp3(contenu)) throw new ErreurHttp(400, 'Choisis un fichier MP3.');
    await enFile(async () => {
      fs.mkdirSync(dossier, { recursive: true });
      const source = path.join(dossier, '.import.mp3');
      const tmp = path.join(dossier, '.fond.part');
      try {
        fs.writeFileSync(source, contenu);
        const { lufs } = await preparerMorceau(config.ffmpeg, source, tmp);
        fs.renameSync(tmp, morceau);
        ecrireParametre(db, 'musique', { ...lire(), nom: nom.slice(0, 120) || 'musique.mp3', lufs, version: Date.now() });
      } catch (e) {
        throw new ErreurHttp(/installé/.test(e.message) ? 503 : 400, `Ce morceau n'a pas pu être préparé : ${e.message}`);
      } finally {
        retirerFichier(source);
        retirerFichier(tmp);
      }
    });
    refaire(maintenant);
  }

  function reglerVolume(volume, maintenant = new Date()) {
    if (!Number.isFinite(volume) || volume < VOLUME_MIN || volume > VOLUME_MAX) {
      throw new ErreurHttp(400, `« volume » doit être un nombre entre ${VOLUME_MIN} et ${VOLUME_MAX}`);
    }
    ecrireParametre(db, 'musique', { ...lire(), volume });
    refaire(maintenant);
  }

  async function retirer() {
    await enFile(() => {
      ecrireParametre(db, 'musique', { volume: lire().volume });
      retirerFichier(morceau);
      for (const f of fs.existsSync(dossierAudio) ? fs.readdirSync(dossierAudio) : []) {
        if (/\.musique\.(mp3|json)$/.test(f)) retirerFichier(path.join(dossierAudio, f));
      }
      rates.clear();
      erreur = null;
    });
  }

  function etatPublic() {
    const m = lire();
    return {
      nom: present() ? m.nom : null,
      volume: m.volume,
      volume_min: VOLUME_MIN,
      volume_max: VOLUME_MAX,
      en_cours: travaux > 0,
      erreur,
    };
  }

  return { preparer, version, importer, reglerVolume, retirer, etatPublic, arreter: () => { arrete = true; }, fini: () => file };
}
