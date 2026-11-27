import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { demarrerApp } from './aide.js';

let t;
before(async () => { t = await demarrerApp(); });
after(async () => { await t.fermer(); });

test('création, mise à jour, suppression d\'un projet et calcul de l\'avancement', async () => {
  const cree = await t.post('/api/projets', { titre: '  Portfolio  ', priorite: 'critique', echeance: '2026-12-06' });
  assert.equal(cree.statut, 201);
  const p = cree.corps;
  assert.match(p.id, /^prj_[a-z0-9]{8}$/);
  assert.equal(p.titre, 'Portfolio');
  assert.equal(p.statut, 'a_demarrer');
  assert.equal(p.avancement, 0);
  assert.equal(p.nb_taches, 0);
  for (const champ of ['description', 'prochaine_action', 'avancement_manuel']) assert.equal(p[champ], null);
  assert.ok(p.cree_le.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/));

  // Avancement manuel sans tâches
  let r = await t.patch(`/api/projets/${p.id}`, { avancement_manuel: 30, statut: 'en_cours', prochaine_action: 'Page À propos' });
  assert.equal(r.statut, 200);
  assert.equal(r.corps.avancement, 30);
  assert.equal(r.corps.statut, 'en_cours');

  // Avec des tâches, l'avancement est calculé
  const ids = [];
  for (const titre of ['A', 'B', 'C']) {
    const tc = await t.post('/api/taches', { titre, projet_id: p.id });
    assert.equal(tc.statut, 201);
    ids.push(tc.corps.id);
  }
  await t.patch(`/api/taches/${ids[0]}`, { fait: true });
  r = await t.get(`/api/projets/${p.id}`);
  assert.equal(r.corps.nb_taches, 3);
  assert.equal(r.corps.nb_faites, 1);
  assert.equal(r.corps.avancement, 33);
  assert.equal(r.corps.taches.length, 3);
  await t.patch(`/api/taches/${ids[1]}`, { fait: true });
  r = await t.get(`/api/projets/${p.id}`);
  assert.equal(r.corps.avancement, 67);

  // Validations
  assert.equal((await t.patch(`/api/projets/${p.id}`, { priorite: 'urgente' })).statut, 400);
  assert.equal((await t.patch(`/api/projets/${p.id}`, { titre: '' })).statut, 400);
  assert.equal((await t.patch(`/api/projets/${p.id}`, { avancement_manuel: 120 })).statut, 400);
  assert.equal((await t.patch(`/api/projets/${p.id}`, { echeance: '2026-02-30' })).statut, 400);
  const sansTitre = await t.post('/api/projets', { priorite: 'rappel' });
  assert.equal(sansTitre.statut, 400);
  assert.equal(typeof sansTitre.corps.erreur, 'string');
  assert.equal((await t.get('/api/projets?statut=nimporte')).statut, 400);

  // Filtre et tri
  const autre = (await t.post('/api/projets', { titre: 'Fini', priorite: 'critique', statut: 'termine' })).corps;
  const liste = (await t.get('/api/projets')).corps;
  assert.equal(liste[liste.length - 1].id, autre.id, 'les projets terminés sont en dernier');
  assert.deepEqual((await t.get('/api/projets?statut=en_cours')).corps.map((x) => x.id), [p.id]);

  // Suppression : les tâches du projet partent avec
  r = await t.del(`/api/projets/${p.id}`);
  assert.deepEqual(r.corps, { ok: true });
  assert.equal((await t.get(`/api/projets/${p.id}`)).statut, 404);
  assert.equal((await t.get(`/api/taches?projet=${p.id}`)).corps.length, 0);
  assert.equal((await t.del(`/api/projets/${p.id}`)).statut, 404);
});

