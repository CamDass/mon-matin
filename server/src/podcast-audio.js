// Audio du podcast fabriqué par Azure AI Speech : data/audio/<date>.mp3 + marqueur <date>.json.
//   - une seule génération à la fois, en arrière-plan, seulement si SPEECH_KEY est défini
//   - empreinte (sha1) du texte lu mémorisée : aucun appel Azure en double quand le bilan est relu
//   - 2 échecs pour la même empreinte : plus d'essai ce jour-là (le bouton « Régénérer » remet à zéro)
//   - dates concernées : aujourd'hui et hier (Paris) seulement
//   - journal des caractères envoyés : data/audio/usage.json
//   - avec ffmpeg : pauses exactes entre les sujets et voix remontée ; sans lui, la voix d'Azure telle quelle
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ecrireParametre, lireParametre } from './db.js';
import { ajouterJours, iso } from './dates.js';
import { lireBilan, texteLu, fichierAudio } from './bilans.js';
import { partiesParis } from './bilan-quotidien.js';
import { ErreurHttp } from './router.js';
import { decouperSujets, ErreurAzure, genererAudio, PAUSE_SUJETS_MS } from './azure-tts.js';
import { assemblerVoix } from './musique-ffmpeg.js';

export const ESSAIS_MAX = 2;
export const GRATUITS_MENSUELS = 500_000;
const CLE_ETAT = 'audio_azure';

const sha1 = (t) => crypto.createHash('sha1').update(t).digest('hex');

