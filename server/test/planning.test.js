import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { demarrerApp } from './aide.js';
import { enMinutes } from '../src/dates.js';

let t;
before(async () => {
  t = await demarrerApp();
  const r = await t.put('/api/planning/travail', {
    plages: [
      { date: '2026-11-27', debut: '09:30', fin: '12:30' },
      { date: '2026-11-26', debut: '18:30', fin: '21:30', libelle: 'Service du soir' },
      { date: '2026-11-30', debut: '09:00', fin: '12:00' }, // au-delà de a_jour_jusqu_au : ignoré
    ],
    repos: ['2026-11-28'],
    a_jour_jusqu_au: '2026-11-28',
  });
  assert.deepEqual(r.corps, { ok: true });
});
after(async () => { await t.fermer(); });

function sansChevauchement(jour) {
  const occupes = [...jour.cours, ...jour.travail].map((p) => [enMinutes(p.debut) - 30, enMinutes(p.fin) + 30]);
  for (const e of jour.evenements) {
    if (!e.toute_journee && e.debut) occupes.push([enMinutes(e.debut), e.fin ? enMinutes(e.fin) : enMinutes(e.debut) + 60]);
  }
  for (const c of jour.creneaux_libres) {
    const [a, b] = [enMinutes(c.debut), enMinutes(c.fin)];
    assert.ok(b - a >= 15, `créneau ≥ 15 min (${jour.date} ${c.debut}-${c.fin})`);
    assert.ok(a >= 7 * 60 && b <= 22 * 60, `créneau dans 07:00-22:00 (${jour.date})`);
    for (const [x, y] of occupes) {
      assert.ok(b <= x || a >= y, `${jour.date} : créneau ${c.debut}-${c.fin} chevauche une occupation`);
    }
  }
}

test('planning : cours fixes, travail connu / repos / inconnu, créneaux libres, charge', async () => {
  const r = await t.get('/api/planning?debut=2026-11-23&jours=7');
  assert.equal(r.statut, 200);
  assert.equal(r.corps.a_jour_jusqu_au, '2026-11-28');
  const jours = Object.fromEntries(r.corps.jours.map((j) => [j.date, j]));
  assert.equal(r.corps.jours.length, 7);

  // Cours fixes
  assert.deepEqual(jours['2026-11-23'].cours.map((c) => `${c.debut}-${c.fin}`), ['14:00-18:00']); // lundi
  assert.deepEqual(jours['2026-11-25'].cours.map((c) => `${c.debut}-${c.fin}`), ['09:00-18:00']); // mercredi
  assert.deepEqual(jours['2026-11-28'].cours, []); // samedi
  assert.deepEqual(jours['2026-11-29'].cours, []); // dimanche
  assert.equal(jours['2026-11-27'].libelle, 'vendredi 27 novembre');

  // Travail
  assert.equal(jours['2026-11-27'].travail_statut, 'connu');
  assert.deepEqual(jours['2026-11-27'].travail, [{ debut: '09:30', fin: '12:30' }]);
  assert.deepEqual(jours['2026-11-26'].travail, [{ debut: '18:30', fin: '21:30', libelle: 'Service du soir' }]);
  assert.equal(jours['2026-11-28'].travail_statut, 'repos');
  assert.equal(jours['2026-11-29'].travail_statut, 'inconnu');
  assert.equal(jours['2026-11-29'].charge, 'inconnue');

  // Créneaux libres du vendredi : trajets de 30 min autour du travail et du cours
  assert.deepEqual(jours['2026-11-27'].creneaux_libres, [
    { debut: '07:00', fin: '09:00' }, { debut: '13:00', fin: '13:30' }, { debut: '18:30', fin: '22:00' },
  ]);
  assert.equal(jours['2026-11-27'].charge, 'chargee');
  assert.equal(jours['2026-11-26'].charge, 'tres_pleine'); // fin après 20:00
  assert.equal(jours['2026-11-28'].charge, 'vide');
  for (const j of r.corps.jours) sansChevauchement(j);

  // Au-delà de a_jour_jusqu_au : jamais d'horaire supposé
  const plus = await t.get('/api/planning?debut=2026-11-30&jours=2');
  assert.equal(plus.corps.jours[0].travail_statut, 'inconnu');
  assert.deepEqual(plus.corps.jours[0].travail, []);

  // Paramètres invalides
  assert.equal((await t.get('/api/planning?jours=32')).statut, 400);
  assert.equal((await t.get('/api/planning?debut=2026-13-01')).statut, 400);
  assert.equal((await t.get('/api/planning?maintenant=pas-iso')).statut, 400);
  const defaut = await t.get('/api/planning?maintenant=2026-11-27T10:00:00%2B01:00');
  assert.equal(defaut.corps.jours[0].date, '2026-11-27');
  assert.equal(defaut.corps.jours.length, 7);
});

