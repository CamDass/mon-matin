// Application des décisions : garde-fous du code (certitude, ids, cibles, dates), niveau 2 (paramètres), puis écriture.
// Chaque écriture renvoie son libellé et son inverse (liste d'étapes rejouées par l'annulation, voir annulation.js).
import { transaction } from '../db.js';
import { iso, libelleHeure } from '../dates.js';
import { ErreurHttp } from '../router.js';
import {
  creerProjet, creerTache, lireProjet, lireTache, majPartielle, majTache, supprimerTache,
} from '../modeles.js';
import { ajouterVacances } from '../planning.js';
import { derniereDate } from './calendrier.js';
import { projetsActifs, proximite, vacancesModifiables } from './contextes.js';
import { LOT_TACHES_MAX, PRODUIT_PARAMS } from './niveaux.js';
import { archiverCase, creerCase, renommerCase } from './notion-taches.js';
import { Refus, refuser } from './refus.js';
import { jourExplicite } from './signaux.js';

export const SEUIL_CERTITUDE = 0.7;
export const MAX_SUPPRESSIONS = 3;

const raccourci = (s, n = 60) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));
const dateCourte = (d) => {
  const [a, m, j] = d.split('-').map(Number);
  return new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
    .format(new Date(Date.UTC(a, m - 1, j)));
};
const quand = (e) => `${dateCourte(e.date)}${e.debut ? ` ${libelleHeure(e.debut)}` : ''}`;
const ligne = (db, table, id) => db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
const resultat = (libelle, etapes, extra = {}) => ({ libelle, inverse: { etapes }, ...extra });

/** Dernière chance de ne pas écrire n'importe quelle date : elle doit se trouver dans la table donnée au modèle. */
function dansCalendrier(ctx, d) {
  if (d === undefined || d === null) return d;
  if (d < ctx.m.date || d > derniereDate(ctx.calendrier)) refuser('date hors du calendrier fourni (60 jours)');
  return d;
}

// ------------------------------------------------------------------ Tâches

/** Id du titre du projet dans la page Notion (null si le projet n'y est pas encore). */
const notionDuProjet = (db, projetId) => (projetId ? db.prepare('SELECT notion_id FROM projets WHERE id = ?').get(projetId)?.notion_id ?? null : null);

async function creerTacheOp(ctx, p) {
  const { db } = ctx;
  const projetId = p.projet_id ?? null;
  if (projetId && !db.prepare('SELECT 1 FROM projets WHERE id = ?').get(projetId)) refuser('projet inconnu');
  const echeance = dansCalendrier(ctx, p.echeance ?? null);
  const priorite = p.priorite ?? 'important';
  // Tâche d'un projet pas encore dans Notion (créé à l'instant) : on ne l'écrit pas case par case, l'envoi groupé de l'appli
  // (app.pousserNotion, voir envoi-notion.js) place le titre du projet puis ses cases.
  const viaEnvoi = !!projetId && !notionDuProjet(db, projetId);
  let blocId = null;
  if (ctx.notion && !viaEnvoi) blocId = await creerCase(ctx.notion, { titre: p.titre, priorite, projetNotionId: notionDuProjet(db, projetId) });
  let tache;
  try {
    tache = transaction(db, () => {
      if (blocId) {
        // La synchro a pu lire la case avant nous : on complète sa ligne au lieu d'en créer une seconde.
        const existante = db.prepare('SELECT id FROM taches WHERE notion_id = ?').get(blocId);
        if (existante) {
          majPartielle(db, 'taches', existante.id, { titre: p.titre, priorite, projet_id: projetId, echeance });
          return lireTache(db, existante.id);
        }
      }
      const t = creerTache(db, { titre: p.titre, priorite, projet_id: projetId, echeance, origine: blocId ? 'notion' : 'agents' });
      if (blocId) db.prepare('UPDATE taches SET notion_id = ? WHERE id = ?').run(blocId, t.id);
      return lireTache(db, t.id);
    });
  } catch (e) {
    if (blocId) await archiverCase(ctx.notion, blocId).catch(() => {});
    throw e;
  }
  // Sans bloc écrit tout de suite : si l'envoi groupé l'a posté entre-temps, l'annulation met son bloc en file d'archivage (`archiver`).
  const etapes = [
    ...(blocId ? [{ cible: 'notion', op: 'archiver', id: blocId, archive: true }] : []),
    { cible: 'local', op: 'supprimer', table: 'taches', id: tache.id, ...(blocId ? {} : { archiver: true }) },
  ];
  return resultat(`Tâche ajoutée : ${raccourci(tache.titre)}${blocId ? ' (Notion)' : ''}`, etapes,
    { notion_id: blocId, notion: !blocId, apres: ligne(db, 'taches', tache.id) });
}

