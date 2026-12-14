// Envoi des tâches et projets créés dans l'appli vers la page Notion « Objectifs » (la seule que lit l'automatisation du bilan).
// - tâche hors projet : case à cocher colorée sous l'intitulé de sa priorité (sinon en fin de page) ;
// - projet : titre de niveau 3 sous le titre de niveau 2 « Projets », suivi de ses cases ;
// - tout est groupé : un appel PATCH /blocks/{id}/children (100 blocs max) par emplacement, avec `after`.
// Idempotent : verrou par base, reprise d'une case au texte identique non liée, lien enregistré après chaque appel.
import { MOIS, estDate } from './dates.js';
import { prioriteDepuisTexte, texteRiche } from './notion.js';

export const COULEUR = { critique: 'red', important: 'yellow', rappel: 'blue' };
const TAILLE_LOT = 100;
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const estTitre = (b) => /^heading/.test(b.type);

// ------------------------------------------------------------------ Verrou

const files = new WeakMap();
/** Exécute `fn` après les précédentes pour cette base : envoi et synchro ne se chevauchent jamais. */
export function exclusif(db, fn) {
  const precedente = files.get(db) ?? Promise.resolve();
  const p = precedente.then(fn, fn);
  files.set(db, p.catch(() => {}));
  return p;
}

// ------------------------------------------------------------------ Texte des blocs

/** « 2027-02-28 » → « 28 février 2027 » (« 1er mars 2027 » pour le premier du mois). */
export function dateLongue(date) {
  const [a, m, j] = date.split('-').map(Number);
  return `${j === 1 ? '1er' : j} ${MOIS[m - 1]} ${a}`;
}

/** Texte de la case d'une tâche : le titre, avec l'échéance éventuelle (« Titre — avant le 28 février 2027 »). */
export const texteCase = (titre, echeance) => norm(echeance ? `${titre} — avant le ${dateLongue(echeance)}` : titre);

