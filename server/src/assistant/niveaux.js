// Les trois niveaux de l'arbre de décision, chacun avec son schéma de réponse :
//   0 routeur (note → demandes par domaine) ; 1 choix de l'opération et des cibles ; 2 paramètres exacts.
// Modèles : le routeur et les niveaux 1 et 2 ont chacun leur réglage ; l'option `enrichi` (escalade) rappelle le même niveau
// avec le modèle d'escalade et un contexte plus complet.
import {
  booleen, chaine, date, heure, liste, nombre, objet,
} from './schema.js';
import { blocRegles } from './regles.js';
import {
  NIVEAUX, promptChoixAgenda, promptChoixProjets, promptChoixTaches, promptChoixVacances, promptParamsAgenda, promptParamsProjets,
  promptParamsTaches, promptParamsVacances, promptRouteur,
} from './prompts.js';

export const DOMAINES = ['agenda', 'taches', 'projets', 'vacances', 'memoire'];
export const OPERATIONS = {
  agenda: ['creer', 'deplacer', 'modifier', 'supprimer', 'aucune'],
  taches: ['creer', 'terminer', 'rouvrir', 'modifier', 'supprimer', 'aucune'],
  projets: ['creer', 'modifier', 'terminer', 'aucune'],
  vacances: ['ajouter', 'supprimer', 'aucune'],
};
const PRIORITES = ['critique', 'important', 'rappel'];
export const LOT_TACHES_MAX = 12;
export const DEMANDES_MAX = 12;

const SCHEMA_ROUTEUR = objet({
  demandes: liste(objet({
    domaine: chaine({ valeurs: DOMAINES }), texte: chaine({ max: 600 }), extrait: chaine({ max: 600, vide: true }),
  }, ['domaine', 'texte']), { max: DEMANDES_MAX }),
}, ['demandes']);

const schemaChoix = (domaine) => objet({
  operation: chaine({ valeurs: OPERATIONS[domaine] }),
  cibles: liste(chaine({ max: 64 }), { max: 30 }),
  certitude: nombre({ min: 0, max: 1 }),
  phrase: chaine({ max: 400, vide: true }),
}, ['operation', 'certitude']);

const ELEMENT_LOT = objet({ titre: chaine({ max: 200 }), priorite: chaine({ valeurs: PRIORITES, nul: true }), echeance: date({ nul: true }) }, ['titre']);

const SCHEMAS_PARAMS = {
  'agenda.creer': objet({
    titre: chaine({ max: 200 }), date: date(), debut: heure({ nul: true }), fin: heure({ nul: true }),
    toute_journee: booleen({ nul: true }), lieu: chaine({ max: 200, nul: true }),
  }, ['titre', 'date']),
  'agenda.deplacer': objet({ date: date({ nul: true }), debut: heure({ nul: true }), fin: heure({ nul: true }) }),
  'agenda.modifier': objet({ titre: chaine({ max: 200 }), lieu: chaine({ max: 200, nul: true }) }),
  // Une tâche (« titre ») ou un lot (« taches », priorité et projet communs) : le code vérifie qu'il y en a au moins une.
  'taches.creer': objet({
    titre: chaine({ max: 200 }), priorite: chaine({ valeurs: PRIORITES, nul: true }), echeance: date({ nul: true }),
    projet_id: chaine({ max: 64, nul: true }), taches: liste(ELEMENT_LOT, { max: LOT_TACHES_MAX }),
  }),
  'taches.modifier': objet({ titre: chaine({ max: 200 }), priorite: chaine({ valeurs: PRIORITES }), echeance: date({ nul: true }) }),
  'projets.creer': objet({
    titre: chaine({ max: 200 }), description: chaine({ max: 2000, nul: true }), priorite: chaine({ valeurs: PRIORITES, nul: true }),
    echeance: date({ nul: true }), prochaine_action: chaine({ max: 300, nul: true }), taches: liste(ELEMENT_LOT, { max: LOT_TACHES_MAX }),
  }, ['titre']),
  'projets.modifier': objet({
    titre: chaine({ max: 200 }), description: chaine({ max: 2000, nul: true }), priorite: chaine({ valeurs: PRIORITES }),
    echeance: date({ nul: true }), prochaine_action: chaine({ max: 300, nul: true }),
  }),
  'vacances.ajouter': objet({ debut: date(), fin: date(), libelle: chaine({ max: 100, nul: true }) }, ['debut', 'fin']),
};

export const PRODUIT_PARAMS = (domaine, operation) => !!SCHEMAS_PARAMS[`${domaine}.${operation}`];

const PROMPTS_CHOIX = { agenda: promptChoixAgenda, taches: promptChoixTaches, projets: promptChoixProjets, vacances: promptChoixVacances };
const PROMPTS_PARAMS = { agenda: promptParamsAgenda, taches: promptParamsTaches, projets: promptParamsProjets, vacances: promptParamsVacances };

/**
 * `appeler(niveau, prompt, schema, { modele })` : voir appel.js.
 * `regles()` : texte des règles (relu à chaque appel) ; `modeles()` : { modele, modele_escalade, modele_routeur }.
 */
export function creerNiveaux(appeler, { regles = () => '', modeles = () => ({}) } = {}) {
  const bloc = () => blocRegles(regles());
  return {
    /** Niveau 0 : la note → demandes [{ domaine, texte }]. */
    async router(maintenant, note) {
      const r = await appeler(NIVEAUX.routeur, promptRouteur({ maintenantTexte: maintenant.texte, note, regles: bloc() }), SCHEMA_ROUTEUR,
        { modele: modeles().modele_routeur });
      return r.demandes;
    },

    /** Niveau 1 : opération et cibles d'une demande → { operation, cibles, certitude, phrase|null }. `enrichi` : second avis (modèle d'escalade). */
    async choisir(domaine, contexte, demande, { enrichi = false, plages = '' } = {}) {
      const m = modeles();
      const r = await appeler(NIVEAUX.choix[domaine], PROMPTS_CHOIX[domaine]({ contexte, demande, regles: bloc(), enrichi, plages }), schemaChoix(domaine),
        { modele: enrichi ? m.modele_escalade : m.modele });
      return { operation: r.operation, cibles: r.cibles ?? [], certitude: r.certitude, phrase: r.phrase ? r.phrase.slice(0, 200) : null };
    },

    /** Niveau 2 : paramètres exacts (le modèle copie ses dates dans la table du calendrier). */
    async parametrer(domaine, operation, entrees, { enrichi = false } = {}) {
      const schema = SCHEMAS_PARAMS[`${domaine}.${operation}`];
      const m = modeles();
      const prompt = PROMPTS_PARAMS[domaine]({ operation, ...entrees, regles: bloc(), enrichi });
      return appeler(NIVEAUX.params[domaine], prompt, schema, { modele: enrichi ? m.modele_escalade : m.modele });
    },
  };
}
