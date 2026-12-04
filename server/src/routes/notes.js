// Notes pour l'assistant (« j'étais à la salle », « j'ai fini le setup mail »), contexte des agents 🔑,
// et synchro Notion à la demande.
import { dateLocale, iso } from '../dates.js';
import { nouvelId } from '../db.js';
import { ErreurHttp, reponse } from '../router.js';
import * as v from '../valider.js';
import { listerTaches } from '../modeles.js';
import { calculerJours } from '../planning.js';

const noteSortie = (l) => ({ id: l.id, texte: l.texte, cree_le: l.cree_le, lue_le: l.lue_le ?? null });

export function enregistrer(r) {
  r.get('/api/notes', ({ db, query }) => {
    const n = Math.min(Number(query.get('limite')) || 30, 200);
    return db.prepare('SELECT * FROM notes ORDER BY cree_le DESC LIMIT ?').all(n).map(noteSortie);
  });

  r.post('/api/notes', ({ db, corps }) => {
    v.objet(corps);
    const texte = v.texte(corps.texte, 'texte', { requis: true, max: 2000, nul: false });
    if (!texte || !texte.trim()) throw new ErreurHttp(400, '« texte » est vide');
    const note = { id: nouvelId('nte'), texte: texte.trim(), cree_le: iso() };
    db.prepare('INSERT INTO notes (id, texte, cree_le) VALUES (?, ?, ?)').run(note.id, note.texte, note.cree_le);
    return reponse(201, { ...note, lue_le: null });
  });

  r.delete('/api/notes/:id', ({ db, params }) => {
    const res = db.prepare('DELETE FROM notes WHERE id = ? AND lue_le IS NULL').run(params.id);
    if (!res.changes) throw new ErreurHttp(404, 'note introuvable ou déjà lue par l’assistant');
    return { ok: true };
  });

  // État de la synchro Notion et relance manuelle.
  r.get('/api/notion', ({ app }) => {
    const n = app.reglages.notion();
    return {
      configure: !!n.jeton,
      pages: { objectifs: !!n.objectifs, emploi_du_temps: !!n.emploiDuTemps, memoire: !!n.memoire },
      derniere: app.etat.notion,
    };
  });
  r.post('/api/notion/synchroniser', async ({ app }) => {
    if (!app.reglages.notion().jeton) throw new ErreurHttp(503, "Notion non configuré (écran d'installation ou MONMATIN_NOTION_TOKEN)");
    return app.synchroniserNotion();
  });

  // ------------------------------------------------------------ Agents 🔑
  // Tout ce que le bilan du matin doit savoir, en un appel : notes non lues, mémoire des derniers
  // bilans, tâches, planning de 8 jours.
  r.get('/api/agents/contexte', (ctx) => {
    const { db, app } = ctx;
    const maintenant = ctx.maintenant();
    const notes = db.prepare('SELECT * FROM notes WHERE lue_le IS NULL ORDER BY cree_le').all().map(noteSortie);
    const memoire = db.prepare('SELECT date, contenu FROM bilans ORDER BY date DESC LIMIT 14').all().map((l) => {
      let b = {};
      try { b = JSON.parse(l.contenu); } catch { /* illisible */ }
      return { date: l.date, memoire: typeof b.memoire === 'string' ? b.memoire : null, podcast: b.podcast?.texte ?? null };
    });
    const planning = calculerJours(db, dateLocale(maintenant), 8);
    const perso = app.reglages.personnalite();
    return {
      maintenant: iso(maintenant),
      notes,
      memoire,
      taches: listerTaches(db),
      planning: { a_jour_jusqu_au: planning.aJour, jours: planning.jours },
      personnalite: { nom: perso.nom, prompt: perso.prompt },
      a_propos: app.reglages.aPropos(),
      meteo: app.reglages.meteo(),
      too_good_to_go: app.reglages.tooGoodToGo(),
      bilan: { modele: app.reglages.bilan().modele },
    };
  }, { agents: true });

  r.post('/api/agents/notes/lues', ({ db, corps }) => {
    v.objet(corps);
    if (!Array.isArray(corps.ids) || corps.ids.length > 500) throw new ErreurHttp(400, '« ids » doit être une liste');
    const st = db.prepare('UPDATE notes SET lue_le = ? WHERE id = ? AND lue_le IS NULL');
    const quand = iso();
    let n = 0;
    for (const id of corps.ids) if (typeof id === 'string') n += st.run(quand, id).changes;
    return { ok: true, marquees: n };
  }, { agents: true });
}