test('tâches liées à un projet et tâches seules', async () => {
  const p = (await t.post('/api/projets', { titre: 'Projet tâches' })).corps;
  const liee = (await t.post('/api/taches', { titre: 'Liée', projet_id: p.id, priorite: 'critique', duree_min: 20 })).corps;
  const seule = (await t.post('/api/taches', { titre: 'Seule', echeance: '2026-11-30', note: 'note' })).corps;
  assert.match(seule.id, /^tch_/);
  assert.equal(seule.projet_id, null);
  assert.equal(seule.origine, 'appli');
  assert.equal(seule.fait, false);
  assert.equal(seule.fait_le, null);
  assert.equal(seule.priorite, 'important');
  assert.ok(seule.ordre > liee.ordre);

  assert.deepEqual((await t.get('/api/taches?projet=aucun')).corps.map((x) => x.id).includes(seule.id), true);
  assert.deepEqual((await t.get('/api/taches?projet=aucun')).corps.some((x) => x.id === liee.id), false);
  assert.deepEqual((await t.get(`/api/taches?projet=${p.id}`)).corps.map((x) => x.id), [liee.id]);

  // fait → fait_le ; défait → null
  let r = await t.patch(`/api/taches/${seule.id}`, { fait: true });
  assert.equal(r.corps.fait, true);
  assert.ok(r.corps.fait_le);
  assert.equal((await t.get('/api/taches?fait=1')).corps.some((x) => x.id === seule.id), true);
  assert.equal((await t.get('/api/taches?fait=0')).corps.some((x) => x.id === seule.id), false);
  r = await t.patch(`/api/taches/${seule.id}`, { fait: false });
  assert.equal(r.corps.fait_le, null);

  // Rattacher puis détacher
  r = await t.patch(`/api/taches/${seule.id}`, { projet_id: p.id });
  assert.equal(r.corps.projet_id, p.id);
  r = await t.patch(`/api/taches/${seule.id}`, { projet_id: null, ordre: 0 });
  assert.equal(r.corps.projet_id, null);
  assert.equal(r.corps.ordre, 0);

  // Erreurs
  assert.equal((await t.post('/api/taches', { titre: 'X', projet_id: 'prj_inconnu' })).statut, 400);
  assert.equal((await t.post('/api/taches', { titre: 'X', duree_min: 'dix' })).statut, 400);
  assert.equal((await t.post('/api/taches', { titre: 'x'.repeat(201) })).statut, 400);
  assert.equal((await t.patch(`/api/taches/${seule.id}`, { fait: 'oui' })).statut, 400);
  assert.equal((await t.patch('/api/taches/tch_inconnue', { fait: true })).statut, 404);
  assert.equal((await t.get('/api/taches?fait=2')).statut, 400);

  assert.deepEqual((await t.del(`/api/taches/${seule.id}`)).corps, { ok: true });
  assert.equal((await t.del(`/api/taches/${seule.id}`)).statut, 404);
});

test('idées : création, modification, conversion en projet et en tâche', async () => {
  const i = await t.post('/api/idees', { texte: 'Version sombre du portfolio', tags: ['design', ' design ', 'portfolio'] });
  assert.equal(i.statut, 201);
  assert.match(i.corps.id, /^ide_/);
  assert.deepEqual(i.corps.tags, ['design', 'portfolio']);
  assert.equal(i.corps.archivee, false);
  assert.equal(i.corps.convertie_en, null);

  const conv = await t.post(`/api/idees/${i.corps.id}/convertir`, { vers: 'projet', priorite: 'critique' });
  assert.equal(conv.statut, 200);
  assert.equal(conv.corps.idee.archivee, true);
  assert.deepEqual(conv.corps.idee.convertie_en, { type: 'projet', id: conv.corps.projet.id });
  assert.equal(conv.corps.projet.titre, 'Version sombre du portfolio');
  assert.equal(conv.corps.projet.priorite, 'critique');
  assert.equal((await t.get(`/api/projets/${conv.corps.projet.id}`)).statut, 200);
  assert.equal((await t.post(`/api/idees/${i.corps.id}/convertir`, { vers: 'tache' })).statut, 409);

  const j = (await t.post('/api/idees', { texte: 'Acheter des piles' })).corps;
  const conv2 = await t.post(`/api/idees/${j.id}/convertir`, { vers: 'tache' });
  assert.equal(conv2.corps.tache.titre, 'Acheter des piles');
  assert.equal(conv2.corps.idee.convertie_en.type, 'tache');
  assert.equal((await t.post(`/api/idees/${j.id}/convertir`, { vers: 'autre' })).statut, 409);

  const k = (await t.post('/api/idees', { texte: 'Garder' })).corps;
  assert.equal((await t.post(`/api/idees/${k.id}/convertir`, { vers: 'autre' })).statut, 400);
  const maj = await t.patch(`/api/idees/${k.id}`, { texte: 'Gardée', tags: ['a'], archivee: true });
  assert.equal(maj.corps.texte, 'Gardée');
  assert.equal(maj.corps.archivee, true);
  assert.equal((await t.get('/api/idees?archivee=0')).corps.some((x) => x.id === k.id), false);
  assert.equal((await t.get('/api/idees?archivee=1')).corps.some((x) => x.id === k.id), true);
  assert.equal((await t.post('/api/idees', { texte: '' })).statut, 400);
  assert.equal((await t.post('/api/idees', { texte: 'x', tags: 'pas une liste' })).statut, 400);
  assert.deepEqual((await t.del(`/api/idees/${k.id}`)).corps, { ok: true });
});
