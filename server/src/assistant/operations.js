// Application des décisions : garde-fous du code (certitude, ids, cibles, dates), niveau 2 (paramètres), puis écriture.
// Chaque écriture renvoie son libellé et son inverse (liste d'étapes rejouées par l'annulation, voir annulation.js).
import { transaction } from '../db.js';
import { libelleHeure } from '../dates.js';
import { ErreurHttp } from '../router.js';
import {
  creerTache, lireTache, majPartielle, majTache, supprimerTache,
} from '../modeles.js';
import { ajouterVacances } from '../planning.js';
import { derniereDate } from './calendrier.js';
import { projetsActifs, vacancesModifiables } from './contextes.js';
import { PRODUIT_PARAMS } from './niveaux.js';
import { archiverCase, creerCase, renommerCase } from './notion-taches.js';
import { Refus, refuser } from './refus.js';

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
  let blocId = null;
  if (ctx.notion) blocId = await creerCase(ctx.notion, { titre: p.titre, priorite, projetNotionId: notionDuProjet(db, projetId) });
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
  const etapes = [
    ...(blocId ? [{ cible: 'notion', op: 'archiver', id: blocId, archive: true }] : []),
    { cible: 'local', op: 'supprimer', table: 'taches', id: tache.id },
  ];
  return resultat(`Tâche ajoutée : ${raccourci(tache.titre)}${blocId ? ' (Notion)' : ''}`, etapes,
    { notion_id: blocId, apres: ligne(db, 'taches', tache.id) });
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

const TYPE = (domaine, op) => (domaine === 'vacances' ? `${op}_vacances` : `${op}_${domaine === 'agenda' ? 'evenement' : 'tache'}`);

/** Opération × cible unique (ou création sans cible). */
function executeur(domaine, op) {
  const table = {
    'agenda.creer': (ctx, _id, p) => creerEvenementOp(ctx, p),
    'agenda.deplacer': (ctx, id, p) => deplacerEvenementOp(ctx, id, p),
    'agenda.modifier': (ctx, id, p) => modifierEvenementOp(ctx, id, p),
    'agenda.supprimer': (ctx, id) => supprimerEvenementOp(ctx, id),
    'taches.creer': (ctx, _id, p) => creerTacheOp(ctx, p),
    'taches.terminer': (ctx, id) => changerEtatTache(ctx, id, true),
    'taches.rouvrir': (ctx, id) => changerEtatTache(ctx, id, false),
    'taches.modifier': (ctx, id, p) => modifierTacheOp(ctx, id, p),
    'taches.supprimer': (ctx, id) => supprimerTacheOp(ctx, id),
    'vacances.ajouter': (ctx, _id, p) => ajouterVacancesOp(ctx, p),
    'vacances.supprimer': (ctx, id) => supprimerVacancesOp(ctx, id),
  };
  return table[`${domaine}.${op}`];
}

/** Données complètes des cibles, relues au moment du niveau 2 (les demandes précédentes ont pu les changer). */
async function enregistrements(ctx, domaine, ids) {
  if (domaine === 'agenda') return (await Promise.all(ids.map((id) => ctx.agenda.lire(id)))).filter(Boolean);
  if (domaine === 'taches') return ids.map((id) => lireTache(ctx.db, id)).filter(Boolean);
  return [];
}

/** Nettoie les paramètres de niveau 2 : les null deviennent « non précisé », sauf ceux qui effacent un champ. */
function nettoyerParams(domaine, op, p) {
  const sortie = { ...p };
  const effacables = new Set(domaine === 'agenda' && op === 'modifier' ? ['lieu'] : domaine === 'taches' && op === 'modifier' ? ['echeance'] : []);
  for (const [k, v] of Object.entries(sortie)) if (v === null && !effacables.has(k)) delete sortie[k];
  return sortie;
}

/**
 * Traite une demande dont le niveau 1 a rendu `decision`.
 * `ctx` : { db, m, calendrier, notion, agenda } ; `connus` : ids présentés au modèle ; `niveaux` : fonctions des niveaux.
 * → { actions: [résultat + type + domaine], ignorees: [{ type, domaine, raison }], phrase }. Ne lève pas pour un refus.
 */
export async function traiterDemande({ ctx, niveaux, domaine, demande, decision, connus }) {
  const actions = [];
  const ignorees = [];
  const { operation } = decision;
  const phrase = decision.phrase ?? null;
  const type = operation === 'aucune' ? 'aucune' : TYPE(domaine, operation);
  const ignorer = (raison, t = type) => ignorees.push({ type: t, domaine, raison });

  if (operation === 'aucune') return { actions, ignorees, phrase };
  const creation = ['creer', 'ajouter'].includes(operation);
  if (decision.certitude < SEUIL_CERTITUDE) {
    // Pour une création, la phrase du modèle (« je le crée ») serait fausse : on la remplace par une raison claire.
    if (creation) {
      ignorer('Pas sûr de la date : rien créé');
      return { actions, ignorees, phrase: null };
    }
    ignorer('pas sûr');
    return { actions, ignorees, phrase };
  }

  let cibles = [...new Set(creation ? [] : decision.cibles)];
  if (!creation) {
    if (!cibles.length) { ignorer('aucune cible trouvée'); return { actions, ignorees, phrase }; }
    const inconnues = cibles.filter((id) => !connus.has(id));
    for (const id of inconnues) ignorer(`id inconnu (${raccourci(id, 20)})`);
    cibles = cibles.filter((id) => connus.has(id));
    if (!cibles.length) return { actions, ignorees, phrase };
    if (operation === 'supprimer' && cibles.length > MAX_SUPPRESSIONS) {
      ignorer(`trop de suppressions d’un coup (${cibles.length}, maximum ${MAX_SUPPRESSIONS})`);
      return { actions, ignorees, phrase };
    }
    if (domaine === 'agenda') {
      if (['deplacer', 'modifier'].includes(operation) && cibles.length !== 1) {
        ignorer('plusieurs événements visés, un seul attendu');
        return { actions, ignorees, phrase };
      }
      const externes = [];
      for (const id of cibles) if ((await ctx.agenda.lire(id))?.modifiable === false) externes.push(id);
      for (const _ of externes) ignorer('événement d’un agenda externe (non modifiable)');
      cibles = cibles.filter((id) => !externes.includes(id));
      if (!cibles.length) return { actions, ignorees, phrase };
    }
  }

  // Niveau 2 : paramètres exacts, avec les seuls enregistrements visés et la table du calendrier.
  let params = {};
  if (PRODUIT_PARAMS(domaine, operation)) {
    try {
      params = nettoyerParams(domaine, operation, await niveaux.parametrer(domaine, operation, {
        cibles: await enregistrements(ctx, domaine, cibles), demande, calendrier: ctx.calendrier, maintenantTexte: ctx.m.texte, projets: projetsActifs(ctx.db),
      }));
    } catch (e) {
      ignorer(`paramètres illisibles (${raccourci(e.message, 80)})`);
      return { actions, ignorees, phrase };
    }
    if (domaine === 'taches' && operation === 'modifier' && cibles.length > 1) delete params.titre;
  }

  const executer = executeur(domaine, operation);
  for (const id of creation ? [null] : cibles) {
    try {
      const r = await executer(ctx, id, params);
      actions.push({ ...r, type, domaine });
    } catch (e) {
      ignorer(e instanceof Refus || e instanceof ErreurHttp ? e.message : 'action impossible');
    }
  }
  return { actions, ignorees, phrase };
}
