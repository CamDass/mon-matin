// /api/projets, /api/taches, /api/idees
import { transaction } from '../db.js';
import { iso } from '../dates.js';
import { ErreurHttp, reponse } from '../router.js';
import * as v from '../valider.js';
import {
  creerIdee, creerProjet, creerTache, lireIdee, lireProjet, lireTache, listerIdees, listerProjets, listerTaches,
  toucherProjet,
} from '../modeles.js';

const introuvable = (quoi) => new ErreurHttp(404, `${quoi} introuvable`);

function verifierProjetExiste(db, id) {
  if (id && !db.prepare('SELECT 1 FROM projets WHERE id = ?').get(id)) throw new ErreurHttp(400, `projet « ${id} » inconnu`);
}

/** Construit un UPDATE à partir des champs définis. */
function majPartielle(db, table, id, champs) {
  const cles = Object.keys(champs).filter((k) => champs[k] !== undefined);
  if (!cles.length) return;
  db.prepare(`UPDATE ${table} SET ${cles.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
    .run(...cles.map((k) => champs[k]), id);
}

export function enregistrer(r) {
  // ------------------------------------------------------------ Projets
  r.get('/api/projets', ({ db, query }) => {
    const statut = v.choix(query.get('statut') || undefined, 'statut', v.STATUTS_PROJET);
    return listerProjets(db, { statut });
  });

  r.post('/api/projets', ({ db, corps }) => {
    v.objet(corps);
    const projet = creerProjet(db, {
      titre: v.texte(corps.titre, 'titre', { requis: true, max: 200 }),
      priorite: v.priorite(corps.priorite) ?? 'important',
      description: v.texte(corps.description, 'description', { max: 5000 }) ?? null,
      echeance: v.date(corps.echeance, 'echeance') ?? null,
      prochaine_action: v.texte(corps.prochaine_action, 'prochaine_action', { max: 500 }) ?? null,
      statut: v.choix(corps.statut, 'statut', v.STATUTS_PROJET) ?? 'a_demarrer',
      avancement_manuel: v.entier(corps.avancement_manuel, 'avancement_manuel', { min: 0, max: 100 }) ?? null,
    });
    return reponse(201, projet);
  });

  r.get('/api/projets/:id', ({ db, params }) => {
    const p = lireProjet(db, params.id);
    if (!p) throw introuvable('projet');
    return { ...p, taches: listerTaches(db, { projet: p.id }) };
  });

  r.patch('/api/projets/:id', ({ db, params, corps }) => {
    v.objet(corps);
    if (!lireProjet(db, params.id)) throw introuvable('projet');
    const champs = {
      titre: v.texte(corps.titre, 'titre', { max: 200, nul: false }),
      description: v.texte(corps.description, 'description', { max: 5000 }),
      priorite: corps.priorite === null ? (() => { throw new ErreurHttp(400, '« priorite » ne peut pas être vide'); })() : v.priorite(corps.priorite),
      statut: corps.statut === null ? (() => { throw new ErreurHttp(400, '« statut » ne peut pas être vide'); })() : v.choix(corps.statut, 'statut', v.STATUTS_PROJET),
      echeance: v.date(corps.echeance, 'echeance'),
      prochaine_action: v.texte(corps.prochaine_action, 'prochaine_action', { max: 500 }),
      avancement_manuel: v.entier(corps.avancement_manuel, 'avancement_manuel', { min: 0, max: 100 }),
    };
    if (champs.titre === null) throw new ErreurHttp(400, '« titre » ne peut pas être vide');
    majPartielle(db, 'projets', params.id, { ...champs, maj_le: iso() });
    return lireProjet(db, params.id);
  });

  r.delete('/api/projets/:id', ({ db, params }) => {
    if (!lireProjet(db, params.id)) throw introuvable('projet');
    transaction(db, () => {
      db.prepare('DELETE FROM taches WHERE projet_id = ?').run(params.id);
      db.prepare('DELETE FROM projets WHERE id = ?').run(params.id);
    });
    return { ok: true };
  });

  // ------------------------------------------------------------ Tâches
  r.get('/api/taches', ({ db, query }) => {
    const projet = query.get('projet') || undefined;
    const fait = v.drapeauRequete(query.get('fait'), 'fait');
    return listerTaches(db, { projet, fait });
  });

  r.post('/api/taches', ({ db, corps }) => {
    v.objet(corps);
    const projetId = v.texte(corps.projet_id, 'projet_id', { max: 64 }) ?? null;
    verifierProjetExiste(db, projetId);
    const tache = creerTache(db, {
      titre: v.texte(corps.titre, 'titre', { requis: true, max: 200 }),
      priorite: v.priorite(corps.priorite) ?? 'important',
      projet_id: projetId,
      echeance: v.date(corps.echeance, 'echeance') ?? null,
      duree_min: v.entier(corps.duree_min, 'duree_min', { min: 1, max: 1440 }) ?? null,
      note: v.texte(corps.note, 'note', { max: 5000 }) ?? null,
    });
    return reponse(201, tache);
  });

  r.patch('/api/taches/:id', ({ db, params, corps, app }) => {
    v.objet(corps);
    const avant = lireTache(db, params.id);
    if (!avant) throw introuvable('tâche');
    const titre = v.texte(corps.titre, 'titre', { max: 200, nul: false });
    if (titre === null) throw new ErreurHttp(400, '« titre » ne peut pas être vide');
    if (corps.priorite === null) throw new ErreurHttp(400, '« priorite » ne peut pas être vide');
    const fait = v.booleen(corps.fait, 'fait');
    const projetId = v.texte(corps.projet_id, 'projet_id', { max: 64 });
    if (projetId) verifierProjetExiste(db, projetId);
    const champs = {
      titre,
      priorite: v.priorite(corps.priorite),
      projet_id: projetId,
      echeance: v.date(corps.echeance, 'echeance'),
      duree_min: v.entier(corps.duree_min, 'duree_min', { min: 1, max: 1440 }),
      note: v.texte(corps.note, 'note', { max: 5000 }),
      ordre: corps.ordre === null ? undefined : v.entier(corps.ordre, 'ordre', { min: -1e9, max: 1e9 }),
    };
    const notionId = db.prepare('SELECT notion_id FROM taches WHERE id = ?').get(params.id)?.notion_id ?? null;
    if (fait !== undefined) {
      champs.fait = fait ? 1 : 0;
      champs.fait_le = fait ? (avant.fait ? avant.fait_le : iso()) : null;
      if (notionId && fait !== avant.fait) champs.notion_a_pousser = 1;
    }
    transaction(db, () => {
      majPartielle(db, 'taches', params.id, champs);
      for (const p of new Set([avant.projet_id, projetId].filter(Boolean))) toucherProjet(db, p);
    });
    // Case venue de Notion : on coche aussi dans Notion (en arrière-plan, réessayé à la synchro suivante).
    if (champs.notion_a_pousser) app?.pousserNotion?.();
    return lireTache(db, params.id);
  });

  r.delete('/api/taches/:id', ({ db, params }) => {
    const t = lireTache(db, params.id);
    if (!t) throw introuvable('tâche');
    if (t.origine === 'notion') throw new ErreurHttp(409, 'cette tâche vient de ta page Notion « objectif » : supprime-la dans Notion');
    db.prepare('DELETE FROM taches WHERE id = ?').run(params.id);
    if (t.projet_id) toucherProjet(db, t.projet_id);
    return { ok: true };
  });

  // ------------------------------------------------------------ Idées
  r.get('/api/idees', ({ db, query }) => listerIdees(db, { archivee: v.drapeauRequete(query.get('archivee'), 'archivee') }));

  r.post('/api/idees', ({ db, corps }) => {
    v.objet(corps);
    return reponse(201, creerIdee(db, {
      texte: v.texte(corps.texte, 'texte', { requis: true, max: 2000 }),
      tags: v.tags(corps.tags) ?? [],
    }));
  });

  r.patch('/api/idees/:id', ({ db, params, corps }) => {
    v.objet(corps);
    if (!lireIdee(db, params.id)) throw introuvable('idée');
    const texte = v.texte(corps.texte, 'texte', { max: 2000, nul: false });
    if (texte === null) throw new ErreurHttp(400, '« texte » ne peut pas être vide');
    const tags = v.tags(corps.tags);
    const archivee = v.booleen(corps.archivee, 'archivee');
    majPartielle(db, 'idees', params.id, {
      texte,
      tags: tags === undefined ? undefined : JSON.stringify(tags),
      archivee: archivee === undefined ? undefined : archivee ? 1 : 0,
    });
    return lireIdee(db, params.id);
  });

  r.delete('/api/idees/:id', ({ db, params }) => {
    if (!lireIdee(db, params.id)) throw introuvable('idée');
    db.prepare('DELETE FROM idees WHERE id = ?').run(params.id);
    return { ok: true };
  });

  r.post('/api/idees/:id/convertir', ({ db, params, corps }) => {
    v.objet(corps);
    const idee = lireIdee(db, params.id);
    if (!idee) throw introuvable('idée');
    if (idee.convertie_en) throw new ErreurHttp(409, 'cette idée a déjà été convertie');
    const vers = v.choix(corps.vers, 'vers', ['tache', 'projet'], { requis: true });
    const priorite = v.priorite(corps.priorite) ?? 'important';
    const texte = idee.texte;
    const titre = texte.length > 200 ? `${texte.slice(0, 197).trimEnd()}…` : texte;
    const long = texte.length > 200 ? texte : null;
    return transaction(db, () => {
      const cree = vers === 'tache'
        ? creerTache(db, { titre, priorite, note: long })
        : creerProjet(db, { titre, priorite, description: long });
      db.prepare('UPDATE idees SET archivee = 1, convertie_type = ?, convertie_id = ? WHERE id = ?').run(vers, cree.id, idee.id);
      return { idee: lireIdee(db, idee.id), [vers]: cree };
    });
  });
}
