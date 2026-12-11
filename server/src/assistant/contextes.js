// Contexte de chaque niveau : seulement ce que la décision demande, ids compris (c'est ce qui permet de désigner un élément).
import { ajouterJours, JOURS, jourSemaine, MOIS } from '../dates.js';
import { listerProjets, listerVacances } from '../modeles.js';
import { partiesParis } from '../bilan-quotidien.js';

const TACHES_OUVERTES_MAX = 120;
const TACHES_FINIES_MAX = 30;

/** Date et heure à Paris : « lundi 7 décembre 2026, 09:12 ». */
export function maintenantParis(instant) {
  const { date, heure } = partiesParis(instant);
  const [a, m, j] = date.split('-').map(Number);
  return { date, heure, jour: JOURS[jourSemaine(date)], texte: `${JOURS[jourSemaine(date)]} ${j} ${MOIS[m - 1]} ${a}, ${heure}` };
}

/** Événements de D-1 à D+30, avec le jour de la semaine et un drapeau « modifiable » (les flux ICS ne le sont pas). */
export async function contexteAgenda(fournisseur, m, demande = '') {
  const debut = ajouterJours(m.date, -1);
  const fin = ajouterJours(m.date, 30);
  const vue = (e) => ({
    id: e.id, titre: e.titre, date: e.date, jour: JOURS[jourSemaine(e.date)], debut: e.debut, fin: e.fin,
    toute_journee: e.toute_journee, source: e.source === 'manuel' ? 'appli' : e.source === 'google' ? 'Google Agenda' : 'agenda externe', modifiable: e.modifiable ? 'oui' : 'non',
  });
  const evenements = (await fournisseur.lister(debut, fin)).map(vue);
  // Candidats : événements dont le titre ressemble à la demande, sur une fenêtre plus large (D-7 à D+60), montrés en premier.
  const candidats = demande
    ? (await fournisseur.lister(ajouterJours(m.date, -7), ajouterJours(m.date, 60)))
      .map((e) => ({ e, score: proximite(e.titre, demande) })).filter((x) => x.score >= 0.5)
      .sort((a, b) => b.score - a.score).slice(0, 5).map((x) => vue(x.e))
    : [];
  const dedans = new Set(evenements.map((e) => e.id));
  return { maintenant: m, evenements_candidates: candidats, evenements: [...candidats.filter((c) => !dedans.has(c.id)), ...evenements] };
}

const MOTS_VIDES = new Set(['le', 'la', 'les', 'l', 'un', 'une', 'de', 'du', 'des', 'd', 'a', 'au', 'aux', 'et', 'en', 'pour', 'mon', 'ma', 'mes', 'ce', 'cette', 'j', 'ai', 'fini', 'fait', 'termine']);
/** Mots d'un texte, sans casse, sans accents ni mots vides (« la salle de sport » ~ « Salle de sport »). */
export function motsNormalises(texte) {
  return String(texte).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2 && !MOTS_VIDES.has(w));
}
const memeMot = (a, b) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b.slice(0, 5)) || b.startsWith(a.slice(0, 5))));
/** Proximité (0..1) entre un titre et une demande : part des mots du titre retrouvés dans la demande. */
export function proximite(titre, demande) {
  const t = motsNormalises(titre);
  const d = motsNormalises(demande);
  if (!t.length || !d.length) return 0;
  return t.filter((w) => d.some((x) => memeMot(w, x))).length / t.length;
}

/**
 * Tâches ouvertes (toutes origines, Notion comprise), tâches finies depuis 7 jours, projets en cours.
 * Avec `demande`, les tâches les plus proches de son texte passent en tête (`taches_candidates`) et ne sont jamais coupées.
 */
export function contexteTaches(db, m, demande = '') {
  const depuisFaites = ajouterJours(m.date, -7);
  const toutes = db.prepare('SELECT * FROM taches WHERE fait = 0 ORDER BY ordre, cree_le').all();
  const scores = new Map(toutes.map((t) => [t.id, demande ? proximite(t.titre, demande) : 0]));
  const candidates = toutes.filter((t) => scores.get(t.id) >= 0.5).sort((a, b) => scores.get(b.id) - scores.get(a.id)).slice(0, 5);
  const ids = new Set(candidates.map((t) => t.id));
  const ouvertes = [...candidates, ...toutes.filter((t) => !ids.has(t.id))].slice(0, TACHES_OUVERTES_MAX);
  const faites = db.prepare('SELECT * FROM taches WHERE fait = 1 AND substr(fait_le, 1, 10) >= ? ORDER BY fait_le DESC LIMIT ?')
    .all(depuisFaites, TACHES_FINIES_MAX);
  const tache = (t) => ({
    id: t.id, titre: t.titre, priorite: t.priorite, echeance: t.echeance ?? null, projet_id: t.projet_id ?? null, origine: t.origine,
    ...(t.fait ? { fait_le: t.fait_le?.slice(0, 10) ?? null } : {}),
  });
  return {
    maintenant: m,
    taches_candidates: candidates.map(tache),
    taches_ouvertes: ouvertes.map(tache),
    taches_terminees_recemment: faites.map(tache),
    projets: projetsActifs(db),
  };
}

export const projetsActifs = (db) => listerProjets(db).filter((p) => p.statut !== 'termine').map((p) => ({ id: p.id, nom: p.titre }));

/** Les vacances de Notion (« vac_notion_… ») sont relues à chaque synchro : on ne les supprime pas. */
export const vacancesModifiables = (v) => !v.id.startsWith('vac_notion_');

export function contexteVacances(db, m) {
  return {
    maintenant: m,
    vacances: listerVacances(db).filter((x) => x.fin >= m.date)
      .map((x) => ({ ...x, modifiable: vacancesModifiables(x) ? 'oui' : 'non' })),
  };
}
