// Un appel de l'arbre de décision : un prompt, un petit modèle (Haiku par défaut), une réponse JSON validée par un schéma.
// Claude Code est lancé sans aucun outil, en un seul tour, sans session gardée.
import { envClaude, executer } from '../claude.js';
import { lireParametre } from '../db.js';
import { valider } from './schema.js';

export const MODELE_DEFAUT = 'haiku';

const raccourci = (s, n = 120) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

/** Extrait l'objet JSON d'un texte (retire les clôtures ```json, ignore le texte autour). */
export function extraireJson(texte) {
  let t = String(texte ?? '').trim();
  t = t.replace(/```(?:json)?/gi, '').trim();
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('réponse sans JSON');
  const o = JSON.parse(t.slice(a, b + 1));
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('réponse JSON inattendue');
  return o;
}

/** Sortie de `claude -p --output-format json` → l'objet JSON écrit par le modèle. */
export function lireReponse(sortie) {
  let enveloppe;
  try {
    enveloppe = extraireJson(sortie);
  } catch {
    throw new Error('réponse illisible');
  }
  if (typeof enveloppe.result === 'string' || 'is_error' in enveloppe || enveloppe.type === 'result') {
    if (enveloppe.is_error) throw new Error(raccourci(enveloppe.result || 'Claude a signalé une erreur'));
    try {
      return extraireJson(enveloppe.result);
    } catch {
      throw new Error('la réponse n’est pas du JSON');
    }
  }
  return enveloppe;
}

/**
 * Fabrique la fonction d'appel : `appeler(niveau, prompt, schema)` → objet validé.
 * Le modèle se règle avec le paramètre `assistant.modele` (défaut « haiku »).
 */
export function creerAppel({ db, config, reglages }) {
  const delaiMs = config.delaiAssistantMs ?? 90_000;
  const modele = () => {
    const m = lireParametre(db, 'assistant.modele', null);
    return typeof m === 'string' && /^[\w.\-[\]]{1,60}$/.test(m) ? m : MODELE_DEFAUT;
  };
  return async function appeler(niveau, prompt, schema) {
    const args = ['-p', '--output-format', 'json', '--model', modele(), '--max-turns', '1',
      '--tools', '', '--permission-mode', 'dontAsk', '--no-session-persistence'];
    const r = await executer(config.claudeBin, args, {
      env: envClaude(reglages.claude(), process.env), cwd: config.dossierDonnees, delaiMs, entree: prompt,
    });
    if (r.code === null) throw new Error(`délai dépassé (${Math.round(delaiMs / 1000)} s)`);
    if (r.code !== 0) throw new Error(`Claude s’est arrêté (code ${r.code})`);
    const brut = lireReponse(r.sortie);
    try {
      return valider(brut, schema, niveau);
    } catch (e) {
      throw new Error(`réponse invalide : ${raccourci(e.message)}`);
    }
  };
}
