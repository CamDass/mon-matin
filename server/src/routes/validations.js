// /api/validations et routes agents 🔑 (/api/agents/…)
import { transaction } from '../db.js';
import { iso } from '../dates.js';
import { ErreurHttp } from '../router.js';
import * as v from '../valider.js';
import { lireValidation, listerIdees, listerProjets, listerTaches, listerVacances, listerValidations, validationSortie } from '../modeles.js';
import { lireAJour, lireCours } from '../planning.js';

export function enregistrer(r) {
  r.get('/api/validations', ({ db, query }) => {
    const statut = v.choix(query.get('statut') || 'en_attente', 'statut', ['en_attente', 'repondues', 'toutes']);
    return listerValidations(db, statut);
  });

  r.post('/api/validations/:id', ({ db, params, corps }) => {
    v.objet(corps);
    const reponse = v.choix(corps.reponse, 'reponse', ['oui', 'non'], { requis: true });
    const ligne = db.prepare('SELECT traitee_le FROM validations WHERE id = ?').get(params.id);
    if (!ligne) throw new ErreurHttp(404, 'validation introuvable');
    if (ligne.traitee_le) throw new ErreurHttp(409, 'cette validation a déjà été prise en compte par les agents');
    db.prepare('UPDATE validations SET statut = ?, repondu_le = ? WHERE id = ?').run(reponse, iso(), params.id);
    return lireValidation(db, params.id);
  });

  // ------------------------------------------------------------ Agents 🔑
  r.get('/api/agents/etat', ({ db }) => ({
    taches: listerTaches(db),
    projets: listerProjets(db),
    idees: listerIdees(db),
    validations_repondues: db.prepare(`SELECT * FROM validations WHERE statut <> 'en_attente' AND traitee_le IS NULL
      ORDER BY repondu_le`).all().map(validationSortie),
    parametres: {
      cours: lireCours(db),
      travail_a_jour_jusqu_au: lireAJour(db),
      vacances: listerVacances(db),
    },
  }), { agents: true });

  r.post('/api/agents/validations/traitees', ({ db, corps }) => {
    v.objet(corps);
    if (!Array.isArray(corps.ids) || corps.ids.length > 1000 || corps.ids.some((id) => typeof id !== 'string')) {
      throw new ErreurHttp(400, '« ids » doit être une liste de chaînes (1000 max)');
    }
    const quand = iso();
    let n = 0;
    transaction(db, () => {
      const maj = db.prepare('UPDATE validations SET traitee_le = ? WHERE id = ? AND traitee_le IS NULL');
      for (const id of corps.ids) n += Number(maj.run(quand, id).changes);
    });
    return { ok: true, traitees: n };
  }, { agents: true });
}