test('planning : vacances et événements', async () => {
  const v = await t.post('/api/vacances', { debut: '2026-11-24', fin: '2026-11-25', libelle: 'Pont' });
  assert.equal(v.statut, 201);
  assert.match(v.corps.id, /^vac_/);
  const e = await t.post('/api/evenements', { titre: 'Dentiste', date: '2026-11-27', debut: '19:00', fin: '20:00', lieu: 'Paris' });
  assert.equal(e.statut, 201);
  assert.deepEqual({ ...e.corps, id: undefined }, {
    id: undefined, titre: 'Dentiste', date: '2026-11-27', debut: '19:00', fin: '20:00', toute_journee: false, lieu: 'Paris', source: 'manuel',
  });
  const tj = await t.post('/api/evenements', { titre: 'Anniversaire', date: '2026-11-27' });
  assert.equal(tj.corps.toute_journee, true);

  const r = await t.get('/api/planning?debut=2026-11-23&jours=7');
  const jours = Object.fromEntries(r.corps.jours.map((j) => [j.date, j]));
  assert.equal(jours['2026-11-24'].vacances, true);
  assert.deepEqual(jours['2026-11-24'].cours, []);
  assert.deepEqual(jours['2026-11-25'].cours, []);
  assert.equal(jours['2026-11-26'].vacances, false);
  assert.equal(jours['2026-11-27'].evenements.length, 2);
  assert.deepEqual(jours['2026-11-27'].creneaux_libres, [
    { debut: '07:00', fin: '09:00' }, { debut: '13:00', fin: '13:30' }, { debut: '18:30', fin: '19:00' }, { debut: '20:00', fin: '22:00' },
  ]);
  for (const j of r.corps.jours) sansChevauchement(j);

  assert.equal((await t.get('/api/vacances')).corps.length, 1);
  assert.equal((await t.post('/api/vacances', { debut: '2026-11-25', fin: '2026-11-24' })).statut, 400);
  assert.equal((await t.post('/api/evenements', { titre: 'X', date: '2026-11-27', debut: '10:00', fin: '09:00' })).statut, 400);
  assert.equal((await t.post('/api/evenements', { titre: 'X', date: '2026-11-27', debut: '25:00' })).statut, 400);
  assert.equal((await t.put('/api/planning/travail', { plages: [{ date: '2026-11-27', debut: '12:00', fin: '10:00' }], a_jour_jusqu_au: '2026-11-28' })).statut, 400);
  assert.equal((await t.put('/api/planning/travail', { plages: [{ date: '2026-11-27', debut: '09:00', fin: '10:00' }], repos: ['2026-11-27'], a_jour_jusqu_au: '2026-11-28' })).statut, 400);
  assert.equal((await t.put('/api/planning/travail', { plages: [] })).statut, 400);

  // Suppression de l'événement d'essai et des vacances (pour la suite)
  assert.deepEqual((await t.del(`/api/evenements/${tj.corps.id}`)).corps, { ok: true });
  assert.deepEqual((await t.del(`/api/vacances/${v.corps.id}`)).corps, { ok: true });
  assert.equal((await t.del(`/api/vacances/${v.corps.id}`)).statut, 404);
});

const accueil = async (heure) => (await t.get(`/api/accueil?maintenant=2026-11-27T${heure}:00%2B01:00`)).corps;

