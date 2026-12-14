// Annulation : rejoue les étapes inverses d'une action (Notion d'abord, puis la base locale, puis l'agenda selon l'ordre enregistré).
import { supprimerProjet, toucherProjet } from '../modeles.js';
import { archiverCase, renommerCase } from './notion-taches.js';
import { Refus } from './refus.js';

const TABLES = new Set(['taches', 'evenements', 'vacances', 'projets']);
const ligne = (db, table, id) => db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);

/** Étape locale : supprimer une ligne créée, ou la réécrire telle qu'elle était. Renvoie vrai si Notion doit être mis à jour. */
function etapeLocale(db, e) {
  if (!TABLES.has(e.table)) throw new Error('table inconnue');
  if (e.op === 'supprimer') {
    const actuelle = ligne(db, e.table, e.id);
    // Projet créé par l'assistant : même chemin que l'appli (ses tâches et son titre Notion, déjà envoyés, partent en file d'archivage).
    if (e.table === 'projets') return actuelle ? supprimerProjet(db, e.id) : false;
    let notion = false;
    // Tâche créée en local puis envoyée dans Notion depuis (`archiver`) : son bloc est mis en file d'archivage.
    if (e.archiver && e.table === 'taches' && actuelle?.notion_id) {
      db.prepare('INSERT OR IGNORE INTO notion_a_archiver (notion_id) VALUES (?)').run(actuelle.notion_id);
      notion = true;
    }
    db.prepare(`DELETE FROM ${e.table} WHERE id = ?`).run(e.id);
    if (e.table === 'taches' && actuelle?.projet_id) toucherProjet(db, actuelle.projet_id);
    return notion;
  }
  const l = { ...e.ligne };
  let notion = false;
  if (e.table === 'projets') {
    const actuel = ligne(db, 'projets', e.id);
    if (actuel) {
      // UPDATE (jamais INSERT OR REPLACE : la suppression de l'ancienne ligne emporterait ses tâches, ON DELETE CASCADE).
      if (l.notion_id && ['titre', 'priorite', 'echeance'].some((k) => (actuel[k] ?? null) !== (l[k] ?? null))) { l.notion_a_maj = 1; notion = true; }
      const cles = Object.keys(l).filter((k) => k !== 'id');
      db.prepare(`UPDATE projets SET ${cles.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...cles.map((k) => l[k]), e.id);
      return notion;
    }
  }
  if (e.table === 'taches') {
    const actuelle = ligne(db, 'taches', e.id);
    // Case Notion dont l'état change en revenant en arrière : Notion doit le savoir aussi.
    if (actuelle && l.notion_id && !!actuelle.fait !== !!l.fait) { l.notion_a_pousser = 1; notion = true; }
    // Case écrite par l'appli dont titre, priorité ou échéance reviennent en arrière : le bloc est à remettre à jour.
    if (actuelle && l.notion_id && l.origine !== 'notion' && ['titre', 'priorite', 'echeance'].some((k) => (actuelle[k] ?? null) !== (l[k] ?? null))) { l.notion_a_maj = 1; notion = true; }
    if (l.projet_id && !db.prepare('SELECT 1 FROM projets WHERE id = ?').get(l.projet_id)) l.projet_id = null;
  }
  const cles = Object.keys(l);
  db.prepare(`INSERT OR REPLACE INTO ${e.table} (${cles.join(', ')}) VALUES (${cles.map(() => '?').join(', ')})`)
    .run(...cles.map((k) => l[k]));
  if (e.table === 'taches' && l.projet_id) toucherProjet(db, l.projet_id);
  return notion;
}

/**
 * Rejoue l'inverse d'une action. `ctx` : { db, notion, agenda }.
 * Renvoie vrai si des cases Notion sont à renvoyer (coche changée en local).
 */
export async function rejouer(ctx, inverse) {
  const etapes = inverse.etapes ?? [{ cible: 'local', ...inverse }]; // anciennes lignes : une seule étape locale
  let notion = false;
  for (const e of etapes) {
    if (e.cible === 'notion') {
      if (!ctx.notion) throw new Refus('Notion n’est pas configuré');
      if (e.op === 'archiver') await archiverCase(ctx.notion, e.id, e.archive);
      else if (e.op === 'titre') await renommerCase(ctx.notion, e.id, e.titre);
      else throw new Error('opération Notion inconnue');
    } else if (e.cible === 'agenda') {
      // Le fournisseur enregistré dans l'étape (un journal ancien n'en a pas : l'agenda de l'appli).
      const agenda = e.fournisseur ? await ctx.fournisseur(e.fournisseur) : await ctx.fournisseur('appli');
      if (e.op === 'retirer') await agenda.retirer(e.id);
      else if (e.op === 'restaurer') await agenda.restaurer(e.ligne);
      else throw new Error('opération d’agenda inconnue');
    } else if (etapeLocale(ctx.db, e)) {
      notion = true;
    }
  }
  return notion;
}
