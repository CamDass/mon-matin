// /api/planning, /api/planning/travail, /api/vacances, /api/evenements, /api/agenda/rafraichir
import { dateLocale, enMinutes, estDate } from '../dates.js';
import { ErreurHttp, reponse } from '../router.js';
import * as v from '../valider.js';
import { ajouterVacances, calculerJours, enregistrerTravail } from '../planning.js';
import { fournisseurAgenda } from '../agenda-ecriture.js';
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
    const res = calculerJours(db, debut, jours, dateLocale(maintenant));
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
    const inconnusBruts = corps.inconnus ?? [];
    if (!Array.isArray(inconnusBruts) || inconnusBruts.length > 400) throw err('« inconnus » doit être une liste de dates');
    const inconnus = [...new Set(inconnusBruts.map((d, i) => v.date(d, `inconnus[${i}]`, { requis: true })))];
    const datesPlages = new Set(plages.map((p) => p.date));
    for (const d of repos) {
      if (datesPlages.has(d)) throw err(`le ${d} ne peut pas être à la fois un jour de repos et un jour travaillé`);
    }

    enregistrerTravail(db, { plages, repos, inconnus, aJour });
    return { ok: true };
  });

  // ------------------------------------------------------------ Vacances
  r.get('/api/vacances', ({ db }) => listerVacances(db));

  r.post('/api/vacances', ({ db, corps }) => {
    v.objet(corps);
    const debut = v.date(corps.debut, 'debut', { requis: true });
    const fin = v.date(corps.fin, 'fin', { requis: true });
    const libelle = v.texte(corps.libelle, 'libelle', { max: 100 }) ?? undefined;
    return reponse(201, ajouterVacances(db, { debut, fin, libelle }));
  });

  r.delete('/api/vacances/:id', ({ db, params }) => {
    const res = db.prepare('DELETE FROM vacances WHERE id = ?').run(params.id);
    if (!res.changes) throw new ErreurHttp(404, 'vacances introuvables');
    return { ok: true };
  });

  // ------------------------------------------------------------ Événements
  // Création et suppression passent par le fournisseur d'agenda (Google si configuré, sinon l'appli).
  r.post('/api/evenements', async ({ db, corps, app }) => {
    v.objet(corps);
    const agenda = fournisseurAgenda(db, undefined, { google: () => app.clientGoogle() });
    return reponse(201, await agenda.creer({
      duree_defaut: false, // l'agenda de l'appli garde un événement sans fin (Google, lui, impose 1 h)
      titre: v.texte(corps.titre, 'titre', { requis: true, max: 200 }),
      date: v.date(corps.date, 'date', { requis: true }),
      debut: v.heure(corps.debut, 'debut') ?? null,
      fin: v.heure(corps.fin, 'fin') ?? null,
      lieu: v.texte(corps.lieu, 'lieu', { max: 200 }) ?? null,
      toute_journee: v.booleen(corps.toute_journee, 'toute_journee'),
    }));
  });

  r.delete('/api/evenements/:id', async ({ db, params, app }) => {
    const agenda = fournisseurAgenda(db, undefined, { google: () => app.clientGoogle() });
    await agenda.supprimer(params.id);
    return { ok: true };
  });

  // Relit les flux iCal et, si Google est configuré, Google Agenda.
  r.post('/api/agenda/rafraichir', async ({ app }) => {
    const { ok, evenements, erreurs: erreursIcs } = await app.rafraichirAgenda();
    const ics = { ok, evenements, erreurs: erreursIcs };
    if (!app.googleConfigure()) return ics;
    const g = await app.synchroniserGoogle();
    if (!g) return ics;
    const aIcs = app.reglages.icsFlux().length > 0;
    const erreurs = [...(aIcs ? ics.erreurs : []), ...g.erreurs];
    return { ok: true, evenements: (aIcs ? ics.evenements : 0) + g.nombre, erreurs };
  });
}
