// Logique pure de la lecture à voix haute (aucun DOM, testable sous Node).
// La synthèse vocale ne sait pas se déplacer : on découpe le texte en phrases, on estime une durée
// par morceau (caractères / vitesse de parole) et on convertit secondes ↔ (morceau, caractère).

export const CPS_BASE = 15; // caractères par seconde à 1×
export const PAUSE_PARAGRAPHE = 0.5; // secondes, à 1×
export const MAX_PHRASE = 250; // au-delà, une phrase est recoupée
export const VITESSES = [1, 1.5, 2];
export const DELAI_REPRISE = 60; // ms entre cancel() et speak()

// Abréviations françaises courantes : un point juste après n'est pas une fin de phrase.
const ABREVIATIONS = new Set([
  'm', 'mm', 'mme', 'mmes', 'mlle', 'mlles', 'me', 'mgr', 'dr', 'pr', 'prof', 'st', 'ste', 'sts', 'stes',
  'cf', 'env', 'vs', 'p', 'pp', 'fig', 'no', 'tel', 'av', 'bd', 'boul', 'ch', 'chap', 'art', 'sec',
  'ed', 'éd', 'vol', 'ex', 'apr', 'cie', 'sté', 'sr', 'jr', 'gén', 'col', 'cdt', 'lt', 'sgt', 'ann',
  'janv', 'févr', 'avr', 'juil', 'sept', 'oct', 'nov', 'déc', 'hon', 'resp', 'réf', 'suiv', 'ca', 'vve',
]);

const estEspace = (c) => c === undefined || /\s/.test(c);

