// Notes pour l'assistant (« j'étais à la salle », « j'ai fini le setup mail »), contexte des agents 🔑,
// et synchro Notion à la demande.
import { dateLocale, iso } from '../dates.js';
import { nouvelId } from '../db.js';
import { ErreurHttp, reponse } from '../router.js';
import * as v from '../valider.js';
import { listerTaches } from '../modeles.js';
import { calculerJours } from '../planning.js';
import { texteLu } from '../bilans.js';

const noteSortie = (l) => ({ id: l.id, texte: l.texte, cree_le: l.cree_le, lue_le: l.lue_le ?? null });

/** Résumé lisible du traitement de l'assistant pour une note (null si elle ne lui a pas été confiée). */
function resumeAssistant(app, id) {
  const e = app.assistantNote.etat(id);
  if (!e) return null;
  const nb = e.actions.length;
  let phrase;
  if (e.etat === 'en_cours') phrase = 'En cours…';
  else if (e.etat === 'erreur') phrase = 'Pas traitée par l’assistant, laissée au bilan';
  else if (e.etat === 'annule') phrase = 'Changements annulés';
  else if (nb > 0) phrase = `L’assistant a fait ${nb} changement${nb > 1 ? 's' : ''}`;
  else if (e.ignorees.length) phrase = 'Pas sûr, laissé au bilan';
  else phrase = 'Rien à faire';
  return { etat: e.etat, phrase, nb_actions: nb, peut_annuler: e.peut_annuler };
}

export function enregistrer(r) {
  // ?en_attente=1 : seulement les notes que le bilan n'a pas encore lues, de la plus ancienne à la plus récente.
  r.get('/api/notes', ({ db, query, app }) => {
    const n = Math.min(Number(query.get('limite')) || 30, 200);
    const attente = query.get('en_attente') === '1';
    const lignes = attente
      ? db.prepare('SELECT * FROM notes WHERE lue_le IS NULL ORDER BY cree_le LIMIT ?').all(n)
      : db.prepare('SELECT * FROM notes ORDER BY cree_le DESC LIMIT ?').all(n);
    return lignes.map((l) => ({ ...noteSortie(l), assistant: resumeAssistant(app, l.id) }));
  });

  r.post('/api/notes', async ({ db, corps, app }) => {
    v.objet(corps);
    const texte = v.texte(corps.texte, 'texte', { requis: true, max: 2000, nul: false });
    if (!texte || !texte.trim()) throw new ErreurHttp(400, '« texte » est vide');
    const note = { id: nouvelId('nte'), texte: texte.trim(), cree_le: iso() };
    db.prepare('INSERT INTO notes (id, texte, cree_le) VALUES (?, ?, ?)').run(note.id, note.texte, note.cree_le);
    // L'assistant agit en arrière-plan (une note à la fois) ; sans Claude connecté, la note attend simplement le bilan.
    const assistant = await app.assistantNote.demarrer(note);
    return reponse(201, { ...note, lue_le: null, assistant });
  });

  r.get('/api/notes/:id/assistant', ({ app, params }) => {
    const e = app.assistantNote.etat(params.id);
    if (!e) throw new ErreurHttp(404, 'cette note n’a pas été confiée à l’assistant');
    return e;
  });

  r.post('/api/notes/:id/annuler', ({ app, params }) => app.assistantNote.annuler(params.id));

  // Supprimer une note la retire de la file du bilan ; ce que l'assistant a déjà changé (tâches, agenda…) reste en place.
  // Les lignes assistant_notes / assistant_actions ont une clé étrangère ON DELETE CASCADE vers notes : elles partent
  // avec la note, sans rien casser (l'annulation de ces changements n'est alors plus possible, d'où le bouton Annuler à part).
  r.delete('/api/notes/:id', ({ db, params, app }) => {
    const note = db.prepare('SELECT id FROM notes WHERE id = ? AND lue_le IS NULL').get(params.id);
    if (!note) throw new ErreurHttp(404, 'note introuvable ou déjà lue par l’assistant');
    if (app.assistantNote.etat(params.id)?.etat === 'en_cours') throw new ErreurHttp(409, 'l’assistant traite encore cette note, réessaie dans un instant');
    db.prepare('DELETE FROM notes WHERE id = ?').run(params.id);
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
    // Tout ce qui se lit dans Notion, maintenant : tâches et projets (page Objectifs), planning de travail et vacances
    // (page Emploi du temps) et, en mode « Lu dans Notion », les bilans. `bilans` n'est présent que dans ce dernier cas.
    const [notion, bilans] = await Promise.all([
      app.synchroniserNotion(),
      app.reglages.bilan().source === 'notion' ? app.bilanNotion.synchroniser() : null,
    ]);
    return bilans ? { ...notion, bilans } : notion;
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
      return { date: l.date, memoire: typeof b.memoire === 'string' ? b.memoire : null, podcast: texteLu(b) };
    });
    const planning = calculerJours(db, dateLocale(maintenant), 8, dateLocale(maintenant));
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
