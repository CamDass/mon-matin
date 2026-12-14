// Accès aux données et mise en forme selon le contrat (docs/API.md).
import { nouvelId, transaction } from './db.js';
import { ajouterJours, iso } from './dates.js';
import { ErreurHttp } from './router.js';

export const ORDRE_PRIORITE = { critique: 0, important: 1, rappel: 2 };

// ---------------------------------------------------------------- Tâches

export function tacheSortie(l) {
  return {
    id: l.id,
    titre: l.titre,
    priorite: l.priorite,
    fait: !!l.fait,
    fait_le: l.fait_le ?? null,
    projet_id: l.projet_id ?? null,
    echeance: l.echeance ?? null,
    duree_min: l.duree_min ?? null,
    note: l.note ?? null,
    origine: l.origine,
    cree_le: l.cree_le,
    ordre: l.ordre,
  };
}

const TRI_TACHES = `ORDER BY fait ASC, ordre ASC, cree_le ASC`;

export function listerTaches(db, { projet, fait } = {}) {
  const conditions = [];
  const valeurs = [];
  if (projet === 'aucun') conditions.push('projet_id IS NULL');
  else if (projet) { conditions.push('projet_id = ?'); valeurs.push(projet); }
  if (fait !== undefined) { conditions.push('fait = ?'); valeurs.push(fait ? 1 : 0); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return db.prepare(`SELECT * FROM taches ${where} ${TRI_TACHES}`).all(...valeurs).map(tacheSortie);
}

export function lireTache(db, id) {
  const l = db.prepare('SELECT * FROM taches WHERE id = ?').get(id);
  return l ? tacheSortie(l) : null;
}

export function creerTache(db, { titre, priorite = 'important', projet_id = null, echeance = null, duree_min = null, note = null,
  origine = 'appli', fait = false, fait_le = null, cree_le = iso() }) {
  const id = nouvelId('tch');
  const ordre = (db.prepare('SELECT MAX(ordre) AS m FROM taches').get().m ?? 0) + 1;
  db.prepare(`INSERT INTO taches (id, titre, priorite, fait, fait_le, projet_id, echeance, duree_min, note, origine, cree_le, ordre)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, titre, priorite, fait ? 1 : 0, fait ? (fait_le ?? cree_le) : null, projet_id, echeance, duree_min, note, origine, cree_le, ordre);
  if (projet_id) toucherProjet(db, projet_id);
  return lireTache(db, id);
}

/** Construit un UPDATE à partir des champs définis (les `undefined` sont ignorés). */
export function majPartielle(db, table, id, champs) {
  const cles = Object.keys(champs).filter((k) => champs[k] !== undefined);
  if (!cles.length) return;
  db.prepare(`UPDATE ${table} SET ${cles.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
    .run(...cles.map((k) => champs[k]), id);
}

/**
 * Met à jour une tâche (`avant` = sa version actuelle). `fait` (booléen ou undefined) règle fait / fait_le ;
 * une case liée à Notion dont l'état change est marquée « à pousser », une case écrite par l'appli dont le titre, la priorité
 * ou l'échéance changent « à mettre à jour ». Renvoie vrai si l'une l'est : l'appelant lance alors app.pousserNotion().
 */
export function majTache(db, avant, champs, fait) {
  const c = { ...champs };
  if (fait !== undefined) {
    c.fait = fait ? 1 : 0;
    c.fait_le = fait ? (avant.fait ? avant.fait_le : iso()) : null;
    const notionId = db.prepare('SELECT notion_id FROM taches WHERE id = ?').get(avant.id)?.notion_id ?? null;
    if (notionId && fait !== avant.fait) c.notion_a_pousser = 1;
  }
  // Case écrite par l'appli (origine ≠ notion) : titre, priorité (couleur) ou échéance modifiés → bloc à mettre à jour.
  const lien = db.prepare('SELECT notion_id, origine FROM taches WHERE id = ?').get(avant.id);
  if (lien?.notion_id && lien.origine !== 'notion' && ['titre', 'priorite', 'echeance'].some((k) => c[k] !== undefined && c[k] !== avant[k])) c.notion_a_maj = 1;
  transaction(db, () => {
    majPartielle(db, 'taches', avant.id, c);
    for (const p of new Set([avant.projet_id, c.projet_id].filter(Boolean))) toucherProjet(db, p);
  });
  return !!(c.notion_a_pousser || c.notion_a_maj);
}

/**
 * Supprime une tâche ; par défaut une case Notion ne se supprime que dans Notion (409).
 * `forcer` : l'appelant a déjà archivé la case dans Notion (assistant des notes) et ne retire que la ligne locale.
 * Une tâche écrite par l'appli et liée à Notion met son bloc en file d'archivage. Renvoie vrai dans ce cas (l'appelant lance app.pousserNotion()).
 */
export function supprimerTache(db, t, { forcer = false } = {}) {
  if (t.origine === 'notion' && !forcer) throw new ErreurHttp(409, 'cette tâche vient de ta page Notion « objectif » : supprime-la dans Notion');
  const nid = forcer ? null : db.prepare('SELECT notion_id FROM taches WHERE id = ?').get(t.id)?.notion_id ?? null;
  transaction(db, () => {
    if (nid) db.prepare('INSERT OR IGNORE INTO notion_a_archiver (notion_id) VALUES (?)').run(nid);
    db.prepare('DELETE FROM taches WHERE id = ?').run(t.id);
  });
  if (t.projet_id) toucherProjet(db, t.projet_id);
  return !!nid;
}

/** Supprime un projet et ses tâches ; les blocs Notion liés (titre, cases) sont mis en file d'archivage. Renvoie vrai s'il y en a. */
export function supprimerProjet(db, id) {
  return transaction(db, () => {
    const liens = [
      db.prepare('SELECT notion_id FROM projets WHERE id = ?').get(id)?.notion_id,
      ...db.prepare('SELECT notion_id FROM taches WHERE projet_id = ?').all(id).map((l) => l.notion_id),
    ].filter(Boolean);
    for (const nid of liens) db.prepare('INSERT OR IGNORE INTO notion_a_archiver (notion_id) VALUES (?)').run(nid);
    db.prepare('DELETE FROM taches WHERE projet_id = ?').run(id);
    db.prepare('DELETE FROM projets WHERE id = ?').run(id);
    return liens.length > 0;
  });
}

/** Tâches du jour : non faites, critiques puis importantes, échéance la plus proche d'abord (5 max). */
export function tachesDuJour(db) {
  return db.prepare(`SELECT * FROM taches WHERE fait = 0 AND priorite IN ('critique', 'important')
    ORDER BY CASE priorite WHEN 'critique' THEN 0 ELSE 1 END, echeance IS NULL, echeance, ordre, cree_le LIMIT 5`)
    .all().map(tacheSortie);
}

// ---------------------------------------------------------------- Projets

export function toucherProjet(db, id, quand = iso()) {
  db.prepare('UPDATE projets SET maj_le = ? WHERE id = ?').run(quand, id);
}

const SELECT_PROJET = `SELECT p.*,
  (SELECT COUNT(*) FROM taches t WHERE t.projet_id = p.id) AS nb_taches,
  (SELECT COUNT(*) FROM taches t WHERE t.projet_id = p.id AND t.fait = 1) AS nb_faites
  FROM projets p`;

export function projetSortie(l) {
  const avancement = l.nb_taches > 0
    ? Math.round((100 * l.nb_faites) / l.nb_taches)
    : (l.avancement_manuel ?? 0);
  return {
    id: l.id,
    titre: l.titre,
    description: l.description ?? null,
    priorite: l.priorite,
    statut: l.statut,
    echeance: l.echeance ?? null,
    prochaine_action: l.prochaine_action ?? null,
    avancement_manuel: l.avancement_manuel ?? null,
    avancement,
    nb_taches: l.nb_taches,
    nb_faites: l.nb_faites,
    cree_le: l.cree_le,
    maj_le: l.maj_le,
  };
}

/** Projets : non terminés d'abord, puis priorité, puis échéance (sans échéance en dernier). */
export function listerProjets(db, { statut } = {}) {
  const lignes = statut
    ? db.prepare(`${SELECT_PROJET} WHERE p.statut = ?`).all(statut)
    : db.prepare(SELECT_PROJET).all();
  return lignes.map(projetSortie).sort((a, b) =>
    (a.statut === 'termine') - (b.statut === 'termine')
    || ORDRE_PRIORITE[a.priorite] - ORDRE_PRIORITE[b.priorite]
    || (a.echeance === null) - (b.echeance === null)
    || (a.echeance ?? '').localeCompare(b.echeance ?? '')
    || a.cree_le.localeCompare(b.cree_le));
}

export function lireProjet(db, id) {
  const l = db.prepare(`${SELECT_PROJET} WHERE p.id = ?`).get(id);
  return l ? projetSortie(l) : null;
}

export function creerProjet(db, { titre, description = null, priorite = 'important', statut = 'a_demarrer', echeance = null,
  prochaine_action = null, avancement_manuel = null, cree_le = iso() }) {
  const id = nouvelId('prj');
  db.prepare(`INSERT INTO projets (id, titre, description, priorite, statut, echeance, prochaine_action, avancement_manuel, cree_le, maj_le)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, titre, description, priorite, statut, echeance, prochaine_action, avancement_manuel, cree_le, cree_le);
  return lireProjet(db, id);
}

// ---------------------------------------------------------------- Idées

export function ideeSortie(l) {
  let tags = [];
  try { tags = JSON.parse(l.tags); } catch { /* tags corrompus : liste vide */ }
  return {
    id: l.id,
    texte: l.texte,
    tags,
    cree_le: l.cree_le,
    archivee: !!l.archivee,
    convertie_en: l.convertie_type ? { type: l.convertie_type, id: l.convertie_id } : null,
  };
}

export function lireIdee(db, id) {
  const l = db.prepare('SELECT * FROM idees WHERE id = ?').get(id);
  return l ? ideeSortie(l) : null;
}

export function listerIdees(db, { archivee } = {}) {
  const lignes = archivee === undefined
    ? db.prepare('SELECT * FROM idees ORDER BY cree_le DESC').all()
    : db.prepare('SELECT * FROM idees WHERE archivee = ? ORDER BY cree_le DESC').all(archivee ? 1 : 0);
  return lignes.map(ideeSortie);
}

export function creerIdee(db, { texte, tags = [], cree_le = iso(), archivee = false }) {
  const id = nouvelId('ide');
  db.prepare('INSERT INTO idees (id, texte, tags, cree_le, archivee) VALUES (?, ?, ?, ?, ?)')
    .run(id, texte, JSON.stringify(tags), cree_le, archivee ? 1 : 0);
  return lireIdee(db, id);
}

// ---------------------------------------------------------------- Validations

const compact = (date, heure) => `${date.replace(/-/g, '')}${heure ? `T${heure.replace(':', '')}00` : ''}`;

/** Lien Google Agenda pré-rempli (fuseau Europe/Paris). */
export function lienAgenda({ titre, detail, date, heure, heure_fin, lieu }) {
  if (!date) return null;
  let dates;
  if (heure) {
    let fin = heure_fin;
    let dateFin = date;
    if (!fin || fin <= heure) {
      const [h, m] = heure.split(':').map(Number);
      const total = h * 60 + m + 60;
      if (total >= 24 * 60) dateFin = ajouterJours(date, 1);
      fin = `${String(Math.floor(total / 60) % 24).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
    }
    dates = `${compact(date, heure)}/${compact(dateFin, fin)}`;
  } else {
    dates = `${compact(date)}/${compact(ajouterJours(date, 1))}`;
  }
  const p = new URLSearchParams({ action: 'TEMPLATE', text: titre, dates, ctz: 'Europe/Paris' });
  if (detail) p.set('details', detail);
  if (lieu) p.set('location', lieu);
  return `https://calendar.google.com/calendar/render?${p.toString()}`;
}

export function validationSortie(l) {
  let source = null;
  try { source = l.source ? JSON.parse(l.source) : null; } catch { source = null; }
  return {
    id: l.id,
    type: l.type,
    titre: l.titre,
    detail: l.detail ?? null,
    date: l.date ?? null,
    heure: l.heure ?? null,
    question: l.question,
    statut: l.statut,
    repondu_le: l.repondu_le ?? null,
    lien_agenda: lienAgenda(l),
    non_notifie: !!l.non_notifie,
    source,
    bilan_date: l.bilan_date ?? null,
    cree_le: l.cree_le,
  };
}

const TRI_VALIDATIONS = 'ORDER BY date IS NULL, date, heure IS NULL, heure, cree_le';

export function listerValidations(db, statut = 'en_attente') {
  const where = statut === 'en_attente' ? "WHERE statut = 'en_attente'"
    : statut === 'repondues' ? "WHERE statut <> 'en_attente'" : '';
  return db.prepare(`SELECT * FROM validations ${where} ${TRI_VALIDATIONS}`).all().map(validationSortie);
}

export function lireValidation(db, id) {
  const l = db.prepare('SELECT * FROM validations WHERE id = ?').get(id);
  return l ? validationSortie(l) : null;
}

export function compterAValider(db) {
  return db.prepare("SELECT COUNT(*) AS n FROM validations WHERE statut = 'en_attente'").get().n;
}

// ---------------------------------------------------------------- Vacances

export function listerVacances(db) {
  return db.prepare('SELECT id, debut, fin, libelle FROM vacances ORDER BY debut').all()
    .map((v) => ({ id: v.id, debut: v.debut, fin: v.fin, libelle: v.libelle ?? null }));
}