test('statut_actuel à plusieurs heures : nuit, trajet, travail, libre, cours, événement', async () => {
  let a = await accueil('05:00');
  assert.equal(a.statut_actuel.type, 'nuit');
  assert.equal(a.statut_actuel.suite, "Aujourd'hui : travail à 9 h 30");
  assert.equal(a.salutation, 'Bonjour');

  a = await accueil('09:10');
  assert.deepEqual(a.statut_actuel, { type: 'trajet', libelle: 'En trajet', lieu: null, depuis: '09:00', jusqu_a: '09:30', suite: 'Travail à 9 h 30' });

  a = await accueil('10:05');
  assert.deepEqual(a.statut_actuel, {
    type: 'travail', libelle: 'Au travail', lieu: null, depuis: '09:30', jusqu_a: '12:30', suite: 'Libre de 13 h à 13 h 30, puis cours à 14 h',
  });
  assert.equal(a.maintenant, '2026-11-27T10:05:00+01:00');
  assert.equal(a.date_libelle, 'vendredi 27 novembre');
  assert.deepEqual(a.prochains[0], { type: 'cours', titre: 'Cours', date: '2026-11-27', debut: '14:00', fin: '18:00', lieu: null, dans: 'dans 3 h 55' });
  assert.ok(a.prochains.length <= 6);
  assert.deepEqual(a.capture_planning, { demandee: true, message: "Ton planning de travail s'arrête demain, samedi 28 novembre." });
  assert.equal(a.aujourdhui.date, '2026-11-27');
  assert.equal(a.demain.date, '2026-11-28');
  assert.deepEqual(Object.keys(a.demain).sort(), Object.keys(a.aujourdhui).sort());
  assert.ok(Array.isArray(a.demain.creneaux_libres) && Array.isArray(a.demain.evenements));
  assert.equal(a.apres_demain.date, '2026-11-29');
  assert.deepEqual(Object.keys(a.apres_demain).sort(), Object.keys(a.aujourdhui).sort());

  a = await accueil('13:10');
  assert.deepEqual(a.statut_actuel, { type: 'libre', libelle: 'Libre', lieu: null, depuis: '13:00', jusqu_a: '13:30', suite: 'Cours à 14 h' });

  a = await accueil('15:00');
  assert.equal(a.statut_actuel.type, 'cours');
  assert.equal(a.statut_actuel.jusqu_a, '18:00');
  assert.equal(a.statut_actuel.suite, 'Libre de 18 h 30 à 19 h, puis Dentiste à 19 h');

  a = await accueil('19:30');
  assert.equal(a.statut_actuel.type, 'evenement');
  assert.equal(a.statut_actuel.libelle, 'Dentiste');
  assert.equal(a.salutation, 'Bonsoir');

  a = await accueil('21:00');
  assert.equal(a.statut_actuel.type, 'libre');
  assert.equal(a.statut_actuel.depuis, '20:00');

  a = await accueil('23:00');
  assert.equal(a.statut_actuel.type, 'nuit');
  assert.equal(a.statut_actuel.suite, 'Demain : rien de prévu');

  // Widget à la même heure que l'exemple du contrat
  const w = (await t.get('/api/widget?maintenant=2026-11-27T10:05:00%2B01:00')).corps;
  assert.equal(w.statut, "Au travail jusqu'à 12 h 30");
  assert.equal(w.prochain, 'Cours à 14 h');
  assert.equal(typeof w.a_valider, 'number');
  assert.equal(w.bilan_lu, false);
  assert.ok(Array.isArray(w.projets));
});

test('accueil : forme complète', async () => {
  const p = (await t.post('/api/projets', { titre: 'Actif', statut: 'en_cours', priorite: 'critique' })).corps;
  await t.post('/api/taches', { titre: 'Critique', priorite: 'critique', echeance: '2026-11-28' });
  await t.post('/api/taches', { titre: 'Rappel', priorite: 'rappel' });
  const a = await accueil('10:05');
  for (const k of ['maintenant', 'salutation', 'date_libelle', 'statut_actuel', 'bilan', 'meteo', 'prochains', 'aujourdhui', 'demain',
    'a_valider', 'taches_du_jour', 'projets_actifs', 'capture_planning']) assert.ok(k in a, k);
  assert.deepEqual(a.bilan, { date: '2026-11-27', disponible: false, lu: false, lu_le: null, accroche: null, mots: null, avec_texte: false, source: null });
  assert.equal(a.meteo, null);
  assert.deepEqual(a.taches_du_jour.map((x) => x.titre), ['Critique']);
  assert.deepEqual(a.projets_actifs, [{ id: p.id, titre: 'Actif', avancement: 0, priorite: 'critique', prochaine_action: null }]);
});
