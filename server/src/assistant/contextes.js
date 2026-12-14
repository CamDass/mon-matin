// Contexte de chaque niveau : seulement ce que la décision demande, ids compris (c'est ce qui permet de désigner un élément).
import { ajouterJours, JOURS, jourSemaine, MOIS } from '../dates.js';
import { listerProjets, listerVacances } from '../modeles.js';
import { partiesParis } from '../bilan-quotidien.js';
import { calculerJours, TRAJET_MIN } from '../planning.js';

const TACHES_OUVERTES_MAX = 120;
/** Deux candidats « presque à égalité » : écart de proximité d'au plus ce seuil (signal d'escalade). */
export const ECART_EGALITE = 0.1;
const egalite = (scores) => {
  const [a, b] = [...scores].sort((x, y) => y - x);
  return b !== undefined && b >= 0.5 && a - b <= ECART_EGALITE;
};

const HORAIRES = (l) => l.map((p) => `${p.debut}-${p.fin}`).join(', ');
/** Plages fixes (cours, travail) des jours donnés (JourPlanning[]), en texte : « vendredi 2026-12-11 : cours 14:00-18:00 ; travail repos ». */
export function plagesTexte(jours) {
  if (!jours?.length) return '';
  const lignes = jours.map((j) => {
    const nom = JOURS[jourSemaine(j.date)];
    const travail = j.travail_statut === 'inconnu' ? 'travail inconnu' : j.travail.length ? `travail ${HORAIRES(j.travail)}` : 'travail repos';
    const cours = j.cours.length ? `cours ${HORAIRES(j.cours)}` : 'pas de cours';
    return `${nom} ${j.date} : ${cours} ; ${travail}${j.vacances ? ' ; vacances' : ''}`;
  });
  return `Plages fixes (cours, travail), les ${jours.length} prochains jours ; trajet usuel de ${TRAJET_MIN} min avant et après chaque plage (« travail inconnu » : planning de travail pas encore connu, ce n'est pas un repos) :\n${lignes.join('\n')}`;
}

/** Plages fixes des 8 prochains jours (cours, travail, vacances), en texte ; vide si le calcul échoue. */
export function plagesDuJour(db, m, n = 8) {
  try {
    return plagesTexte(calculerJours(db, m.date, n, m.date).jours);
  } catch {
    return '';
  }
}
const TACHES_FINIES_MAX = 30;

/** Date et heure à Paris : « lundi 7 décembre 2026, 09:12 ». */
export function maintenantParis(instant) {
  const { date, heure } = partiesParis(instant);
  const [a, m, j] = date.split('-').map(Number);
  return { date, heure, jour: JOURS[jourSemaine(date)], texte: `${JOURS[jourSemaine(date)]} ${j} ${MOIS[m - 1]} ${a}, ${heure}` };
}

/** Événements de D-1 à D+30, avec le jour de la semaine et un drapeau « modifiable » (les flux ICS ne le sont pas). */
export async function contexteAgenda(fournisseur, m, demande = '', { complet = false } = {}) {
  // Version enrichie (escalade) : toute la fenêtre des candidats, D-7 à D+60, au lieu de D-1 à D+30.
  const debut = ajouterJours(m.date, complet ? -7 : -1);
  const fin = ajouterJours(m.date, complet ? 60 : 30);
  const vue = (e) => ({
    id: e.id, titre: e.titre, date: e.date, jour: JOURS[jourSemaine(e.date)], debut: e.debut, fin: e.fin,
    toute_journee: e.toute_journee, source: e.source === 'manuel' ? 'appli' : e.source === 'google' ? 'Google Agenda' : 'agenda externe', modifiable: e.modifiable ? 'oui' : 'non',
  });
  const evenements = (await fournisseur.lister(debut, fin)).map(vue);
  // Candidats : événements dont le titre ressemble à la demande, sur une fenêtre plus large (D-7 à D+60), montrés en premier.
  const notes = demande
    ? (await fournisseur.lister(ajouterJours(m.date, -7), ajouterJours(m.date, 60)))
      .map((e) => ({ e, score: proximite(e.titre, demande) })).filter((x) => x.score >= 0.5)
      .sort((a, b) => b.score - a.score).slice(0, 5)
    : [];
  const candidats = notes.map((x) => vue(x.e));
  const dedans = new Set(evenements.map((e) => e.id));
  return {
    maintenant: m, evenements_candidates: candidats, evenements: [...candidats.filter((c) => !dedans.has(c.id)), ...evenements],
    ex_aequo: egalite(notes.map((x) => x.score)),
  };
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
export function contexteTaches(db, m, demande = '', { complet = false } = {}) {
  const depuisFaites = ajouterJours(m.date, -7);
  const toutes = db.prepare('SELECT * FROM taches WHERE fait = 0 ORDER BY ordre, cree_le').all();
  const scores = new Map(toutes.map((t) => [t.id, demande ? proximite(t.titre, demande) : 0]));
  const candidates = toutes.filter((t) => scores.get(t.id) >= 0.5).sort((a, b) => scores.get(b.id) - scores.get(a.id)).slice(0, 5);
  const ids = new Set(candidates.map((t) => t.id));
  const ouvertes = [...candidates, ...toutes.filter((t) => !ids.has(t.id))].slice(0, complet ? undefined : TACHES_OUVERTES_MAX); // enrichi : liste complète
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
    ex_aequo: egalite(candidates.map((t) => scores.get(t.id))),
  };
}

/** Projets non terminés (avec leur état) et tâches ouvertes qui leur ressemblent (pour repérer un doublon). */
export function contexteProjets(db, m, demande = '') {
  const projets = listerProjets(db).filter((p) => p.statut !== 'termine');
  const scores = new Map(projets.map((p) => [p.id, demande ? proximite(p.titre, demande) : 0]));
  const vue = (p) => ({ id: p.id, titre: p.titre, priorite: p.priorite, statut: p.statut, echeance: p.echeance, prochaine_action: p.prochaine_action, nb_taches: p.nb_taches });
  const candidats = projets.filter((p) => scores.get(p.id) >= 0.5).sort((a, b) => scores.get(b.id) - scores.get(a.id)).slice(0, 5);
  const proches = db.prepare('SELECT * FROM taches WHERE fait = 0 ORDER BY ordre, cree_le').all()
    .map((t) => ({ t, score: proximite(t.titre, demande) })).filter((x) => x.score >= 0.5)
    .sort((a, b) => b.score - a.score).slice(0, 5)
    .map(({ t }) => ({ id: t.id, titre: t.titre, priorite: t.priorite, projet_id: t.projet_id ?? null }));
  return {
    maintenant: m,
    projets_candidats: candidats.map(vue),
    projets: projets.map(vue),
    taches_proches: proches,
    ex_aequo: egalite(candidats.map((p) => scores.get(p.id))),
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
