import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { demarrerApp } from './aide.js';

const EXEMPLE = JSON.parse(fs.readFileSync(new URL('../../agents/bilan.exemple.json', import.meta.url), 'utf8'));

let t;
before(async () => { t = await demarrerApp(); });
after(async () => { await t.fermer(); });

test('ingestion 🔑 : 401 sans jeton ou avec un mauvais jeton', async () => {
  let r = await t.post('/api/bilans', EXEMPLE);
  assert.equal(r.statut, 401);
  assert.equal(typeof r.corps.erreur, 'string');
  r = await t.post('/api/bilans', EXEMPLE, { enTetes: { Authorization: 'Bearer mauvais' } });
  assert.equal(r.statut, 401);
  r = await t.get('/api/agents/etat');
  assert.equal(r.statut, 401);
});

test('ingestion 🔑 : sans jeton dans l’environnement, le jeton généré est exigé', async () => {
  const sans = await demarrerApp({ jetonAgents: '' });
  try {
    let r = await sans.post('/api/bilans', EXEMPLE, { enTetes: { Authorization: 'Bearer x' } });
    assert.equal(r.statut, 401);
    const genere = sans.app.reglages.jetonAgents();
    assert.match(genere, /^[0-9a-f]{64}$/);
    r = await sans.post('/api/bilans', EXEMPLE, { enTetes: { Authorization: `Bearer ${genere}` } });
    assert.equal(r.statut, 200);
  } finally {
    await sans.fermer();
  }
});

test('ingestion, validations, réponse, ré-ingestion sans écraser une réponse', async () => {
  let r = await t.post('/api/bilans', EXEMPLE, { enTetes: t.agents });
  assert.equal(r.statut, 200);
  assert.deepEqual(r.corps, { ok: true, date: '2026-11-17', validations_creees: 3 });

  // Archive fichier
  assert.ok(fs.existsSync(path.join(t.dossier, 'bilans', '2026-11-17.json')));

  // Validations créées depuis les rappels a_valider
  const vals = (await t.get('/api/validations')).corps;
  assert.equal(vals.length, 3);
  assert.deepEqual(vals.map((v) => v.date), ['2026-11-19', '2026-11-24', '2026-11-25'], 'date la plus proche d\'abord');
  const rdv = vals.find((v) => v.id === 'rappel-rdv-1124');
  assert.equal(rdv.type, 'question');
  assert.equal(rdv.titre, 'Rendez-vous à confirmer');
  assert.equal(rdv.heure, '10:30');
  assert.equal(rdv.question, "L'ajouter à l'agenda ?");
  assert.equal(rdv.statut, 'en_attente');
  assert.equal(rdv.non_notifie, true);
  assert.equal(rdv.bilan_date, '2026-11-17');
  assert.deepEqual(rdv.source, { type: 'gmail', ref: 'msg-exemple-003' });
  assert.match(rdv.lien_agenda, /^https:\/\/calendar\.google\.com\/calendar\/render\?action=TEMPLATE/);
  assert.match(rdv.lien_agenda, /dates=20261124T103000%2F20261124T113000/);
  const colis = vals.find((v) => v.id === 'rappel-colis-1119');
  assert.equal(colis.type, 'rappel');
  assert.equal(colis.source.expediteur, 'Transporteur (exemple)');
  assert.match(colis.lien_agenda, /dates=20261119%2F20261120/);
  for (const champ of ['id', 'type', 'titre', 'detail', 'date', 'heure', 'question', 'statut', 'repondu_le', 'lien_agenda',
    'non_notifie', 'source', 'bilan_date', 'cree_le']) assert.ok(champ in rdv, champ);

  // Réponse à une validation
  r = await t.post('/api/validations/rappel-rdv-1124', { reponse: 'oui' });
  assert.equal(r.statut, 200);
  assert.equal(r.corps.statut, 'oui');
  assert.ok(r.corps.repondu_le);
  r = await t.post('/api/validations/rappel-rdv-1124', { reponse: 'non' });
  assert.equal(r.corps.statut, 'non', 'on peut changer d\'avis');
  assert.equal((await t.post('/api/validations/rappel-rdv-1124', { reponse: 'peut-être' })).statut, 400);
  assert.equal((await t.post('/api/validations/inconnue', { reponse: 'oui' })).statut, 404);

  assert.equal((await t.get('/api/validations')).corps.length, 2);
  assert.equal((await t.get('/api/validations?statut=repondues')).corps.length, 1);
  assert.equal((await t.get('/api/validations?statut=toutes')).corps.length, 3);
  assert.equal((await t.get('/api/validations?statut=autre')).statut, 400);

  // Ré-ingestion : la validation répondue n'est pas écrasée, les autres sont mises à jour
  const modifie = structuredClone(EXEMPLE);
  for (const rp of modifie.rappels) rp.question = 'Question modifiée ?';
  modifie.rappels.push({ id: 'rappel-nouveau', texte: 'Nouveau rappel', a_valider: true, notification: { envoyee: true } });
  r = await t.post('/api/bilans', modifie, { enTetes: t.agents });
  assert.equal(r.corps.validations_creees, 1);
  const toutes = (await t.get('/api/validations?statut=toutes')).corps;
  const rdv2 = toutes.find((v) => v.id === 'rappel-rdv-1124');
  assert.equal(rdv2.statut, 'non');
  assert.equal(rdv2.question, "L'ajouter à l'agenda ?");
  assert.equal(toutes.find((v) => v.id === 'rappel-colis-1119').question, 'Question modifiée ?');
  const nouveau = toutes.find((v) => v.id === 'rappel-nouveau');
  assert.equal(nouveau.non_notifie, false);
  assert.equal(nouveau.date, null);
  assert.equal(nouveau.lien_agenda, null);
  assert.deepEqual(nouveau.source, { type: 'agents' });

  // Agents : état puis traitement ; ensuite on ne peut plus changer d'avis
  r = await t.get('/api/agents/etat', { enTetes: t.agents });
  assert.equal(r.statut, 200);
  assert.deepEqual(r.corps.validations_repondues.map((v) => v.id), ['rappel-rdv-1124']);
  for (const k of ['taches', 'projets', 'idees', 'parametres']) assert.ok(k in r.corps);
  r = await t.post('/api/agents/validations/traitees', { ids: ['rappel-rdv-1124'] }, { enTetes: t.agents });
  assert.equal(r.corps.ok, true);
  assert.equal((await t.post('/api/validations/rappel-rdv-1124', { reponse: 'oui' })).statut, 409);
  assert.equal((await t.get('/api/agents/etat', { enTetes: t.agents })).corps.validations_repondues.length, 0);
});

