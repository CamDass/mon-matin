// Bilan du matin lancé par l'appli : planificateur (heure de Paris, rattrapage au démarrage),
// un seul bilan à la fois, suivi de l'exécution (étape déduite des lignes du journal de matin/lancer.mjs).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { RACINE } from './config.js';
import { ecrireParametre, lireParametre } from './db.js';
import { iso } from './dates.js';
import { lireBilan } from './bilans.js';
import { envClaude, tuer } from './claude.js';
import { ErreurHttp } from './router.js';

const INTERVALLE_MS = 30_000;
const ATTENTE_DETECTION_MS = 60_000;
const LIGNES_MEMOIRE = 200;
const LIGNES_RENDUES = 20;
const RE_ETAPE = /^\[étape\] (preparation|agents|depot|voix)\b/;

/** Date AAAA-MM-JJ et heure HH:MM à Paris, quel que soit le fuseau du processus. */
export function partiesParis(instant) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(instant).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, heure: `${p.hour}:${p.minute}` };
}

/** Instant (Date) correspondant à « date heure » à Paris. */
export function instantParis(date, heure) {
  const [a, m, j] = date.split('-').map(Number);
  const [h, mi] = heure.split(':').map(Number);
  const voulu = Date.UTC(a, m - 1, j, h, mi);
  let t = voulu;
  for (let i = 0; i < 3; i++) {
    const p = partiesParis(new Date(t));
    const [pa, pm, pj] = p.date.split('-').map(Number);
    const [ph, pmi] = p.heure.split(':').map(Number);
    t += voulu - Date.UTC(pa, pm - 1, pj, ph, pmi);
  }
  return new Date(t);
}

function jourSuivant(date) {
  const [a, m, j] = date.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, j + 1)).toISOString().slice(0, 10);
}

/** Étape en cours d'après les lignes du journal (dernière ligne « [étape] … »). */
export function deduireEtape(lignes) {
  for (let i = lignes.length - 1; i >= 0; i--) {
    const m = RE_ETAPE.exec(lignes[i]);
    if (m) return m[1];
  }
  return null;
}

/**
 * `detectionEnCours` (facultatif) : fonction renvoyant la promesse de la détection automatique de la source
 * (voir bilans-notion.js), ou null ; le rattrapage du démarrage l'attend.
 */
