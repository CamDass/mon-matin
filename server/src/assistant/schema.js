// Petit vérificateur de schéma (sans dépendance) pour les réponses JSON de chaque niveau de l'assistant.
// Un schéma est un objet { t: 'objet'|'liste'|'chaine'|'nombre'|'booleen'|'date'|'heure', ... } ;
// `valider` renvoie une copie nettoyée (champs non déclarés retirés) ou lève une ErreurSchema.
import { estDate, estHeure } from '../dates.js';

export class ErreurSchema extends Error {}

const echec = (chemin, message) => { throw new ErreurSchema(`${chemin} : ${message}`); };

export const chaine = (opts = {}) => ({ t: 'chaine', max: 300, ...opts });
export const nombre = (opts = {}) => ({ t: 'nombre', ...opts });
export const booleen = (opts = {}) => ({ t: 'booleen', ...opts });
export const date = (opts = {}) => ({ t: 'date', ...opts });
export const heure = (opts = {}) => ({ t: 'heure', ...opts });
export const liste = (item, opts = {}) => ({ t: 'liste', item, max: 50, ...opts });
/** `requis` : noms des champs obligatoires ; les autres sont facultatifs (absents ou null). */
export const objet = (champs, requis = []) => ({ t: 'objet', champs, requis });

/** Valide `valeur` selon `schema`. `nul: true` accepte null (conservé) ; un champ facultatif null est retiré. */
export function valider(valeur, schema, chemin = 'réponse') {
  if (valeur === null && schema.nul) return null;
  switch (schema.t) {
    case 'objet': {
      if (!valeur || typeof valeur !== 'object' || Array.isArray(valeur)) echec(chemin, 'objet attendu');
      const res = {};
      for (const nom of schema.requis) {
        if (valeur[nom] === undefined || valeur[nom] === null) echec(`${chemin}.${nom}`, 'champ obligatoire manquant');
      }
      for (const [nom, sous] of Object.entries(schema.champs)) {
        const v = valeur[nom];
        if (v === undefined || (v === null && !sous.nul)) continue;
        res[nom] = valider(v, sous, `${chemin}.${nom}`);
      }
      return res;
    }
    case 'liste': {
      if (!Array.isArray(valeur)) echec(chemin, 'liste attendue');
      if (valeur.length > schema.max) echec(chemin, `${schema.max} éléments au plus`);
      return valeur.map((x, i) => valider(x, schema.item, `${chemin}[${i}]`));
    }
    case 'chaine': {
      if (typeof valeur !== 'string') echec(chemin, 'texte attendu');
      const s = valeur.trim();
      if (schema.vide !== true && !s) echec(chemin, 'texte vide');
      if (s.length > schema.max) echec(chemin, `${schema.max} caractères au plus`);
      if (schema.valeurs && !schema.valeurs.includes(s)) echec(chemin, `valeur attendue : ${schema.valeurs.join(', ')}`);
      return s;
    }
    case 'nombre': {
      if (typeof valeur !== 'number' || !Number.isFinite(valeur)) echec(chemin, 'nombre attendu');
      if ((schema.min !== undefined && valeur < schema.min) || (schema.max !== undefined && valeur > schema.max)) {
        echec(chemin, `nombre entre ${schema.min ?? '-∞'} et ${schema.max ?? '∞'} attendu`);
      }
      return valeur;
    }
    case 'booleen':
      if (typeof valeur !== 'boolean') echec(chemin, 'true ou false attendu');
      return valeur;
    case 'date':
      if (!estDate(valeur)) echec(chemin, 'date AAAA-MM-JJ valide attendue');
      return valeur;
    case 'heure':
      if (!estHeure(valeur)) echec(chemin, 'heure HH:MM valide attendue');
      return valeur;
    default:
      throw new Error(`schéma inconnu : ${schema.t}`);
  }
}