/** Clé de comparaison d'un titre : sans casse, accents ni ponctuation (les chiffres comptent : « jour 1 » ≠ « jour 2 »). */
const cleTitre = (t) => String(t ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter(Boolean).join(' ');

/** Tâches d'un lot : { titre, priorite, echeance } sans titre vide ni doublon dans le lot. */
function elementsLot(items, { priorite = null, echeance = null } = {}) {
  const vus = new Set();
  const res = [];
  for (const it of items ?? []) {
    const cle = cleTitre(it.titre);
    if (!cle || vus.has(cle)) continue;
    vus.add(cle);
    res.push({ titre: it.titre, priorite: it.priorite ?? priorite ?? 'important', echeance: it.echeance ?? echeance });
  }
  return res.slice(0, LOT_TACHES_MAX);
}

/** Crée les tâches d'un lot, une action journalisée chacune (même projet). Un refus d'une tâche n'arrête pas les autres. */
async function creerLot(ctx, elements, projetId, aide) {
  const resultats = [];
  for (const el of elements) {
    try {
      resultats.push(await creerTacheOp(ctx, { ...el, projet_id: projetId }));
    } catch (e) {
      aide.ignorer(e instanceof Refus || e instanceof ErreurHttp ? e.message : 'action impossible');
    }
  }
  return resultats;
}

/**
 * Tâches ouvertes qui ont le même titre (casse, accents, ponctuation près) ; avec `projet`, aussi celles dont tous les mots
 * figurent dans le titre du projet (la tâche « Vlog » pour le projet « Vlog été »).
 */
const doublonsTaches = (db, titre, { projet = false } = {}) => db.prepare('SELECT id, titre FROM taches WHERE fait = 0').all()
  .filter((t) => cleTitre(t.titre) === cleTitre(titre) || (projet && proximite(t.titre, titre) >= 0.99));

/** « taches.creer » : une tâche ou un lot (« taches »), projet et priorité communs. Les doublons sont signalés, jamais modifiés. */
async function creerTachesOp(ctx, p, aide) {
  const lot = p.taches?.length ? p.taches : (p.titre ? [{ titre: p.titre, priorite: p.priorite, echeance: p.echeance }] : []);
  const elements = elementsLot(lot, { priorite: p.priorite ?? null, echeance: p.echeance ?? null });
  if (!elements.length) refuser('aucune tâche à créer');
  const doubles = elements.flatMap((el) => doublonsTaches(ctx.db, el.titre).map((t) => t.titre));
  if (doubles.length) aide.noter(`Déjà dans tes tâches : ${[...new Set(doubles)].map((t) => `« ${raccourci(t, 40)} »`).join(', ')}. Je les ai ajoutées quand même, sans toucher aux anciennes.`);
  return creerLot(ctx, elements, p.projet_id ?? null, aide);
}

async function changerEtatTache(ctx, id, terminer) {
  const { db } = ctx;
  const avant = ligne(db, 'taches', id);
  if (!avant) refuser('tâche introuvable');
  const t = lireTache(db, id);
  if (t.fait === terminer) refuser(terminer ? 'déjà terminée' : 'pas terminée');
  const notion = majTache(db, t, {}, terminer);
  return resultat(`Tâche ${terminer ? 'terminée' : 'rouverte'} : ${raccourci(t.titre)}`,
    [{ cible: 'local', op: 'ecrire', table: 'taches', id, ligne: avant }],
    { notion, notion_id: avant.notion_id, avant, apres: ligne(db, 'taches', id) });
}

async function modifierTacheOp(ctx, id, p) {
  const { db } = ctx;
  const avant = ligne(db, 'taches', id);
  if (!avant) refuser('tâche introuvable');
  const champs = {
    titre: p.titre,
    priorite: p.priorite,
    echeance: p.echeance === undefined ? undefined : dansCalendrier(ctx, p.echeance),
  };
  for (const k of Object.keys(champs)) if (champs[k] === undefined || champs[k] === (avant[k] ?? undefined) || (champs[k] === null && avant[k] == null)) delete champs[k];
  if (!Object.keys(champs).length) refuser('rien à modifier');

  const etapes = [];
  if (avant.notion_id && (champs.titre !== undefined || champs.priorite !== undefined)) {
    if (!ctx.notion) refuser('Notion n’est pas configuré : la case ne peut pas être modifiée');
    if (champs.priorite !== undefined) {
      const nid = await creerCase(ctx.notion, { titre: champs.titre ?? avant.titre, priorite: champs.priorite, fait: !!avant.fait, projetNotionId: notionDuProjet(db, avant.projet_id) });
      await archiverCase(ctx.notion, avant.notion_id, true);
      champs.notion_id = nid;
      etapes.push({ cible: 'notion', op: 'archiver', id: nid, archive: true }, { cible: 'notion', op: 'archiver', id: avant.notion_id, archive: false });
    } else {
      await renommerCase(ctx.notion, avant.notion_id, champs.titre);
      etapes.push({ cible: 'notion', op: 'titre', id: avant.notion_id, titre: avant.titre });
    }
  }
  majTache(db, lireTache(db, id), champs, undefined);
  etapes.push({ cible: 'local', op: 'ecrire', table: 'taches', id, ligne: avant });
  return resultat(`Tâche modifiée : ${raccourci(champs.titre ?? avant.titre)}`, etapes,
    { notion_id: avant.notion_id, avant, apres: ligne(db, 'taches', id) });
}

async function supprimerTacheOp(ctx, id) {
  const { db } = ctx;
  const avant = ligne(db, 'taches', id);
  if (!avant) refuser('tâche introuvable');
  const etapes = [];
  if (avant.notion_id) {
    if (!ctx.notion) refuser('Notion n’est pas configuré : la case ne peut pas être supprimée');
    await archiverCase(ctx.notion, avant.notion_id, true);
    etapes.push({ cible: 'notion', op: 'archiver', id: avant.notion_id, archive: false });
  }
  supprimerTache(db, lireTache(db, id), { forcer: true });
  etapes.push({ cible: 'local', op: 'ecrire', table: 'taches', id, ligne: avant });
  return resultat(`Tâche supprimée : ${raccourci(avant.titre)}${avant.notion_id ? ' (Notion)' : ''}`, etapes,
    { notion_id: avant.notion_id, avant });
}

// ------------------------------------------------------------------ Projets

/** Crée un projet puis ses tâches (« taches »), liées à lui. Même chemin que l'appli : local, puis envoi groupé dans Notion. */
async function creerProjetOp(ctx, p, aide) {
  const { db } = ctx;
  const echeance = dansCalendrier(ctx, p.echeance ?? null);
  const doubles = doublonsTaches(db, p.titre, { projet: true });
  const projet = creerProjet(db, {
    titre: p.titre, priorite: p.priorite ?? 'important', description: p.description ?? null, echeance, prochaine_action: p.prochaine_action ?? null,
  });
  const resultats = [resultat(`Projet ajouté : ${raccourci(projet.titre)}`,
    [{ cible: 'local', op: 'supprimer', table: 'projets', id: projet.id, archiver: true }],
    { notion: true, apres: ligne(db, 'projets', projet.id) })];
  // Les tâches suivent le projet dans le journal : l'annulation les retire d'abord, puis le projet.
  const taches = await creerLot(ctx, elementsLot(p.taches, { priorite: p.priorite ?? null }), projet.id, aide);
  resultats.push(...taches.map((t) => ({ ...t, type: 'creer_tache', domaine: 'taches' })));
  if (doubles.length) {
    aide.noter(`${doubles.length > 1 ? 'Des tâches existent' : 'Une tâche existe'} déjà (${[...new Set(doubles.map((t) => `« ${raccourci(t.titre, 40)} »`))].join(', ')}) : je n'y ai pas touché.`);
  }
  return resultats;
}

async function modifierProjetOp(ctx, id, p) {
  const { db } = ctx;
  const avant = ligne(db, 'projets', id);
  if (!avant) refuser('projet introuvable');
  const champs = {
    titre: p.titre, description: p.description, priorite: p.priorite, prochaine_action: p.prochaine_action,
    echeance: p.echeance === undefined ? undefined : dansCalendrier(ctx, p.echeance),
  };
  for (const k of Object.keys(champs)) if (champs[k] === undefined || champs[k] === (avant[k] ?? undefined) || (champs[k] === null && avant[k] == null)) delete champs[k];
  if (!Object.keys(champs).length) refuser('rien à modifier');
  // Titre, priorité (couleur) ou échéance changés : le titre du projet dans Notion est à mettre à jour (comme PATCH /api/projets).
  const maj = !!avant.notion_id && ['titre', 'priorite', 'echeance'].some((k) => champs[k] !== undefined);
  majPartielle(db, 'projets', id, { ...champs, maj_le: iso(), ...(maj ? { notion_a_maj: 1 } : {}) });
  return resultat(`Projet modifié : ${raccourci(champs.titre ?? avant.titre)}`,
    [{ cible: 'local', op: 'ecrire', table: 'projets', id, ligne: avant }],
    { notion: maj || !avant.notion_id, notion_id: avant.notion_id, avant, apres: ligne(db, 'projets', id) });
}

async function terminerProjetOp(ctx, id) {
  const { db } = ctx;
  const avant = ligne(db, 'projets', id);
  if (!avant) refuser('projet introuvable');
  if (avant.statut === 'termine') refuser('déjà terminé');
  majPartielle(db, 'projets', id, { statut: 'termine', maj_le: iso() });
  return resultat(`Projet terminé : ${raccourci(avant.titre)}`, [{ cible: 'local', op: 'ecrire', table: 'projets', id, ligne: avant }],
    { avant, apres: ligne(db, 'projets', id) });
}

// ------------------------------------------------------------------ Agenda

async function creerEvenementOp(ctx, p) {
  const e = await ctx.agenda.creer({
    titre: p.titre, date: dansCalendrier(ctx, p.date), debut: p.debut ?? null, fin: p.fin ?? null,
    toute_journee: p.toute_journee ?? undefined, lieu: p.lieu ?? null,
  });
  const suffixe = ctx.agenda.id === 'google' ? (e.pas_encore_dans_google ? ' (pas encore dans Google)' : ' (Google)') : '';
  return resultat(`Événement ajouté : ${raccourci(e.titre)} → ${quand(e)}${suffixe}`,
    [{ cible: 'agenda', fournisseur: ctx.agenda.id, op: 'retirer', id: e.id }],
    { fournisseur: ctx.agenda.id, apres: await ctx.agenda.instantane(e.id) });
}

async function deplacerEvenementOp(ctx, id, p) {
  const avant = await ctx.agenda.instantane(id);
  if (!avant) refuser('événement introuvable');
  const champs = { date: dansCalendrier(ctx, p.date ?? undefined), debut: p.debut ?? undefined, fin: p.fin ?? undefined };
  if (!champs.date && !champs.debut && !champs.fin) refuser('rien à déplacer');
  const e = await ctx.agenda.deplacer(id, champs);
  return resultat(`Événement déplacé : ${raccourci(e.titre)} → ${quand(e)}`,
    [{ cible: 'agenda', fournisseur: ctx.agenda.id, op: 'restaurer', ligne: avant }],
    { fournisseur: ctx.agenda.id, avant, apres: await ctx.agenda.instantane(id) });
}

async function modifierEvenementOp(ctx, id, p) {
  const avant = await ctx.agenda.instantane(id);
  if (!avant) refuser('événement introuvable');
  if (p.titre === undefined && p.lieu === undefined) refuser('rien à modifier');
  const e = await ctx.agenda.modifier(id, { titre: p.titre, lieu: p.lieu });
  return resultat(`Événement modifié : ${raccourci(e.titre)}`,
    [{ cible: 'agenda', fournisseur: ctx.agenda.id, op: 'restaurer', ligne: avant }],
    { fournisseur: ctx.agenda.id, avant, apres: await ctx.agenda.instantane(id) });
}

async function supprimerEvenementOp(ctx, id) {
  const avant = await ctx.agenda.supprimer(id);
  return resultat(`Événement supprimé : ${raccourci(avant.titre)}`,
    [{ cible: 'agenda', fournisseur: ctx.agenda.id, op: 'restaurer', ligne: avant }],
    { fournisseur: ctx.agenda.id, avant });
}

// ------------------------------------------------------------------ Vacances

async function ajouterVacancesOp(ctx, p) {
  const debut = dansCalendrier(ctx, p.debut);
  const fin = dansCalendrier(ctx, p.fin);
  const chevauchent = ctx.db.prepare('SELECT * FROM vacances WHERE debut <= ? AND fin >= ? ORDER BY debut').all(fin, debut);
  if (chevauchent.some((v) => v.debut <= debut && v.fin >= fin)) refuser('déjà en vacances à ces dates');
  const fusionnables = chevauchent.filter(vacancesModifiables);
  if (fusionnables.length) {
    // Chevauchement : on prolonge la période existante (les autres périodes touchées sont absorbées) ; l'annulation les remet telles quelles.
    const [garde, ...absorbees] = fusionnables;
    const nouveau = { debut: [debut, ...fusionnables.map((v) => v.debut)].sort()[0], fin: [fin, ...fusionnables.map((v) => v.fin)].sort().reverse()[0] };
    const libelle = garde.libelle && garde.libelle !== 'Vacances' ? garde.libelle : (p.libelle ?? garde.libelle);
    transaction(ctx.db, () => {
      ctx.db.prepare('UPDATE vacances SET debut = ?, fin = ?, libelle = ? WHERE id = ?').run(nouveau.debut, nouveau.fin, libelle, garde.id);
      for (const v of absorbees) ctx.db.prepare('DELETE FROM vacances WHERE id = ?').run(v.id);
    });
    return resultat(`Vacances prolongées : du ${dateCourte(nouveau.debut)} au ${dateCourte(nouveau.fin)}`,
      fusionnables.map((v) => ({ cible: 'local', op: 'ecrire', table: 'vacances', id: v.id, ligne: v })).reverse(),
      { avant: fusionnables, apres: ligne(ctx.db, 'vacances', garde.id) });
  }
  const x = ajouterVacances(ctx.db, { debut, fin, libelle: p.libelle ?? undefined });
  const plage = debut === fin ? `le ${dateCourte(debut)}` : `du ${dateCourte(debut)} au ${dateCourte(fin)}`;
  const nom = x.libelle === 'Vacances' ? '' : ` (${raccourci(x.libelle, 40)})`;
  return resultat(`Vacances ajoutées : ${plage}${nom}`, [{ cible: 'local', op: 'supprimer', table: 'vacances', id: x.id }], { apres: x });
}

async function supprimerVacancesOp(ctx, id) {
  const avant = ligne(ctx.db, 'vacances', id);
  if (!avant) refuser('période introuvable');
  if (!vacancesModifiables(avant)) refuser('vacances venant de Notion : à retirer dans Notion');
  ctx.db.prepare('DELETE FROM vacances WHERE id = ?').run(id);
  const plage = avant.debut === avant.fin ? `le ${dateCourte(avant.debut)}` : `du ${dateCourte(avant.debut)} au ${dateCourte(avant.fin)}`;
  return resultat(`Vacances supprimées : ${plage}`, [{ cible: 'local', op: 'ecrire', table: 'vacances', id, ligne: avant }], { avant });
}

// ------------------------------------------------------------------ Orchestration d'une demande

const TYPE = (domaine, op) => `${op}_${{ agenda: 'evenement', taches: 'tache', projets: 'projet', vacances: 'vacances' }[domaine]}`;

/** Opération × cible unique (ou création sans cible). Une opération renvoie un résultat ou une liste de résultats (lot de tâches). `aide` : { ignorer, noter }. */
function executeur(domaine, op) {
  const table = {
    'agenda.creer': (ctx, _id, p) => creerEvenementOp(ctx, p),
    'agenda.deplacer': (ctx, id, p) => deplacerEvenementOp(ctx, id, p),
    'agenda.modifier': (ctx, id, p) => modifierEvenementOp(ctx, id, p),
    'agenda.supprimer': (ctx, id) => supprimerEvenementOp(ctx, id),
    'taches.creer': (ctx, _id, p, aide) => creerTachesOp(ctx, p, aide),
    'taches.terminer': (ctx, id) => changerEtatTache(ctx, id, true),
    'taches.rouvrir': (ctx, id) => changerEtatTache(ctx, id, false),
    'taches.modifier': (ctx, id, p) => modifierTacheOp(ctx, id, p),
    'taches.supprimer': (ctx, id) => supprimerTacheOp(ctx, id),
    'projets.creer': (ctx, _id, p, aide) => creerProjetOp(ctx, p, aide),
    'projets.modifier': (ctx, id, p) => modifierProjetOp(ctx, id, p),
    'projets.terminer': (ctx, id) => terminerProjetOp(ctx, id),
    'vacances.ajouter': (ctx, _id, p) => ajouterVacancesOp(ctx, p),
    'vacances.supprimer': (ctx, id) => supprimerVacancesOp(ctx, id),
  };
  return table[`${domaine}.${op}`];
}

/** Données complètes des cibles, relues au moment du niveau 2 (les demandes précédentes ont pu les changer). */
async function enregistrements(ctx, domaine, ids) {
  if (domaine === 'agenda') return (await Promise.all(ids.map((id) => ctx.agenda.lire(id)))).filter(Boolean);
  if (domaine === 'taches') return ids.map((id) => lireTache(ctx.db, id)).filter(Boolean);
  if (domaine === 'projets') return ids.map((id) => lireProjet(ctx.db, id)).filter(Boolean);
  return [];
}

/** Nettoie les paramètres de niveau 2 : les null deviennent « non précisé », sauf ceux qui effacent un champ. */
function nettoyerParams(domaine, op, p) {
  const sortie = { ...p };
  // Éléments d'un lot : leurs valeurs null (priorité, échéance) veulent dire « non précisé ».
  if (Array.isArray(sortie.taches)) sortie.taches = sortie.taches.map((t) => Object.fromEntries(Object.entries(t).filter(([, v]) => v !== null)));
  const effacables = new Set(domaine === 'agenda' && op === 'modifier' ? ['lieu'] : domaine === 'taches' && op === 'modifier' ? ['echeance']
    : domaine === 'projets' && op === 'modifier' ? ['description', 'echeance', 'prochaine_action'] : []);
  for (const [k, v] of Object.entries(sortie)) if (v === null && !effacables.has(k)) delete sortie[k];
  return sortie;
}

/**
 * Garde-fou « jour identifiable » : une création d'agenda dont le texte ne dit aucun jour (« après les cours », « ce soir »)
 * ne vaut que pour aujourd'hui et pour un début encore à venir ; sinon le modèle a deviné un jour : rien n'est créé.
 */
function jourIdentifiable(ctx, demande, p) {
  if (jourExplicite(demande)) return true;
  if (p.date !== ctx.m.date) return false;
  return !p.debut || p.debut > ctx.m.heure;
}

/**
 * Traite une demande dont le niveau 1 a rendu `decision` (`decision.escalade` : le niveau 1 a déjà été refait avec le modèle d'escalade).
 * `ctx` : { db, m, calendrier, plages, notion, agenda } ; `connus` : ids présentés au modèle ; `niveaux` : fonctions des niveaux.
 * → { actions: [résultat + type + domaine], ignorees: [{ type, domaine, raison }], phrase, escalade }. Ne lève pas pour un refus.
 */
export async function traiterDemande({ ctx, niveaux, domaine, demande, decision, connus }) {
  const actions = [];
  const ignorees = [];
  const { operation } = decision;
  const notes = []; // phrases du code (doublons), avant celle du modèle
  let escalade = !!decision.escalade;
  const phraseModele = decision.phrase ?? null;
  const type = operation === 'aucune' ? 'aucune' : TYPE(domaine, operation);
  const ignorer = (raison, t = type) => ignorees.push({ type: t, domaine, raison });
  const sortie = (phrase) => ({ actions, ignorees, phrase: phrase ?? null, escalade });
  const phrase = () => [...notes, phraseModele].filter(Boolean).join(' ') || null;

  if (operation === 'aucune') return sortie(phraseModele);
  const creation = ['creer', 'ajouter'].includes(operation);
  if (decision.certitude < SEUIL_CERTITUDE) {
    // Pour une création, la phrase du modèle (« je le crée ») serait fausse : on la remplace par une raison claire.
    if (creation) {
      ignorer('Pas sûr de la date : rien créé');
      return sortie(null);
    }
    ignorer('pas sûr');
    return sortie(phraseModele);
  }

  let cibles = [...new Set(creation ? [] : decision.cibles)];
  if (!creation) {
    if (!cibles.length) { ignorer('aucune cible trouvée'); return sortie(phraseModele); }
    const inconnues = cibles.filter((id) => !connus.has(id));
    for (const id of inconnues) ignorer(`id inconnu (${raccourci(id, 20)})`);
    cibles = cibles.filter((id) => connus.has(id));
    if (!cibles.length) return sortie(phraseModele);
    if (operation === 'supprimer' && cibles.length > MAX_SUPPRESSIONS) {
      ignorer(`trop de suppressions d’un coup (${cibles.length}, maximum ${MAX_SUPPRESSIONS})`);
      return sortie(phraseModele);
    }
    if (domaine === 'agenda') {
      if (['deplacer', 'modifier'].includes(operation) && cibles.length !== 1) {
        ignorer('plusieurs événements visés, un seul attendu');
        return sortie(phraseModele);
      }
      const externes = [];
      for (const id of cibles) if ((await ctx.agenda.lire(id))?.modifiable === false) externes.push(id);
      for (const _ of externes) ignorer('événement d’un agenda externe (non modifiable)');
      cibles = cibles.filter((id) => !externes.includes(id));
      if (!cibles.length) return sortie(phraseModele);
    }
    if (['modifier', 'terminer'].includes(operation) && domaine === 'projets' && cibles.length !== 1) {
      ignorer('plusieurs projets visés, un seul attendu');
      return sortie(phraseModele);
    }
  }

  // Niveau 2 : paramètres exacts, avec les seuls enregistrements visés, la table du calendrier et les plages fixes.
  // Premier essai avec le modèle de base ; réponse invalide ou délai dépassé → même niveau avec le modèle d'escalade et un contexte enrichi.
  let params = {};
  if (PRODUIT_PARAMS(domaine, operation)) {
    try {
      const entrees = (enrichi) => ({
        cibles: enregistrementsCibles, demande, calendrier: ctx.calendrier, maintenantTexte: ctx.m.texte, projets: projetsActifs(ctx.db), plages: ctx.plages,
        ...(enrichi && domaine === 'taches' && operation === 'creer'
          ? { ouvertes: ctx.db.prepare('SELECT id, titre, projet_id FROM taches WHERE fait = 0 ORDER BY ordre, cree_le').all() } : {}),
      });
      const enregistrementsCibles = await enregistrements(ctx, domaine, cibles);
      let brut;
      try {
        brut = escalade
          ? await niveaux.parametrer(domaine, operation, entrees(true), { enrichi: true })
          : await niveaux.parametrer(domaine, operation, entrees(false));
      } catch (e) {
        if (escalade) throw e;
        escalade = true;
        brut = await niveaux.parametrer(domaine, operation, entrees(true), { enrichi: true });
      }
      params = nettoyerParams(domaine, operation, brut);
    } catch (e) {
      ignorer(`paramètres illisibles (${raccourci(e.message, 80)})`);
      return sortie(phraseModele);
    }
    if (domaine === 'taches' && operation === 'modifier' && cibles.length > 1) delete params.titre;
    if (domaine === 'agenda' && operation === 'creer' && !jourIdentifiable(ctx, demande, params)) {
      ignorer('Pas sûr de la date : rien créé');
      return sortie(null);
    }
  }

  const executer = executeur(domaine, operation);
  const aide = { ignorer, noter: (t) => notes.push(t) };
  for (const id of creation ? [null] : cibles) {
    try {
      const r = await executer(ctx, id, params, aide);
      for (const x of [r].flat()) actions.push({ type, domaine, ...x });
    } catch (e) {
      ignorer(e instanceof Refus || e instanceof ErreurHttp ? e.message : 'action impossible');
    }
  }
  return sortie(phrase());
}