export function creerBilan({ db, config, reglages, serveur, detectionEnCours = null }) {
  const etat = {
    enfant: null, enCours: false, debut: null, fin: null, code: null, date: null, lignes: [], reste: '',
    minuterie: null, passage: null, arrete: false, enAttente: false, delaiDetection: null,
  };

  const lanceur = () => config.lanceurBilan
    ?? [process.execPath, '--disable-warning=ExperimentalWarning', path.join(RACINE, 'matin', 'lancer.mjs')];

  function memoriser(cle, valeur) {
    try { ecrireParametre(db, cle, valeur); } catch { /* base déjà fermée (arrêt) */ }
  }

  function ajouterLignes(morceau) {
    const texte = (etat.reste + morceau).replace(/\r/g, '');
    const lignes = texte.split('\n');
    etat.reste = lignes.pop();
    for (const l of lignes) etat.lignes.push(l);
    if (etat.lignes.length > LIGNES_MEMOIRE) etat.lignes.splice(0, etat.lignes.length - LIGNES_MEMOIRE);
  }

  const masquer = (t) => reglages.secrets().reduce((acc, s) => acc.split(s).join('***'), t);

  function envEnfant() {
    const env = envClaude(reglages.claude(), process.env);
    // Notion tel que configuré dans l'appli (jeton, pages) : lu par matin/preparer.mjs, retiré avant de lancer Claude (lancer.mjs).
    const n = reglages.notion();
    const notion = {
      MONMATIN_NOTION_TOKEN: n.jeton,
      MONMATIN_NOTION_OBJECTIFS: n.objectifs,
      MONMATIN_NOTION_EMPLOI_DU_TEMPS: n.emploiDuTemps,
      MONMATIN_NOTION_MEMOIRE: n.memoire,
    };
    for (const [cle, valeur] of Object.entries(notion)) if (valeur) env[cle] = valeur;
    return Object.assign(env, {
      TZ: 'Europe/Paris',
      MONMATIN_PORT: String(serveur.address()?.port ?? config.port),
      MONMATIN_DATA: config.dossierDonnees,
      MONMATIN_JETON_AGENTS: reglages.jetonAgents(),
      MONMATIN_CLAUDE_MODELE: reglages.bilan().modele,
      MONMATIN_CLAUDE_BIN: JSON.stringify(config.claudeBin),
    });
  }

  /** Démarre le bilan maintenant. 409 s'il tourne déjà. */
  function lancer({ maintenant = new Date(), args = [] } = {}) {
    if (etat.enCours) throw new ErreurHttp(409, 'Un bilan est déjà en cours.');
    const { date } = partiesParis(maintenant);
    const [cmd, ...fixes] = lanceur();
    let enfant;
    try {
      enfant = spawn(cmd, [...fixes, ...args], { cwd: RACINE, env: envEnfant(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      throw new ErreurHttp(500, `Impossible de lancer le bilan : ${e.message}`);
    }
    Object.assign(etat, { enfant, enCours: true, debut: iso(maintenant), fin: null, code: null, date, lignes: [], reste: '' });
    memoriser('bilan_execution', { date, debut: etat.debut, fin: null, code: null });
    enfant.stdout.on('data', (d) => ajouterLignes(d.toString('utf8')));
    enfant.stderr.on('data', (d) => ajouterLignes(d.toString('utf8')));
    let termine = false;
    const finir = (code) => {
      if (termine) return;
      termine = true;
      if (etat.reste) ajouterLignes('\n');
      Object.assign(etat, { enfant: null, enCours: false, fin: iso(), code: code ?? 1 });
      memoriser('bilan_execution', { date, debut: etat.debut, fin: etat.fin, code: etat.code });
    };
    enfant.on('error', (e) => { ajouterLignes(`Lancement impossible : ${e.message}\n`); finir(1); });
    enfant.on('close', (code) => finir(code));
    return { en_cours: true, debut: etat.debut };
  }

  /** Date du dernier essai (manuel ou planifié). */
  const dernierEssai = () => lireParametre(db, 'bilan_execution', null);

  /** Prochain lancement prévu (ISO) ou null si le bilan automatique est désactivé. */
  function prochain(maintenant = new Date()) {
    const b = reglages.bilan();
    if (!b.actif || b.source === 'notion') return null; // source Notion : l'appli ne lance rien
    const { date } = partiesParis(maintenant);
    const aujourdhui = instantParis(date, b.heure);
    const essaye = dernierEssai()?.date === date;
    if (aujourdhui > maintenant && !essaye && !lireBilan(db, date)) return iso(aujourdhui);
    return iso(instantParis(jourSuivant(date), b.heure));
  }

  function journalFichier(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) return [];
    try {
      const t = fs.readFileSync(path.join(config.dossierDonnees, 'matin', date, 'journal.txt'), 'utf8');
      return t.replace(/\r/g, '').split('\n').filter((l) => l !== '').slice(-LIGNES_MEMOIRE);
    } catch {
      return [];
    }
  }

  /** Suivi pour GET /api/bilan/execution. */
  function execution(maintenant = new Date()) {
    let { enCours, debut, fin, code, date, lignes } = etat;
    if (!debut) {
      // Après un redémarrage : dernier essai connu et fin de son journal.
      const d = dernierEssai();
      if (d) {
        debut = d.debut ?? null;
        fin = d.fin ?? null;
        code = d.fin ? (d.code ?? null) : null;
        date = d.date;
        lignes = journalFichier(d.date);
      }
    }
    const visibles = lignes.concat(enCours && etat.reste ? [etat.reste] : []);
    return {
      en_cours: enCours,
      debut: debut ?? null,
      fin: enCours ? null : (fin ?? null),
      etape: enCours ? deduireEtape(visibles) : null,
      code: enCours ? null : (code ?? null),
      journal: masquer(visibles.slice(-LIGNES_RENDUES).join('\n')),
      prochain: prochain(maintenant),
    };
  }

  /**
   * Un passage du planificateur. Lance le bilan si l'heure réglée vient d'être franchie, ou au premier
   * passage (rattrapage au démarrage) si elle est déjà passée, quand aucun bilan n'existe pour aujourd'hui
   * et qu'aucun essai n'a déjà eu lieu aujourd'hui. Renvoie true si un bilan a été lancé.
   */
  function verifier(maintenant = new Date()) {
    if (etat.arrete) return false;
    const { date, heure } = partiesParis(maintenant);
    const precedent = etat.passage;
    etat.passage = { date, heure };
    const b = reglages.bilan();
    if (!b.actif || b.source === 'notion' || etat.enCours || heure < b.heure) return false;
    let franchi;
    if (!precedent) franchi = true; // premier passage : rattrapage
    else if (precedent.date !== date) franchi = true;
    else franchi = precedent.heure < b.heure;
    if (!franchi) return false;
    if (dernierEssai()?.date === date || lireBilan(db, date)) return false;
    lancer({ maintenant });
    return true;
  }

  function passage() {
    try { verifier(); } catch (e) { if (config.journal) console.error(`bilan : ${e.message}`); }
  }

  function demarrer() {
    if (!config.planificateurBilan) return;
    // Source automatique : pas de rattrapage tant que la détection de la source n'est pas finie (60 s au plus).
    const detection = detectionEnCours?.() ?? null;
    if (detection) {
      etat.enAttente = true;
      let delai;
      const fini = () => {
        clearTimeout(delai);
        if (!etat.enAttente) return;
        etat.enAttente = false;
        passage();
      };
      delai = setTimeout(fini, ATTENTE_DETECTION_MS);
      delai.unref();
      etat.delaiDetection = delai;
      detection.then(fini, fini);
    } else {
      passage();
    }
    etat.minuterie = setInterval(() => { if (!etat.enAttente) passage(); }, INTERVALLE_MS);
    etat.minuterie.unref();
  }

  function arreter() {
    etat.arrete = true;
    etat.enAttente = false;
    clearTimeout(etat.delaiDetection);
    if (etat.minuterie) clearInterval(etat.minuterie);
    etat.minuterie = null;
    tuer(etat.enfant);
  }

  return { lancer, execution, verifier, prochain, demarrer, arreter, etat };
}
