// Outils de dates, fuseau Europe/Paris (process.env.TZ est fixé par index.js ;
// on le garantit aussi ici pour seed.js et les tests).
if (process.env.TZ !== 'Europe/Paris') process.env.TZ = 'Europe/Paris';

export const JOURS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
export const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août',
  'septembre', 'octobre', 'novembre', 'décembre'];

const RE_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const RE_HEURE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const deux = (n) => String(n).padStart(2, '0');

/** Vrai si la chaîne est une date AAAA-MM-JJ existante. */
export function estDate(s) {
  if (typeof s !== 'string') return false;
  const m = RE_DATE.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

/** Vrai si la chaîne est une heure HH:MM. */
export function estHeure(s) {
  return typeof s === 'string' && RE_HEURE.test(s);
}

/** Horodatage ISO 8601 avec décalage local : 2026-11-27T07:12:00+01:00 */
export function iso(d = new Date()) {
  const off = -d.getTimezoneOffset();
  const signe = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return `${d.getFullYear()}-${deux(d.getMonth() + 1)}-${deux(d.getDate())}T${deux(d.getHours())}:` +
    `${deux(d.getMinutes())}:${deux(d.getSeconds())}${signe}${deux(Math.floor(a / 60))}:${deux(a % 60)}`;
}

/** Date locale AAAA-MM-JJ d'un instant. */
export function dateLocale(d = new Date()) {
  return `${d.getFullYear()}-${deux(d.getMonth() + 1)}-${deux(d.getDate())}`;
}

/** Heure locale HH:MM d'un instant. */
export function heureLocale(d = new Date()) {
  return `${deux(d.getHours())}:${deux(d.getMinutes())}`;
}

/** Minutes depuis minuit d'un instant (heure locale). */
export function minutesDuJour(d) {
  return d.getHours() * 60 + d.getMinutes();
}

/** 'HH:MM' → minutes. */
export function enMinutes(h) {
  const [a, b] = h.split(':').map(Number);
  return a * 60 + b;
}

/** minutes → 'HH:MM' (borné à 00:00–23:59). */
export function enHeure(min) {
  const m = Math.max(0, Math.min(23 * 60 + 59, Math.round(min)));
  return `${deux(Math.floor(m / 60))}:${deux(m % 60)}`;
}

/** Ajoute n jours à une date AAAA-MM-JJ (arithmétique calendaire, sans souci d'heure d'été). */
export function ajouterJours(date, n) {
  const [a, m, j] = date.split('-').map(Number);
  const d = new Date(Date.UTC(a, m - 1, j + n));
  return `${d.getUTCFullYear()}-${deux(d.getUTCMonth() + 1)}-${deux(d.getUTCDate())}`;
}

/** Nombre de jours de a à b (dates AAAA-MM-JJ). */
export function ecartJours(a, b) {
  const [y1, m1, d1] = a.split('-').map(Number);
  const [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

/** Jour de la semaine (0 = dimanche) d'une date AAAA-MM-JJ. */
export function jourSemaine(date) {
  const [a, m, j] = date.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, j)).getUTCDay();
}

/** Instant correspondant à une date et une heure locales (Europe/Paris). */
export function instantLocal(date, heure = '00:00') {
  const [a, m, j] = date.split('-').map(Number);
  const [h, mi] = heure.split(':').map(Number);
  return new Date(a, m - 1, j, h, mi, 0, 0);
}

/** « vendredi 27 novembre » (« 1er » pour le premier du mois). */
export function libelleDate(date) {
  const [, m, j] = date.split('-').map(Number);
  return `${JOURS[jourSemaine(date)]} ${j === 1 ? '1er' : j} ${MOIS[m - 1]}`;
}

/** '14:00' → « 14 h » ; '09:30' → « 9 h 30 ». */
export function libelleHeure(h) {
  const [a, b] = h.split(':').map(Number);
  return b ? `${a} h ${deux(b)}` : `${a} h`;
}

/** Durée jusqu'à un instant : « dans 25 min », « dans 3 h 55 », « demain », « dans 3 jours ». */
export function libelleDans(maintenant, cible, dateCible) {
  const min = Math.round((cible.getTime() - maintenant.getTime()) / 60000);
  if (min <= 0) return 'maintenant';
  if (min < 60) return `dans ${min} min`;
  if (min < 24 * 60) {
    const h = Math.floor(min / 60);
    const r = min % 60;
    return r ? `dans ${h} h ${deux(r)}` : `dans ${h} h`;
  }
  const jours = ecartJours(dateLocale(maintenant), dateCible ?? dateLocale(cible));
  return jours <= 1 ? 'demain' : `dans ${jours} jours`;
}

/** Lit un paramètre ?maintenant=ISO ; null si absent ; lève une erreur si invalide. */
export function lireMaintenant(valeur) {
  if (valeur == null || valeur === '') return null;
  if (typeof valeur !== 'string' || !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(valeur)) {
    throw new Error('paramètre « maintenant » invalide (ISO 8601 attendu)');
  }
  // Une date seule ou une heure sans décalage est lue comme heure locale (Europe/Paris).
  const texte = valeur.length === 10 ? `${valeur}T00:00` : valeur;
  const d = new Date(texte);
  if (Number.isNaN(d.getTime())) throw new Error('paramètre « maintenant » invalide (ISO 8601 attendu)');
  return d;
}

// ---- Nombres en toutes lettres (pour les textes de podcast du seed) ----
const UNITES = ['zéro', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix',
  'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize', 'dix-sept', 'dix-huit', 'dix-neuf'];
const DIZAINES = ['', '', 'vingt', 'trente', 'quarante', 'cinquante', 'soixante', 'soixante', 'quatre-vingt', 'quatre-vingt'];

function moinsDeCent(n) {
  if (n < 20) return UNITES[n];
  const d = Math.floor(n / 10);
  let u = n % 10;
  if (d === 7 || d === 9) u += 10;
  if (u === 0) return d === 8 ? 'quatre-vingts' : DIZAINES[d];
  if ((u === 1 || u === 11) && d < 8) return `${DIZAINES[d]} et ${UNITES[u]}`;
  return `${DIZAINES[d]}-${UNITES[u]}`;
}

export function enLettres(n) {
  if (n < 100) return moinsDeCent(n);
  if (n < 1000) {
    const c = Math.floor(n / 100);
    const r = n % 100;
    const tete = c === 1 ? 'cent' : `${UNITES[c]} cent${r === 0 ? 's' : ''}`;
    return r ? `${tete} ${moinsDeCent(r)}` : tete;
  }
  const m = Math.floor(n / 1000);
  const r = n % 1000;
  const tete = m === 1 ? 'mille' : `${enLettres(m)} mille`;
  return r ? `${tete} ${enLettres(r)}` : tete;
}

/** « vendredi vingt-sept novembre » */
export function dateEnLettres(date) {
  const [, m, j] = date.split('-').map(Number);
  return `${JOURS[jourSemaine(date)]} ${j === 1 ? 'premier' : enLettres(j)} ${MOIS[m - 1]}`;
}

/** '14:00' → « quatorze heures » ; '09:30' → « neuf heures trente ». */
export function heureEnLettres(h) {
  const [a, b] = h.split(':').map(Number);
  const nombre = enLettres(a).replace(/\bun$/, 'une');
  const heures = a === 0 ? 'minuit' : a === 12 ? 'midi' : `${nombre} heure${a > 1 ? 's' : ''}`;
  return b ? `${heures} ${enLettres(b)}` : heures;
}
