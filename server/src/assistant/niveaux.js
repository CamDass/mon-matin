// Les trois niveaux de l'arbre de décision, chacun avec son schéma de réponse :
//   0 routeur (note → demandes par domaine) ; 1 choix de l'opération et des cibles ; 2 paramètres exacts.
import {
  booleen, chaine, date, heure, liste, nombre, objet,
} from './schema.js';
import {
  NIVEAUX, promptChoixAgenda, promptChoixTaches, promptChoixVacances, promptParamsAgenda, promptParamsTaches,
  promptParamsVacances, promptRouteur,
} from './prompts.js';

export const DOMAINES = ['agenda', 'taches', 'vacances', 'memoire'];
export const OPERATIONS = {
  agenda: ['creer', 'deplacer', 'modifier', 'supprimer', 'aucune'],
  taches: ['creer', 'terminer', 'rouvrir', 'modifier', 'supprimer', 'aucune'],
  vacances: ['ajouter', 'supprimer', 'aucune'],
};
const PRIORITES = ['critique', 'important', 'rappel'];

const SCHEMA_ROUTEUR = objet({
  demandes: liste(objet({
    domaine: chaine({ valeurs: DOMAINES }), texte: chaine({ max: 600 }), extrait: chaine({ max: 600, vide: true }),
  }, ['domaine', 'texte']), { max: 8 }),
}, ['demandes']);

const schemaChoix = (domaine) => objet({
  operation: chaine({ valeurs: OPERATIONS[domaine] }),
  cibles: liste(chaine({ max: 64 }), { max: 30 }),
  certitude: nombre({ min: 0, max: 1 }),
  phrase: chaine({ max: 400, vide: true }),
}, ['operation', 'certitude']);

const SCHEMAS_PARAMS = {
  'agenda.creer': objet({
    titre: chaine({ max: 200 }), date: date(), debut: heure({ nul: true }), fin: heure({ nul: true }),
    toute_journee: booleen({ nul: true }), lieu: chaine({ max: 200, nul: true }),
  }, ['titre', 'date']),
  'agenda.deplacer': objet({ date: date({ nul: true }), debut: heure({ nul: true }), fin: heure({ nul: true }) }),
  'agenda.modifier': objet({ titre: chaine({ max: 200 }), lieu: chaine({ max: 200, nul: true }) }),
  'taches.creer': objet({
    titre: chaine({ max: 200 }), priorite: chaine({ valeurs: PRIORITES, nul: true }), echeance: date({ nul: true }),
    projet_id: chaine({ max: 64, nul: true }),
  }, ['titre']),
  'taches.modifier': objet({ titre: chaine({ max: 200 }), priorite: chaine({ valeurs: PRIORITES }), echeance: date({ nul: true }) }),
  'vacances.ajouter': objet({ debut: date(), fin: date(), libelle: chaine({ max: 100, nul: true }) }, ['debut', 'fin']),
};

export const PRODUIT_PARAMS = (domaine, operation) => !!SCHEMAS_PARAMS[`${domaine}.${operation}`];

const PROMPTS_CHOIX = { agenda: promptChoixAgenda, taches: promptChoixTaches, vacances: promptChoixVacances };

/** `appeler(niveau, prompt, schema)` : voir appel.js. */
export function creerNiveaux(appeler) {
  return {
    /** Niveau 0 : la note → demandes [{ domaine, texte }]. */
    async router(maintenant, note) {
      const r = await appeler(NIVEAUX.routeur, promptRouteur({ maintenantTexte: maintenant.texte, note }), SCHEMA_ROUTEUR);
      return r.demandes;
    },

    /** Niveau 1 : opération et cibles d'une demande → { operation, cibles, certitude, phrase|null }. */
    async choisir(domaine, contexte, demande) {
      const r = await appeler(NIVEAUX.choix[domaine], PROMPTS_CHOIX[domaine]({ contexte, demande }), schemaChoix(domaine));
      return { operation: r.operation, cibles: r.cibles ?? [], certitude: r.certitude, phrase: r.phrase ? r.phrase.slice(0, 200) : null };
    },

    /** Niveau 2 : paramètres exacts (le modèle copie ses dates dans la table du calendrier). */
    async parametrer(domaine, operation, entrees) {
      const schema = SCHEMAS_PARAMS[`${domaine}.${operation}`];
      const prompt = { agenda: promptParamsAgenda, taches: promptParamsTaches, vacances: promptParamsVacances }[domaine]({ operation, ...entrees });
      return appeler(NIVEAUX.params[domaine], prompt, schema);
    },
  };
}