export function creerAudioPodcast({ db, config, apresGeneration = null }) {
  const dossier = path.join(config.dossierDonnees, 'audio');
  let courant = null; // promesse de la génération en cours
  let repasser = null; // instant d'un nouveau passage demandé pendant une génération
  let dateEnCours = null;
  let arrete = false;

  const azure = () => config.azure ?? {};
  const configure = () => !!azure().cle;
  const journal = (m) => { if (config.journal) console.log(`voix : ${m}`); };
  const chemin = (date, ext) => path.join(dossier, `${date}.${ext}`);

  const lireEtat = () => {
    const e = lireParametre(db, CLE_ETAT, {}) ?? {};
    return { echecs: e.echecs ?? {}, derniere_erreur: e.derniere_erreur ?? null, dernier: e.dernier ?? null };
  };
  const ecrireEtat = (e) => { try { ecrireParametre(db, CLE_ETAT, e); } catch { /* base fermée (arrêt) */ } };

  function lireJson(fichier, defaut) {
    try { return JSON.parse(fs.readFileSync(fichier, 'utf8')); } catch { return defaut; }
  }
  function ecrireJson(fichier, valeur) {
    const tmp = path.join(path.dirname(fichier), `.${path.basename(fichier)}.part`);
    fs.writeFileSync(tmp, `${JSON.stringify(valeur, null, 2)}\n`);
    fs.renameSync(tmp, fichier);
  }
  const retirer = (fichier) => { try { fs.rmSync(fichier, { force: true }); } catch { /* absent */ } };

  // ---------------------------------------------------------------- journal des caractères
  function compter(caracteres, maintenant) {
    if (!(caracteres > 0)) return;
    try {
      fs.mkdirSync(dossier, { recursive: true });
      const fichier = path.join(dossier, 'usage.json');
      const usage = lireJson(fichier, {});
      const jour = partiesParis(maintenant).date;
      const mois = jour.slice(0, 7);
      const m = usage[mois] ?? { caracteres: 0, par_jour: {} };
      m.caracteres = (m.caracteres ?? 0) + caracteres;
      m.par_jour = { ...(m.par_jour ?? {}), [jour]: (m.par_jour?.[jour] ?? 0) + caracteres };
      usage[mois] = m;
      ecrireJson(fichier, usage);
    } catch (e) {
      journal(`journal des caractères impossible : ${e.message}`);
    }
  }

  // ---------------------------------------------------------------- texte d'une date
  /** { sujets, empreinte } du podcast d'une date (un texte par sujet, nettoyé pour la voix), ou null. */
  function texteDe(date) {
    const ligne = lireBilan(db, date);
    if (!ligne) return null;
    let bilan;
    try { bilan = JSON.parse(ligne.contenu); } catch { return null; }
    const sujets = texteLu(bilan) ? decouperSujets(bilan.podcast.texte) : []; // texte brut : les balises séparent les sujets
    return sujets.length ? { sujets, empreinte: sha1(sujets.join('\n§\n')) } : null;
  }

  const datesConcernees = (maintenant) => {
    const aujourdhui = partiesParis(maintenant).date;
    return [aujourdhui, ajouterJours(aujourdhui, -1)];
  };

  // ---------------------------------------------------------------- génération d'une date
  async function ecrireVoix(date, r, fichier) {
    const temporaires = r.sujets.map((_, i) => path.join(dossier, `.${date}.sujet${i}.part.mp3`));
    const brut = path.join(dossier, `.${date}.brut.part.mp3`);
    try {
      r.sujets.forEach((s, i) => fs.writeFileSync(temporaires[i], s));
      fs.writeFileSync(brut, r.mp3);
      await assemblerVoix(config.ffmpeg, { sujets: temporaires, brut, sortie: fichier, pause: PAUSE_SUJETS_MS / 1000 });
    } catch (e) {
      journal(`${date} : ${e.message} La voix est gardée telle quelle.`);
      fs.writeFileSync(fichier, r.mp3);
    } finally {
      for (const f of [...temporaires, brut]) retirer(f);
    }
  }

  async function genererDate(date, { sujets, empreinte }, maintenant) {
    fs.mkdirSync(dossier, { recursive: true });
    const marqueur = lireJson(chemin(date, 'json'), null);
    if (marqueur && marqueur.empreinte !== empreinte) {
      // Texte changé (bilan relancé) : l'ancien audio ne correspond plus, on l'écarte avant de refaire.
      retirer(chemin(date, 'mp3'));
      retirer(chemin(date, 'json'));
    }
    const a = azure();
    dateEnCours = date;
    try {
      const r = await genererAudio(sujets, {
        cle: a.cle, region: a.region, voix: a.voix, voixRepli: a.voixRepli, maxCaracteres: a.maxCaracteres,
        fetch: config.fetch, attendre: config.attenteAzure, journal: (m) => journal(`${date} : ${m}`),
      });
      const tmp = path.join(dossier, `.${date}.mp3.part`);
      await ecrireVoix(date, r, tmp);
      if (arrete) return false;
      fs.renameSync(tmp, chemin(date, 'mp3'));
      const genereLe = iso(maintenant);
      ecrireJson(chemin(date, 'json'), { empreinte, voix: r.voix, caracteres: r.caracteres, genere_le: genereLe });
      compter(r.factures, maintenant);
      const e = lireEtat();
      delete e.echecs[date];
      ecrireEtat({ ...e, dernier: { date, voix: r.voix, caracteres: r.caracteres, genere_le: genereLe } });
      journal(`${date} : audio prêt (${r.voix}, ${r.caracteres} caractères, ${r.morceaux} morceau${r.morceaux > 1 ? 'x' : ''}).`);
      apresGeneration?.(date);
      return true;
    } catch (err) {
      compter(err?.caracteres, maintenant);
      const e = lireEtat();
      const avant = e.echecs[date];
      const n = avant?.empreinte === empreinte ? avant.n + 1 : 1;
      e.echecs[date] = { empreinte, n };
      const message = err instanceof ErreurAzure ? err.message : `Erreur inattendue : ${String(err?.message ?? err)}`;
      e.derniere_erreur = { le: iso(maintenant), date, message };
      ecrireEtat(e);
      journal(`${date} : échec ${n}/${ESSAIS_MAX} : ${message}${n >= ESSAIS_MAX ? ' (plus d\'essai pour ce texte)' : ''}`);
      return false;
    } finally {
      dateEnCours = null;
    }
  }

  async function traiter(maintenant) {
    for (const date of datesConcernees(maintenant)) {
      if (arrete) return;
      const t = texteDe(date);
      if (!t) continue;
      const marqueur = lireJson(chemin(date, 'json'), null);
      if (marqueur?.empreinte === t.empreinte && fs.existsSync(chemin(date, 'mp3'))) continue; // déjà fait : aucun appel
      const echec = lireEtat().echecs[date];
      if (echec?.empreinte === t.empreinte && echec.n >= ESSAIS_MAX) continue;
      await genererDate(date, t, maintenant);
    }
  }

  /**
   * Génère ce qui manque (aujourd'hui et hier), une génération à la fois. Ne rejette jamais.
   * Un passage demandé pendant une génération est rejoué à sa fin.
   */
  function passer(maintenant = new Date()) {
    if (!configure() || arrete) return Promise.resolve();
    if (courant) {
      repasser = maintenant;
      return courant;
    }
    courant = (async () => {
      let m = maintenant;
      do {
        repasser = null;
        await traiter(m);
        if (repasser) m = repasser;
      } while (repasser && !arrete);
    })()
      .catch((e) => journal(`erreur : ${e.message}`))
      .finally(() => { courant = null; });
    return courant;
  }

  /** « Régénérer l'audio du jour » : repart de zéro pour la date (Paris) du jour. */
  async function regenerer(maintenant = new Date()) {
    if (!configure()) throw new ErreurHttp(503, "La voix Azure n'est pas configurée : SPEECH_KEY manque dans l'environnement du serveur.");
    const date = partiesParis(maintenant).date;
    if (!texteDe(date)) throw new ErreurHttp(409, "Il n'y a pas de texte de podcast pour aujourd'hui.");
    if (courant && dateEnCours === date) return passer(maintenant); // déjà en cours pour ce jour
    retirer(chemin(date, 'json'));
    retirer(chemin(date, 'mp3'));
    const e = lireEtat();
    delete e.echecs[date];
    ecrireEtat(e);
    await passer(maintenant);
    const apres = lireEtat();
    if (apres.derniere_erreur?.date === date && !fichierAudio(config.dossierDonnees, date)) return false;
    return true;
  }

  /** État de l'audio d'un bilan sans fichier : 'en_preparation' | 'echec' | null (rien d'attendu). */
  function etatAudio(bilan, date, maintenant = new Date()) {
    if (!configure() || !datesConcernees(maintenant).includes(date)) return null;
    const t = texteDe(date);
    if (!t) return null;
    const echec = lireEtat().echecs[date];
    return echec?.empreinte === t.empreinte && echec.n >= ESSAIS_MAX ? 'echec' : 'en_preparation';
  }

  /** État public pour les Réglages : jamais la clé. */
  function etatPublic(maintenant = new Date()) {
    const e = lireEtat();
    const mois = partiesParis(maintenant).date.slice(0, 7);
    const usage = lireJson(path.join(dossier, 'usage.json'), {});
    const a = azure();
    return {
      configuree: configure(),
      region: a.region ?? null,
      voix_configuree: a.voix ?? null,
      voix_repli: a.voixRepli ?? null,
      plafond_caracteres: a.maxCaracteres ?? null,
      en_cours: !!courant,
      derniere: e.dernier,
      mois: { mois, caracteres: usage[mois]?.caracteres ?? 0, gratuits: GRATUITS_MENSUELS },
      derniere_erreur: e.derniere_erreur,
    };
  }

  /** À appeler quand un bilan vient d'arriver (import Notion, dépôt des agents) : n'attend pas. */
  const demander = (maintenant = new Date()) => passer(maintenant);

  function arreter() { arrete = true; }

  return { passer, demander, regenerer, etatAudio, etatPublic, configure, arreter, enCours: () => courant };
}
