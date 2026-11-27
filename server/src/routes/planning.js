// /api/planning, /api/planning/travail, /api/vacances, /api/evenements, /api/agenda/rafraichir
import { ecrireParametre, nouvelId, transaction } from '../db.js';
import { dateLocale, enMinutes, estDate } from '../dates.js';
import { ErreurHttp, reponse } from '../router.js';
import * as v from '../valider.js';
import { calculerJours, evenementSortie } from '../planning.js';
import { listerVacances } from '../modeles.js';

const err = (m) => new ErreurHttp(400, m);

export function enregistrer(r) {
  r.get('/api/planning', (ctx) => {
    const { db, query } = ctx;
    const maintenant = ctx.maintenant();
    const debut = query.get('debut') || dateLocale(maintenant);
    if (!estDate(debut)) throw err('« debut » doit être une date AAAA-MM-JJ valide');
    const brut = query.get('jours');
    const jours = brut === null || brut === '' ? 7 : Number(brut);
    if (!Number.isInteger(jours) || jours < 1 || jours > 31) throw err('« jours » doit être un entier entre 1 et 31');
    const res = calculerJours(db, debut, jours);
    return { a_jour_jusqu_au: res.aJour, jours: res.jours };
  });

  r.put('/api/planning/travail', ({ db, corps }) => {
    v.objet(corps);
    const plagesBrutes = corps.plages ?? [];
    const reposBruts = corps.repos ?? [];
    if (!Array.isArray(plagesBrutes)) throw err('« plages » doit être une liste');
    if (!Array.isArray(reposBruts)) throw err('« repos » doit être une liste de dates');
    if (plagesBrutes.length > 500 || reposBruts.length > 400) throw err('trop de plages ou de jours de repos');
    const aJour = v.date(corps.a_jour_jusqu_au, 'a_jour_jusqu_au', { requis: true });

    const plages = plagesBrutes.map((p, i) => {
      if (!p || typeof p !== 'object') throw err(`plages[${i}] doit être un objet`);
      const date = v.date(p.date, `plages[${i}].date`, { requis: true });
      const debut = v.heure(p.debut, `plages[${i}].debut`, { requis: true });
      const fin = v.heure(p.fin, `plages[${i}].fin`, { requis: true });
      if (enMinutes(fin) <= enMinutes(debut)) throw err(`plages[${i}] : la fin doit être après le début`);
      const libelle = v.texte(p.libelle, `plages[${i}].libelle`, { max: 100 }) ?? null;
      return { date, debut, fin, libelle };
    });
    const repos = [...new Set(reposBruts.map((d, i) => v.date(d, `repos[${i}]`, { requis: true })))];
    const datesPlages = new Set(plages.map((p) => p.date));
    for (const d of repos) {
      if (datesPlages.has(d)) throw err(`le ${d} ne peut pas être à la fois un jour de repos et un jour travaillé`);
    }

    transaction(db, () => {
      const dates = new Set([...datesPlages, ...repos]);
      const supprPlages = db.prepare('DELETE FROM travail_plages WHERE date = ?');
      const supprRepos = db.prepare('DELETE FROM travail_repos WHERE date = ?');
      for (const d of dates) { supprPlages.run(d); supprRepos.run(d); }
      const ins = db.prepare('INSERT INTO travail_plages (date, debut, fin, libelle) VALUES (?, ?, ?, ?)');
      for (const p of plages) ins.run(p.date, p.debut, p.fin, p.libelle);
      const insRepos = db.prepare('INSERT INTO travail_repos (date) VALUES (?)');
      for (const d of repos) insRepos.run(d);
      ecrireParametre(db, 'travail_a_jour_jusqu_au', aJour);
    });
    return { ok: true };
  });

  // ------------------------------------------------------------ Vacances
  r.get('/api/vacances', ({ db }) => listerVacances(db));

  r.post('/api/vacances', ({ db, corps }) => {
    v.objet(corps);
    const debut = v.date(corps.debut, 'debut', { requis: true });
    const fin = v.date(corps.fin, 'fin', { requis: true });
    if (fin < debut) throw err('« fin » doit être le même jour ou après « debut »');
    const libelle = v.texte(corps.libelle, 'libelle', { max: 100 }) ?? 'Vacances';
    const id = nouvelId('vac');
    db.prepare('INSERT INTO vacances (id, debut, fin, libelle) VALUES (?, ?, ?, ?)').run(id, debut, fin, libelle);
    return reponse(201, { id, debut, fin, libelle });
  });

  r.delete('/api/vacances/:id', ({ db, params }) => {
    const res = db.prepare('DELETE FROM vacances WHERE id = ?').run(params.id);
    if (!res.changes) throw new ErreurHttp(404, 'vacances introuvables');
    return { ok: true };
  });

  // ------------------------------------------------------------ Événements
  r.post('/api/evenements', ({ db, corps }) => {
    v.objet(corps);
    const titre = v.texte(corps.titre, 'titre', { requis: true, max: 200 });
    const date = v.date(corps.date, 'date', { requis: true });
    let debut = v.heure(corps.debut, 'debut') ?? null;
    let fin = v.heure(corps.fin, 'fin') ?? null;
    const lieu = v.texte(corps.lieu, 'lieu', { max: 200 }) ?? null;
    let touteJournee = v.booleen(corps.toute_journee, 'toute_journee');
    if (touteJournee === undefined) touteJournee = !debut;
    if (touteJournee) {
      debut = null;
      fin = null;
    } else {
      if (!debut) throw err('« debut » est obligatoire si l\'événement n\'est pas sur toute la journée');
      if (fin && enMinutes(fin) <= enMinutes(debut)) throw err('« fin » doit être après « debut »');
    }
    const id = nouvelId('evt');
    db.prepare(`INSERT INTO evenements (id, titre, date, debut, fin, toute_journee, lieu, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'manuel')`).run(id, titre, date, debut, fin, touteJournee ? 1 : 0, lieu);
    return reponse(201, evenementSortie(db.prepare('SELECT * FROM evenements WHERE id = ?').get(id)));
  });

  r.delete('/api/evenements/:id', ({ db, params }) => {
    const e = db.prepare('SELECT source FROM evenements WHERE id = ?').get(params.id);
    if (!e) throw new ErreurHttp(404, 'événement introuvable');
    if (e.source !== 'manuel') throw err('seuls les événements ajoutés à la main peuvent être supprimés');
    db.prepare('DELETE FROM evenements WHERE id = ?').run(params.id);
    return { ok: true };
  });

  r.post('/api/agenda/rafraichir', async ({ app }) => app.rafraichirAgenda());
}