/** Inverse de texteCase : « Titre — avant le 28 février 2027 » → { titre, echeance } (échéance null sans mention valide). */
export function lireTexteCase(texte) {
  const m = /^(.*\S)\s+—\s+avant le (\d{1,2})(?:er)? (\p{L}+) (\d{4})$/u.exec(norm(texte));
  const mois = m ? MOIS.indexOf(m[3].toLocaleLowerCase('fr')) : -1;
  if (mois >= 0) {
    const date = `${m[4]}-${String(mois + 1).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
    if (estDate(date)) return { titre: m[1], echeance: date };
  }
  return { titre: norm(texte), echeance: null };
}

/** Texte du titre d'un projet : « Titre — échéance 28 février 2027 » (sans échéance : le titre seul). */
export const texteProjet = (p) => norm(p.echeance ? `${p.titre} — échéance ${dateLongue(p.echeance)}` : p.titre);

const texteRiches = (texte) => [{ type: 'text', text: { content: texte } }];
export const blocCase = ({ titre, echeance = null, priorite, fait = false }) => ({
  object: 'block', type: 'to_do',
  to_do: { rich_text: texteRiches(texteCase(titre, echeance)), checked: !!fait, color: COULEUR[priorite] ?? 'default' },
});
export const blocTitreProjet = (p) => ({
  object: 'block', type: 'heading_3', heading_3: { rich_text: texteRiches(texteProjet(p)), color: COULEUR[p.priorite] ?? 'default' },
});
const blocSectionProjets = () => ({ object: 'block', type: 'heading_2', heading_2: { rich_text: texteRiches('Projets') } });
const estSectionProjets = (b) => b.type === 'heading_2' && /^projets?$/i.test(texteRiche(b.heading_2.rich_text).trim());

// ------------------------------------------------------------------ Emplacements

export const aplatir = (liste, sortie = []) => {
  for (const b of liste ?? []) { sortie.push(b); aplatir(b.enfants, sortie); }
  return sortie;
};

/** Cherche un bloc dans l'arbre → { liste, i, parent } (liste = ses frères). */
function chercher(liste, pred, parent) {
  for (let i = 0; i < (liste ?? []).length; i++) {
    if (pred(liste[i])) return { liste, i, parent };
    const r = chercher(liste[i].enfants, pred, liste[i].id);
    if (r) return r;
  }
  return null;
}

/**
 * Où ajouter une case de priorité `priorite` → { parent, apres }.
 * Cherche l'intitulé (comme la synchro : « Critique », « Important », « S'en rappeler ») et vise la dernière case de sa section ;
 * sans intitulé, ajoute en fin de page.
 */
export function emplacement(blocs, pageId, priorite) {
  const finDeSection = (b) => estTitre(b) || (b.type !== 'to_do' && (() => {
    const t = texteRiche((b[b.type] ?? {}).rich_text).trim();
    return !!t && t.length < 40 && prioriteDepuisTexte(t) !== null;
  })());
  const parcourir = (liste, parent) => {
    for (let i = 0; i < liste.length; i++) {
      const b = liste[i];
      if (b.type !== 'to_do') {
        const t = texteRiche((b[b.type] ?? {}).rich_text).trim();
        if (t && t.length < 40 && prioriteDepuisTexte(t) === priorite) {
          // Titre déroulant : les cases sont ses enfants.
          if (b.enfants?.length) return { parent: b.id, apres: b.enfants[b.enfants.length - 1].id };
          let dernier = b;
          for (let j = i + 1; j < liste.length && !finDeSection(liste[j]); j++) dernier = liste[j];
          return { parent, apres: dernier.id };
        }
      }
      const r = b.enfants?.length ? parcourir(b.enfants, b.id) : null;
      if (r) return r;
    }
    return null;
  };
  return parcourir(blocs, pageId) ?? { parent: pageId, apres: null };
}

/** Emplacement à la fin de la section d'un titre de projet (avant le titre suivant, quel que soit son niveau) ; null si le titre est introuvable. */
function finDeProjet(blocs, projetNotionId) {
  const r = chercher(blocs, (b) => b.id === projetNotionId, null);
  if (!r) return null;
  let dernier = r.liste[r.i];
  for (let j = r.i + 1; j < r.liste.length && !estTitre(r.liste[j]); j++) dernier = r.liste[j];
  return { parent: r.parent, apres: dernier.id };
}

/** Fin de la section « Projets » (dernier bloc avant le titre de niveau 1 ou 2 suivant) ; null si le titre n'existe pas. */
function finDeSectionProjets(blocs) {
  const r = chercher(blocs, estSectionProjets, null);
  if (!r) return null;
  let dernier = r.liste[r.i];
  for (let j = r.i + 1; j < r.liste.length && r.liste[j].type !== 'heading_1' && r.liste[j].type !== 'heading_2'; j++) dernier = r.liste[j];
  return { parent: r.parent, apres: dernier.id };
}

/** Emplacement d'une case : sous le titre de son projet s'il est connu et présent, sinon sous l'intitulé de sa priorité. */
export function emplacementCase(blocs, pageId, { priorite, projetNotionId = null }) {
  const place = projetNotionId ? finDeProjet(blocs, projetNotionId) : null;
  const r = place ?? emplacement(blocs, pageId, priorite);
  return { ...r, parent: r.parent ?? pageId };
}

/** Associe les blocs créés (réponse de Notion) aux blocs envoyés, dans l'ordre. null si la réponse n'est pas exploitable. */
export function associer(enfants, crees, avant) {
  const nouveaux = (crees ?? []).filter((b) => b?.id && !avant.has(b.id));
  return nouveaux.length === enfants.length ? nouveaux : null;
}

// ------------------------------------------------------------------ Envoi groupé

const pause = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/**
 * Envoie dans la page `pageId` les tâches (hors origine « notion », non faites) et projets (non terminés) pas encore liés.
 * → { taches, projets, reprises, erreurs[], bloquer } ; ne lève jamais. `bloquer` : un lien n'a pas pu être enregistré,
 * la synchro ne doit pas relire la page avant d'avoir réessayé (elle créerait des doublons).
 * Doit être appelé dans `exclusif(db, …)`.
 */
export async function envoyerNouveautes(db, client, pageId, { delaiMs = 0 } = {}) {
  const res = { taches: 0, projets: 0, reprises: 0, erreurs: [], bloquer: false };
  const projetsLignes = new Map(db.prepare('SELECT * FROM projets').all().map((p) => [p.id, p]));
  const aEnvoyer = db.prepare("SELECT * FROM taches WHERE notion_id IS NULL AND origine <> 'notion' AND fait = 0 ORDER BY ordre, cree_le").all()
    .filter((t) => !t.projet_id || projetsLignes.get(t.projet_id)?.statut !== 'termine' || projetsLignes.get(t.projet_id)?.notion_id);
  const projetsSansLien = [...projetsLignes.values()].filter((p) => !p.notion_id && p.statut !== 'termine').sort((a, b) => a.cree_le.localeCompare(b.cree_le));
  if (!aEnvoyer.length && !projetsSansLien.length) return res;

  const lier = (table, id, nid) => {
    try {
      db.prepare(`UPDATE ${table} SET notion_id = ? WHERE id = ? AND notion_id IS NULL`).run(nid, id);
      if (table === 'taches') {
        const t = aEnvoyer.find((x) => x.id === id);
        if (t) t.notion_id = nid;
      } else projetsLignes.get(id).notion_id = nid;
      return true;
    } catch (e) {
      res.bloquer = true;
      res.erreurs.push(`envoi : lien non enregistré (${e.message})`);
      return false;
    }
  };

  let blocs;
  try {
    blocs = await client.blocs(pageId);
  } catch (e) {
    res.erreurs.push(`envoi : ${e.message}`);
    return res;
  }
  const avant = new Set(aplatir(blocs).map((b) => b.id));

  // Reprise : une case ou un titre au texte identique, pas encore lié, est adopté au lieu d'être dupliqué.
  const pris = new Set([
    ...db.prepare('SELECT notion_id FROM taches WHERE notion_id IS NOT NULL').all().map((l) => l.notion_id),
    ...db.prepare('SELECT notion_id FROM projets WHERE notion_id IS NOT NULL').all().map((l) => l.notion_id),
    ...db.prepare('SELECT notion_id FROM notion_a_archiver').all().map((l) => l.notion_id),
  ]);
  const libres = new Map();
  for (const b of aplatir(blocs)) {
    if (pris.has(b.id) || (b.type !== 'to_do' && b.type !== 'heading_3')) continue;
    const cle = `${b.type}|${norm(texteRiche(b[b.type].rich_text))}`;
    libres.set(cle, [...(libres.get(cle) ?? []), b.id]);
  }
  const adopter = (type, texte) => libres.get(`${type}|${texte}`)?.shift() ?? null;
  for (const p of projetsSansLien) {
    const id = adopter('heading_3', texteProjet(p));
    if (id && lier('projets', p.id, id)) res.reprises++;
  }
  for (const t of aEnvoyer) {
    const id = adopter('to_do', texteCase(t.titre, t.echeance));
    if (id && lier('taches', t.id, id)) res.reprises++;
  }

  // Un projet lié dont le titre a disparu de la page est refait (avec ses cases non liées).
  const idsPage = new Set(aplatir(blocs).filter((b) => b.type === 'heading_3').map((b) => b.id));
  for (const t of aEnvoyer) {
    const p = t.projet_id && projetsLignes.get(t.projet_id);
    if (p?.notion_id && !idsPage.has(p.notion_id) && p.statut !== 'termine') {
      db.prepare('UPDATE projets SET notion_id = NULL WHERE id = ?').run(p.id);
      p.notion_id = null;
      if (!projetsSansLien.includes(p)) projetsSansLien.push(p);
    }
  }
  const restantes = aEnvoyer.filter((t) => !t.notion_id);

  /** Un appel : ajoute `plan` ([{ bloc, type, ref }]) en lots de 100 à partir de `place`, puis enregistre les liens. */
  let appels = 0;
  async function ajouter(place, plan) {
    let apres = place.apres;
    for (let i = 0; i < plan.length; i += TAILLE_LOT) {
      const lot = plan.slice(i, i + TAILLE_LOT);
      if (appels++) await pause(delaiMs);
      try {
        const blocsLot = lot.map((x) => x.bloc);
        let reponse;
        try {
          reponse = await client.ajouterEnfants(place.parent, blocsLot, apres);
        } catch (e) {
          // Si l'API refuse `after`, tout s'ajoute à la fin de la page (le placement sous une section est perdu, rien d'autre).
          if (!(apres && e.statut === 400 && /after/i.test(e.message))) throw e;
          reponse = await client.ajouterEnfants(place.parent, blocsLot, null);
        }
        const crees = associer(blocsLot, reponse, avant);
        if (!crees) { res.erreurs.push('envoi : réponse de Notion inattendue (reprise à la prochaine synchro)'); return; }
        crees.forEach((c, k) => {
          avant.add(c.id);
          const { type, ref } = lot[k];
          if (type === 'tache' && lier('taches', ref.id, c.id)) res.taches++;
          if (type === 'projet' && lier('projets', ref.id, c.id)) res.projets++;
        });
        apres = crees[crees.length - 1].id;
      } catch (e) {
        res.erreurs.push(`envoi : ${e.message}`);
        return;
      }
    }
  }
  const casePlan = (t) => ({ bloc: blocCase(t), type: 'tache', ref: t });

  // 1. Tâches hors projet, groupées par priorité.
  for (const priorite of ['critique', 'important', 'rappel']) {
    const groupe = restantes.filter((t) => !t.projet_id && t.priorite === priorite);
    if (groupe.length) await ajouter(emplacement(blocs, pageId, priorite), groupe.map(casePlan));
  }
  // 2. Tâches d'un projet déjà présent sur la page.
  for (const [id, p] of projetsLignes) {
    if (!p.notion_id) continue;
    const groupe = restantes.filter((t) => t.projet_id === id && !t.notion_id);
    const place = groupe.length ? finDeProjet(blocs, p.notion_id) : null;
    if (place) await ajouter({ ...place, parent: place.parent ?? pageId }, groupe.map(casePlan));
  }
  // 3. Nouveaux projets (sous « Projets », créé au besoin) avec leurs cases.
  const plan = [];
  for (const p of projetsSansLien) {
    if (p.notion_id) continue;
    plan.push({ bloc: blocTitreProjet(p), type: 'projet', ref: p });
    for (const t of restantes.filter((x) => x.projet_id === p.id && !x.notion_id)) plan.push(casePlan(t));
  }
  if (plan.length) {
    const fin = finDeSectionProjets(blocs);
    if (fin) await ajouter({ ...fin, parent: fin.parent ?? pageId }, plan);
    else await ajouter({ parent: pageId, apres: null }, [{ bloc: blocSectionProjets(), type: 'section' }, ...plan]);
  }
  return res;
}