test('lecture des bilans, lu idempotent, audio_url, erreurs', async () => {
  const hier = { ...structuredClone(EXEMPLE), date: '2026-11-16', genere_le: '2026-11-16T06:30:00+01:00', rappels: [] };
  await t.post('/api/bilans', hier, { enTetes: t.agents });

  let r = await t.get('/api/bilans');
  assert.equal(r.statut, 200);
  assert.deepEqual(r.corps.map((b) => b.date), ['2026-11-17', '2026-11-16']);
  assert.deepEqual(Object.keys(r.corps[0]).sort(), ['accroche', 'date', 'genere_le', 'lu_le', 'mot_du_jour']);
  assert.equal(r.corps[0].mot_du_jour, 'procrastination');
  assert.match(r.corps[0].accroche, /4 à 9 °C/);

  r = await t.get('/api/bilans/dernier');
  assert.equal(r.corps.date, '2026-11-17');
  assert.equal(r.corps.lu_le, null);
  assert.equal(r.corps.podcast.audio_url, undefined);

  fs.writeFileSync(path.join(t.dossier, 'audio', '2026-11-17.mp3'), Buffer.from('ID3 faux mp3'));
  r = await t.get('/api/bilans/2026-11-17');
  assert.equal(r.corps.podcast.audio_url, '/audio/2026-11-17.mp3');
  const audio = await t.get('/audio/2026-11-17.mp3', { brut: true });
  assert.equal(audio.statut, 200);
  assert.equal(audio.enTetes.get('content-type'), 'audio/mpeg');
  const partiel = await t.get('/audio/2026-11-17.mp3', { brut: true, enTetes: { Range: 'bytes=0-2' } });
  assert.equal(partiel.statut, 206);
  assert.equal(partiel.texte, 'ID3');

  r = await t.post('/api/bilans/2026-11-17/lu');
  assert.ok(r.corps.lu_le);
  const premier = r.corps.lu_le;
  await new Promise((res) => setTimeout(res, 1100));
  r = await t.post('/api/bilans/2026-11-17/lu');
  assert.equal(r.corps.lu_le, premier, 'garde la première lecture');
  assert.equal((await t.get('/api/bilans/2026-11-17')).corps.lu_le, premier);

  assert.equal((await t.get('/api/bilans/2026-11-01')).statut, 404);
  assert.equal((await t.get('/api/bilans/pas-une-date')).statut, 400);
  assert.equal((await t.post('/api/bilans/2026-11-01/lu')).statut, 404);
  assert.equal((await t.post('/api/bilans', { date: 'hier' }, { enTetes: t.agents })).statut, 400);
  assert.equal((await t.post('/api/bilans', '{pas du json', { enTetes: t.agents })).statut, 400);
});
