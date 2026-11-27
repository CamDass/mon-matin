// Validation des entrées : chaque fonction renvoie la valeur nettoyée ou lève une ErreurHttp 400.
import { ErreurHttp } from './router.js';
import { estDate, estHeure } from './dates.js';

export const PRIORITES = ['critique', 'important', 'rappel'];
export const STATUTS_PROJET = ['a_demarrer', 'en_cours', 'en_pause', 'termine'];

const err = (m) => new ErreurHttp(400, m);

export function objet(corps) {
  if (corps === null || typeof corps !== 'object' || Array.isArray(corps)) {
    throw err('le corps doit être un objet JSON');
  }
  return corps;
}

/** Texte : requis ou null autorisé. Les chaînes sont « trim »ées. */
export function texte(valeur, champ, { requis = false, max = 500, nul = true } = {}) {
  if (valeur === undefined || valeur === null || (typeof valeur === 'string' && valeur.trim() === '' && !requis)) {
    if (requis) throw err(`« ${champ} » est obligatoire`);
    if (valeur === undefined) return undefined;
    if (!nul) throw err(`« ${champ} » ne peut pas être vide`);
    return null;
  }
  if (typeof valeur !== 'string') throw err(`« ${champ} » doit être une chaîne de caractères`);
  const v = valeur.trim();
  if (requis && !v) throw err(`« ${champ} » est obligatoire`);
  if (v.length > max) throw err(`« ${champ} » est trop long (${max} caractères maximum)`);
  return v;
}

export function choix(valeur, champ, valeurs, { requis = false } = {}) {
  if (valeur === undefined || valeur === null) {
    if (requis) throw err(`« ${champ} » est obligatoire`);
    return undefined;
  }
  if (!valeurs.includes(valeur)) throw err(`« ${champ} » doit valoir ${valeurs.map((v) => `« ${v} »`).join(', ')}`);
  return valeur;
}

export function priorite(valeur, { requis = false } = {}) {
  return choix(valeur, 'priorite', PRIORITES, { requis });
}

export function date(valeur, champ, { requis = false, nul = true } = {}) {
  if (valeur === undefined || valeur === null || valeur === '') {
    if (requis) throw err(`« ${champ} » est obligatoire (AAAA-MM-JJ)`);
    if (valeur === undefined) return undefined;
    if (!nul) throw err(`« ${champ} » ne peut pas être vide`);
    return null;
  }
  if (!estDate(valeur)) throw err(`« ${champ} » doit être une date AAAA-MM-JJ valide`);
  return valeur;
}

export function heure(valeur, champ, { requis = false } = {}) {
  if (valeur === undefined || valeur === null || valeur === '') {
    if (requis) throw err(`« ${champ} » est obligatoire (HH:MM)`);
    return valeur === undefined ? undefined : null;
  }
  if (!estHeure(valeur)) throw err(`« ${champ} » doit être une heure HH:MM valide`);
  return valeur;
}

export function entier(valeur, champ, { min = -Infinity, max = Infinity } = {}) {
  if (valeur === undefined) return undefined;
  if (valeur === null) return null;
  if (typeof valeur !== 'number' || !Number.isInteger(valeur)) throw err(`« ${champ} » doit être un nombre entier`);
  if (valeur < min || valeur > max) throw err(`« ${champ} » doit être compris entre ${min} et ${max}`);
  return valeur;
}

export function booleen(valeur, champ) {
  if (valeur === undefined) return undefined;
  if (typeof valeur !== 'boolean') throw err(`« ${champ} » doit valoir true ou false`);
  return valeur;
}

export function tags(valeur) {
  if (valeur === undefined) return undefined;
  if (valeur === null) return [];
  if (!Array.isArray(valeur)) throw err('« tags » doit être une liste de chaînes');
  if (valeur.length > 20) throw err('« tags » : 20 étiquettes maximum');
  const vus = new Set();
  for (const t of valeur) {
    if (typeof t !== 'string') throw err('« tags » doit être une liste de chaînes');
    const v = t.trim();
    if (!v) continue;
    if (v.length > 40) throw err('« tags » : 40 caractères maximum par étiquette');
    vus.add(v);
  }
  return [...vus];
}

/** Paramètre de requête « 0 | 1 » → booléen ; absent → undefined. */
export function drapeauRequete(valeur, champ) {
  if (valeur === null || valeur === undefined || valeur === '') return undefined;
  if (valeur === '0' || valeur === 'false') return false;
  if (valeur === '1' || valeur === 'true') return true;
  throw err(`paramètre « ${champ} » invalide (0 ou 1)`);
}