// Indices (fins, espaces compris) des phrases de texte[a, b[.
function finsDePhrases(texte, a, b) {
  const fins = [];
  const re = /[.!?…]+["'»)\]”’]*/g;
  re.lastIndex = a;
  let debutPhrase = a;
  let m;
  while ((m = re.exec(texte)) && m.index < b) {
    const fin = m.index + m[0].length;
    if (fin > b) break;
    let k = fin;
    while (k < b && /\s/.test(texte[k])) k++;
    if (k === b) continue; // fin du paragraphe : le dernier morceau est ajouté après la boucle
    if (k === fin) continue; // pas d'espace derrière (nombre décimal, adresse, sigle…)
    const suivant = texte[k];
    const point = /^[.…]+/.test(m[0]);
    if (point && /\p{Ll}/u.test(suivant)) continue; // « etc. et » : la phrase continue
    if (point && m[0][0] === '.' && !/[?!…]/.test(m[0])) {
      const mot = (/[\p{L}\p{N}°'’-]+$/u.exec(texte.slice(debutPhrase, m.index)) || [''])[0];
      const bas = mot.toLowerCase();
      if (ABREVIATIONS.has(bas)) continue;
      if (/^\p{Lu}$/u.test(mot)) continue; // initiale : « J. Dupont »
      if (/^\d+$/.test(mot) && texte.slice(debutPhrase, m.index).trim() === mot) continue; // « 1. Titre »
    }
    fins.push(k);
    debutPhrase = k;
  }
  fins.push(b);
  return fins;
}

// Recoupe [a, b[ en morceaux d'au plus `max` caractères : à une virgule, sinon à un espace.
function recouper(texte, a, b, max) {
  const fins = [];
  while (b - a > max && texte.slice(a, b).trimEnd().length > max) {
    const fenetre = texte.slice(a, a + max);
    let coupe = -1;
    const virgule = /[,;:](?=\s)/g;
    let m;
    while ((m = virgule.exec(fenetre))) if (m.index >= 30) coupe = m.index + 1;
    if (coupe < 0) {
      const sp = fenetre.search(/\s\S*$/);
      coupe = sp > 0 ? sp : max;
    }
    let fin = a + coupe;
    while (fin < b && /[ \t]/.test(texte[fin])) fin++;
    if (fin <= a) fin = a + max;
    fins.push(fin);
    a = fin;
  }
  fins.push(b);
  return fins;
}

/**
 * Découpe le texte en morceaux contigus : leur concaténation redonne exactement le texte.
 * Chaque morceau : { debut, fin, texte, longueur, pause }. `longueur` = caractères sans les espaces finaux ;
 * `pause` = fin de paragraphe (courte pause à la lecture).
 */
export function decouper(texte, max = MAX_PHRASE) {
  texte = String(texte ?? '');
  const n = texte.length;
  const morceaux = [];
  const ajouter = (debut, fin, pause) => {
    const t = texte.slice(debut, fin);
    morceaux.push({ debut, fin, texte: t, longueur: t.trimEnd().length, pause });
  };
  const coupes = [];
  const sep = /\n\s*/g;
  let m;
  while ((m = sep.exec(texte))) coupes.push([m.index, m.index + m[0].length]);
  coupes.push([n, n]);
  let debut = 0;
  for (const [cs, ce] of coupes) {
    if (!texte.slice(debut, cs).trim()) {
      // Paragraphe vide : ses espaces sont rattachés au morceau précédent (ou au suivant).
      if (morceaux.length) {
        const dernier = morceaux[morceaux.length - 1];
        dernier.fin = ce;
        dernier.texte = texte.slice(dernier.debut, ce);
        if (ce > cs) dernier.pause = true;
        debut = ce;
      }
      continue;
    }
    let a = debut;
    for (const finPhrase of finsDePhrases(texte, debut, cs)) {
      for (const f of recouper(texte, a, finPhrase, max)) {
        ajouter(a, f, false);
        a = f;
      }
    }
    const dernier = morceaux[morceaux.length - 1];
    dernier.fin = ce;
    dernier.texte = texte.slice(dernier.debut, ce);
    dernier.longueur = dernier.texte.trimEnd().length;
    dernier.pause = ce > cs;
    debut = ce;
  }
  return morceaux;
}

/** Échelle de temps : début et durée de chaque morceau, durée totale (secondes à la vitesse choisie). */
export function echelle(morceaux, { cps = CPS_BASE, pause = PAUSE_PARAGRAPHE } = {}) {
  const debuts = [];
  const durees = [];
  let t = 0;
  for (const m of morceaux) {
    debuts.push(t);
    const d = m.longueur / cps + (m.pause ? pause : 0);
    durees.push(d);
    t += d;
  }
  return { debuts, durees, total: t, cps, pause };
}

/** Recule au début du mot : un offset au milieu d'un mot (ou juste après lui) revient à son premier caractère. */
export function replierDebutMot(texte, offset) {
  let o = Math.max(0, Math.min(Math.floor(offset) || 0, texte.length));
  while (o > 0 && !estEspace(texte[o - 1])) o--;
  return o;
}

/** Secondes → { i, offset } (morceau, caractère dans ce morceau), replié au début du mot. */
export function secondesVersPosition(ech, morceaux, secondes) {
  const n = morceaux.length;
  if (!n) return { i: 0, offset: 0 };
  const s = Math.max(0, Math.min(Number(secondes) || 0, ech.total));
  let i = 0;
  for (let k = 0; k < n; k++) if (ech.debuts[k] <= s) i = k;
  const m = morceaux[i];
  const dansMorceau = s - ech.debuts[i];
  if (dansMorceau >= m.longueur / ech.cps - 1e-9) {
    return i < n - 1 ? { i: i + 1, offset: 0 } : { i, offset: m.longueur };
  }
  return { i, offset: replierDebutMot(m.texte, Math.floor(dansMorceau * ech.cps)) };
}

/** (morceau, caractère) → secondes. */
export function positionVersSecondes(ech, morceaux, i, offset) {
  if (!morceaux.length || i >= morceaux.length) return ech.total;
  const k = Math.max(0, i);
  const m = morceaux[k];
  return ech.debuts[k] + Math.min(Math.max(offset, 0), m.longueur) / ech.cps;
}

/**
 * Corrige en douceur la vitesse de parole estimée avec une mesure réelle
 * (moyenne mobile : `poids` = part de la nouvelle mesure). Mesure inutilisable → inchangée.
 */
export function calibrer(cps, caracteres, secondes, { poids = 0.35, min = 4, max = 90, minCar = 25, minSec = 1 } = {}) {
  if (!(caracteres >= minCar) || !(secondes >= minSec)) return cps;
  const mesure = caracteres / secondes;
  const nouveau = cps + (mesure - cps) * poids;
  return Math.max(min, Math.min(max, nouveau));
}

export function normaliserVitesse(v) {
  const n = Number(String(v).replace(',', '.'));
  return VITESSES.includes(n) ? n : 1;
}

/** 65 → « 1:05 » */
export function formaterTemps(secondes) {
  const s = Math.max(0, Math.floor(Number(secondes) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** 65 → « 1 minute 5 secondes » (pour aria-valuetext) */
export function dureeParlee(secondes) {
  const s = Math.max(0, Math.floor(Number(secondes) || 0));
  const mn = Math.floor(s / 60);
  const sec = s % 60;
  const parties = [];
  if (mn) parties.push(`${mn} minute${mn > 1 ? 's' : ''}`);
  if (sec || !mn) parties.push(`${sec} seconde${sec > 1 ? 's' : ''}`);
  return parties.join(' ');
}
