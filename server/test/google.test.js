// Google Agenda (compte de service) avec un faux Google : clé RSA générée ici, JWT vérifié avec la clé publique,
// synchro, genres travail / cours, écriture et annulation par l'assistant, panne puis renvoi. Aucun vrai réseau.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { demarrerApp } from './aide.js';
import {
  EMAIL, fausseCle, fauxGoogle, horaire, journee,
} from './faux-google.js';
import { fournisseurAgenda } from '../src/agenda-ecriture.js';
import { lignesDepuisGoogle } from '../src/synchro-google.js';

const MAINTENANT = new Date('2026-12-07T09:12:00+01:00');
const PRINCIPAL = 'moi@example.org';
const TRAVAIL = 'travail@group.calendar.google.com';
const COURS = 'cours@group.calendar.google.com';
const CLE = fausseCle();

/** Appli + faux Google ; `calendriers` : { id: { evenements, lectureSeule } }. Google est configuré (principal, et les autres si demandés). */
async function monter({ calendriers = { [PRINCIPAL]: {} }, agendas = { principal: PRINCIPAL }, taillePage } = {}) {
  const g = fauxGoogle(CLE, { calendriers, taillePage });
  const t = await demarrerApp({ fetch: g.fetch, horlogeGoogle: () => MAINTENANT, horlogeAssistant: () => MAINTENANT });
  const r = await t.put('/api/reglages/google', { cle_json: CLE.json, agendas });
  assert.equal(r.statut, 200, r.texte);
  const agenda = () => fournisseurAgenda(t.db, undefined, { google: () => t.app.clientGoogle() });
  const lignes = (sql = '', ...p) => t.db.prepare(`SELECT * FROM evenements WHERE source = 'google' ${sql}`).all(...p);
  return { t, g, agenda, lignes };
}

// ------------------------------------------------------------------ Réglages et clé

test('google : la clé n’est jamais renvoyée, l’adresse oui ; clé enregistrée même si un agenda échoue', async () => {
  const g = fauxGoogle(CLE, { calendriers: { [PRINCIPAL]: {} } });
  const t = await demarrerApp({ fetch: g.fetch, horlogeGoogle: () => MAINTENANT });
  try {
    assert.deepEqual((await t.get('/api/reglages/google')).corps, {
      configure: false, client_email: null, agendas: { principal: null, travail: null, cours: null }, derniere: null,
    });
    // Sans clé : refus. Clé invalide : refus, sans jamais répéter la clé.
    assert.equal((await t.put('/api/reglages/google', { agendas: { principal: PRINCIPAL } })).statut, 400);
    assert.match((await t.put('/api/reglages/google', { cle_json: 'pas du json' })).corps.erreur, /JSON/);
    assert.match((await t.put('/api/reglages/google', { cle_json: JSON.stringify({ type: 'authorized_user' }) })).corps.erreur, /service_account/);
    const abimee = JSON.stringify({ ...JSON.parse(CLE.json), private_key: '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----' });
    const refus = await t.put('/api/reglages/google', { cle_json: abimee });
    assert.equal(refus.statut, 400);
    assert.match(refus.corps.erreur, /illisible/);
    assert.ok(!refus.texte.includes('AAAA'));

    // Un agenda inexistant : la clé est quand même gardée, le résultat dit à qui partager.
    const r = await t.put('/api/reglages/google', { cle_json: CLE.json, agendas: { principal: PRINCIPAL, travail: 'inconnu@example.org' } });
    assert.equal(r.statut, 200);
    assert.deepEqual(r.corps.resultats.principal, { ok: true });
    assert.equal(r.corps.resultats.travail.ok, false);
    assert.ok(r.corps.resultats.travail.erreur.includes(`pas partagé avec ${EMAIL}`));
    for (const texte of [r.texte, (await t.get('/api/reglages/google')).texte, (await t.get('/api/reglages')).texte]) {
      assert.ok(!/PRIVATE KEY|private_key|jeton-fictif|token_uri|project_id/.test(texte), 'aucun secret dans les réponses');
    }
    const etat = (await t.get('/api/reglages/google')).corps;
    assert.equal(etat.configure, true);
    assert.equal(etat.client_email, EMAIL);
    assert.deepEqual(etat.agendas, { principal: PRINCIPAL, travail: 'inconnu@example.org', cours: null });
    // Seuls client_email et private_key sont gardés ; la clé est facultative aux envois suivants.
    const stocke = JSON.parse(t.db.prepare("SELECT valeur FROM parametres WHERE cle = 'google'").get().valeur);
    assert.deepEqual(Object.keys(stocke).sort(), ['agendas', 'client_email', 'private_key']);
    const r2 = await t.put('/api/reglages/google', { agendas: { travail: null } });
    assert.equal(r2.statut, 200);
    assert.equal(r2.corps.agendas.travail, null);
    assert.equal(r2.corps.agendas.principal, PRINCIPAL);
    // Agendas identiques : refusé.
    assert.equal((await t.put('/api/reglages/google', { agendas: { cours: PRINCIPAL } })).statut, 400);
  } finally {
    await t.fermer();
  }
});

test('google : jeton JWT RS256 vérifié, gardé en mémoire, un seul nouvel essai sur 401', async () => {
  const { t, g } = await monter();
  try {
    assert.equal(g.etat.jetons, 1, 'le test d’accès a demandé un jeton (JWT valide : sinon le faux Google répond 400)');
    await t.app.synchroniserGoogle();
    await t.app.synchroniserGoogle();
    assert.equal(g.etat.jetons, 1, 'jeton réutilisé');
    g.etat.expirerJeton = true;
    await t.app.synchroniserGoogle();
    assert.equal(g.etat.jetons, 2, 'un 401 → un nouveau jeton, puis ça passe');
    // Mauvaise clé publique côté Google : le jeton est refusé avec un message clair.
    const autre = fauxGoogle(fausseCle(), { calendriers: { [PRINCIPAL]: {} } });
    const t2 = await demarrerApp({ fetch: autre.fetch });
    try {
      const r = await t2.put('/api/reglages/google', { cle_json: CLE.json, agendas: { principal: PRINCIPAL } });
      assert.equal(r.corps.resultats.principal.ok, false);
      assert.match(r.corps.resultats.principal.erreur, /refusé la clé/);
    } finally { await t2.fermer(); }
  } finally {
    await t.fermer();
  }
});

test('google : erreurs claires (API non activée, droit d’écriture, quota, réseau)', async () => {
  const { t, g } = await monter({ calendriers: { [PRINCIPAL]: {}, lecture: { lectureSeule: true } } });
  try {
    g.etat.api403 = true;
    let r = await t.put('/api/reglages/google', { agendas: { principal: PRINCIPAL } });
    assert.match(r.corps.resultats.principal.erreur, /Google Calendar API/);
    g.etat.api403 = false;
    g.etat.panne = 'quota';
    r = await t.put('/api/reglages/google', { agendas: { principal: PRINCIPAL } });
    assert.match(r.corps.resultats.principal.erreur, /quota/);
    g.etat.panne = 'reseau';
    r = await t.put('/api/reglages/google', { agendas: { principal: PRINCIPAL } });
    assert.match(r.corps.resultats.principal.erreur, /injoignable/);
    g.etat.panne = null;
    // Écriture refusée sur un agenda partagé en lecture seule : refus clair, rien en local.
    await t.put('/api/reglages/google', { agendas: { principal: 'lecture' } });
    const e = await t.post('/api/evenements', { titre: 'Refusé', date: '2026-12-10', debut: '10:00' });
    assert.equal(e.statut, 502);
    assert.match(e.corps.erreur, /Droit d'écriture manquant/);
    assert.ok(e.corps.erreur.includes(EMAIL));
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM evenements WHERE titre = 'Refusé'").get().n, 0);
  } finally {
    await t.fermer();
  }
});

// ------------------------------------------------------------------ Lecture

test('synchro : pagination, id local stable, refusés / annulés ignorés, multi-jours, fuseau, agenda en erreur', async () => {
  const evenements = [
    horaire('e1', 'Dentiste', '2026-12-10T15:00:00+01:00', '2026-12-10T16:00:00+01:00', { location: 'Cabinet fictif' }),
    horaire('e2', 'Appel UTC', '2026-12-09T08:00:00Z', '2026-12-09T09:00:00Z'),
    journee('e3', 'Congrès', '2026-12-14', '2026-12-17'),
    horaire('e4', 'Nuit blanche', '2026-12-12T22:00:00+01:00', '2026-12-13T02:00:00+01:00'),
    horaire('e5', 'Refusé', '2026-12-11T10:00:00+01:00', '2026-12-11T11:00:00+01:00', { attendees: [{ self: true, responseStatus: 'declined' }, { responseStatus: 'accepted' }] }),
    horaire('e6', 'Annulé', '2026-12-11T12:00:00+01:00', '2026-12-11T13:00:00+01:00', { status: 'cancelled' }),
    horaire('e7', 'Accepté', '2026-12-11T14:00:00+01:00', '2026-12-11T15:00:00+01:00', { attendees: [{ self: true, responseStatus: 'accepted' }] }),
    horaire('e8', 'Hors fenêtre', '2027-06-10T10:00:00+02:00', '2027-06-10T11:00:00+02:00'),
  ];
  const { t, g, lignes } = await monter({ calendriers: { [PRINCIPAL]: { evenements } }, taillePage: 2 });
  try {
    const r = await t.post('/api/agenda/rafraichir', {});
    assert.equal(r.statut, 200);
    assert.deepEqual(r.corps.erreurs, [], 'pas de message « aucun flux iCal » quand Google est configuré');
    assert.ok(g.etat.appels.filter((a) => a.startsWith('GET')).length >= 4, 'pages suivies (2 par page)');
    const vue = lignes().map((l) => `${l.titre}|${l.date}|${l.debut}|${l.fin}|${l.toute_journee}|${l.lieu ?? ''}`).sort();
    assert.deepEqual(vue, [
      'Accepté|2026-12-11|14:00|15:00|0|',
      'Appel UTC|2026-12-09|09:00|10:00|0|',
      'Congrès|2026-12-14|null|null|1|',
      'Congrès|2026-12-15|null|null|1|',
      'Congrès|2026-12-16|null|null|1|',
      'Dentiste|2026-12-10|15:00|16:00|0|Cabinet fictif',
      'Nuit blanche|2026-12-12|22:00|23:59|0|',
      'Nuit blanche|2026-12-13|00:00|02:00|0|',
    ].sort().map((x) => x.replace(/\|null/g, '|null')));
    assert.equal(r.corps.evenements, 8);
    assert.ok(lignes().every((l) => l.google_agenda === PRINCIPAL && l.genre === 'evenement' && l.source === 'google'));

    // Id local conservé d'une synchro à l'autre (même google_id + date), même quand l'événement est modifié chez Google.
    const ids = Object.fromEntries(lignes().map((l) => [`${l.google_id}|${l.date}`, l.id]));
    g.calendrier(PRINCIPAL).evenements.get('e1').summary = 'Dentiste (déplacé)';
    g.calendrier(PRINCIPAL).evenements.delete('e7');
    await t.app.synchroniserGoogle();
    const apres = Object.fromEntries(lignes().map((l) => [`${l.google_id}|${l.date}`, l]));
    assert.equal(apres['e1|2026-12-10'].id, ids['e1|2026-12-10']);
    assert.equal(apres['e1|2026-12-10'].titre, 'Dentiste (déplacé)');
    assert.equal(apres['e3|2026-12-15'].id, ids['e3|2026-12-15']);
    assert.ok(!apres['e7|2026-12-11'], 'supprimé chez Google : disparu');

    // Un agenda en erreur garde ses événements précédents.
    g.etat.panne = 503;
    const d = await t.app.synchroniserGoogle();
    assert.equal(d.ok, false);
    assert.match(d.erreurs[0], /agenda principal/);
    assert.equal(lignes().length, 7);
    const etat = (await t.get('/api/reglages/google')).corps.derniere;
    assert.equal(etat.ok, false);
    assert.equal(etat.erreurs.length, 1);
    g.etat.panne = null;
    assert.equal((await t.post('/api/reglages/google/synchroniser', {})).corps.derniere.ok, true);
  } finally {
    await t.fermer();
  }
});

test('lignesDepuisGoogle : journée entière (fin exclusive) et événement à cheval sur plusieurs jours', () => {
  const de = '2026-12-01';
  const a = '2026-12-31';
  assert.equal(lignesDepuisGoogle(journee('x', 'Un jour', '2026-12-05', '2026-12-06'), { de, a }).length, 1);
  assert.deepEqual(lignesDepuisGoogle(horaire('y', 'Trois jours', '2026-12-05T20:00:00+01:00', '2026-12-07T08:00:00+01:00'), { de, a })
    .map((l) => `${l.date} ${l.debut}-${l.fin}`), ['2026-12-05 20:00-23:59', '2026-12-06 00:00-23:59', '2026-12-07 00:00-08:00']);
  // Se termine pile à minuit : pas de ligne vide le lendemain.
  assert.deepEqual(lignesDepuisGoogle(horaire('z', 'Jusqu’à minuit', '2026-12-05T20:00:00+01:00', '2026-12-06T00:00:00+01:00'), { de, a })
    .map((l) => `${l.date} ${l.debut}-${l.fin}`), ['2026-12-05 20:00-23:59']);
});

test('doublons : un événement de l’ICS déjà dans Google (même UID, même jour) n’apparaît qu’une fois, sans suppression', async () => {
  const { t, lignes } = await monter({ calendriers: { [PRINCIPAL]: { evenements: [
    horaire('abc', 'Dentiste', '2026-12-10T15:00:00+01:00', '2026-12-10T16:00:00+01:00'),
  ] } } });
  try {
    t.db.prepare("INSERT INTO evenements (id, titre, date, debut, fin, source, flux, uid) VALUES ('evt_ics_dup', 'Dentiste', '2026-12-10', '15:00', '16:00', 'ics', 'f', 'abc@google.com')").run();
    t.db.prepare("INSERT INTO evenements (id, titre, date, debut, fin, source, flux, uid) VALUES ('evt_ics_seul', 'Seulement ICS', '2026-12-10', '18:00', '19:00', 'ics', 'f', 'autre@x')").run();
    await t.app.synchroniserGoogle();
    const jour = (await t.get('/api/planning?debut=2026-12-10&jours=1&maintenant=2026-12-07T09:00')).corps.jours[0];
    assert.deepEqual(jour.evenements.map((e) => `${e.titre}|${e.source}`), ['Dentiste|google', 'Seulement ICS|ics']);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM evenements WHERE source = 'ics'").get().n, 2, 'la ligne ICS n’est pas supprimée');
    assert.equal(lignes().length, 1);
    // Si l'événement disparaît de Google, celui de l'ICS réapparaît.
    t.db.prepare("DELETE FROM evenements WHERE source = 'google'").run();
    const jour2 = (await t.get('/api/planning?debut=2026-12-10&jours=1&maintenant=2026-12-07T09:00')).corps.jours[0];
    assert.equal(jour2.evenements.length, 2);
  } finally {
    await t.fermer();
  }
});

// ------------------------------------------------------------------ Travail et cours

test('agendas Travail et Cours : plages du planning, remplacement jusqu’au dernier événement, vacances, statut', async () => {
  const { t, lignes } = await monter({
    calendriers: {
      [PRINCIPAL]: { evenements: [horaire('p1', 'Dentiste', '2026-12-08T17:00:00+01:00', '2026-12-08T18:00:00+01:00')] },
      [TRAVAIL]: { evenements: [
        horaire('t1', 'Caisse', '2026-12-08T08:00:00+01:00', '2026-12-08T12:00:00+01:00', { location: 'Magasin fictif' }),
        horaire('t2', 'Travail', '2026-12-10T14:00:00+01:00', '2026-12-10T18:00:00+01:00'),
        journee('t3', 'Férié', '2026-12-25', '2026-12-26'),
      ] },
      [COURS]: { evenements: [
        horaire('c1', 'Réseaux', '2026-12-08T09:00:00+01:00', '2026-12-08T11:00:00+01:00', { location: 'Salle 4' }),
        horaire('c2', 'Systèmes', '2026-12-09T14:00:00+01:00', '2026-12-09T17:00:00+01:00'),
      ] },
    },
    agendas: { principal: PRINCIPAL, travail: TRAVAIL, cours: COURS },
  });
  try {
    await t.app.synchroniserGoogle();
    assert.deepEqual([...new Set(lignes().map((l) => l.genre))].sort(), ['cours', 'evenement', 'travail']);
    const q = '/api/planning?debut=2026-12-07&jours=6&maintenant=2026-12-07T09:00';
    const res = (await t.get(q)).corps;
    const j = Object.fromEntries(res.jours.map((x) => [x.date, x]));
    assert.equal(res.a_jour_jusqu_au, '2026-12-10', 'le planning compte comme connu jusqu’au dernier événement horaire Travail');
    // Lundi 7 : aucun événement Cours ce jour → pas de cours (au lieu des cours fixes) ; pas d'événement Travail → repos.
    assert.deepEqual(j['2026-12-07'].cours, []);
    assert.equal(j['2026-12-07'].travail_statut, 'repos');
    assert.deepEqual(j['2026-12-08'].cours, [{ debut: '09:00', fin: '11:00', libelle: 'Réseaux', lieu: 'Salle 4' }]);
    assert.deepEqual(j['2026-12-08'].travail, [{ debut: '08:00', fin: '12:00', libelle: 'Caisse', lieu: 'Magasin fictif' }]);
    assert.equal(j['2026-12-08'].travail_statut, 'connu');
    assert.deepEqual(j['2026-12-08'].evenements.map((e) => e.titre), ['Dentiste'], 'plages absentes des événements');
    assert.deepEqual(j['2026-12-09'].cours.map((c) => c.libelle), ['Systèmes']);
    // Jeudi 10 : au-delà du dernier cours Google → cours fixes inchangés ; travail Google.
    assert.deepEqual(j['2026-12-10'].cours, [{ debut: '14:00', fin: '18:00', libelle: 'Cours' }]);
    assert.deepEqual(j['2026-12-10'].travail.map((p) => p.debut), ['14:00']);
    assert.equal(j['2026-12-09'].travail_statut, 'repos', 'jour sans événement Travail avant le dernier = repos');
    assert.equal(j['2026-12-11'].travail_statut, 'inconnu', 'au-delà du dernier événement : comportement d’avant');

    // Vacances : suppriment les cours FIXES, pas ceux de Google.
    await t.post('/api/vacances', { debut: '2026-12-08', fin: '2026-12-11' });
    const v = Object.fromEntries((await t.get(q)).corps.jours.map((x) => [x.date, x]));
    assert.equal(v['2026-12-08'].cours.length, 1);
    assert.deepEqual(v['2026-12-10'].cours, []);

    // Statut et prochains éléments gardent le titre.
    const acc = (await t.get('/api/accueil?maintenant=2026-12-09T15:00')).corps;
    assert.deepEqual([acc.statut_actuel.type, acc.statut_actuel.libelle], ['cours', 'En cours · Systèmes']);
    const acc2 = (await t.get('/api/accueil?maintenant=2026-12-08T07:00')).corps;
    const caisse = acc2.prochains.find((p) => p.type === 'travail');
    assert.deepEqual([caisse.titre, caisse.lieu], ['Caisse', 'Magasin fictif']);
    assert.equal(acc2.capture_planning.demandee, false, 'plus de capture réclamée pour les jours couverts par Travail');
    // Un statut « Au travail » sans titre générique.
    const acc3 = (await t.get('/api/accueil?maintenant=2026-12-10T15:00')).corps;
    assert.equal(acc3.statut_actuel.libelle, 'Au travail');

    // Sans Cours ni Travail configurés : le comportement d'avant revient (événements Google retirés).
    await t.put('/api/reglages/google', { agendas: { travail: null, cours: null } });
    await t.app.synchroniserGoogle();
    assert.deepEqual([...new Set(lignes().map((l) => l.genre))], ['evenement']);
    const apres = (await t.get(q)).corps;
    assert.deepEqual(apres.jours[0].cours, [{ debut: '14:00', fin: '18:00', libelle: 'Cours' }]);
    assert.equal(apres.a_jour_jusqu_au, null);
  } finally {
    await t.fermer();
  }
});

// ------------------------------------------------------------------ Écriture

const JETON_CLAUDE = 'sk-ant-oat01-jeton-de-test-fictif';

/** Une note confiée à l'assistant avec des réponses de faux Claude par niveau. */
async function confier(t, dossier, texte, table) {
  fs.writeFileSync(path.join(dossier, 'reponses.json'), JSON.stringify(table));
  const avant = process.env.FAUX_CLAUDE_REPONSES;
  process.env.FAUX_CLAUDE_REPONSES = path.join(dossier, 'reponses.json');
  try {
    const r = await t.post('/api/notes', { texte });
    assert.equal(r.statut, 201);
    await t.app.assistantNote.inactif();
    return { note: r.corps, etat: (await t.get(`/api/notes/${r.corps.id}/assistant`)).corps };
  } finally {
    if (avant === undefined) delete process.env.FAUX_CLAUDE_REPONSES; else process.env.FAUX_CLAUDE_REPONSES = avant;
  }
}
const demande = (texte) => ({ domaine: 'agenda', texte });

test('assistant : créer, déplacer, modifier, supprimer dans Google, puis annuler chaque note', async () => {
  const { t, g, lignes } = await monter();
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-matin-google-'));
  try {
    await t.post('/api/installation/claude/jeton', { jeton: JETON_CLAUDE });
    const dansGoogle = () => g.evenements(PRINCIPAL);

    // Création
    const c = await confier(t, dossier, 'Dentiste jeudi à 15h', {
      routeur: { demandes: [demande('Créer Dentiste jeudi 15h')] },
      'choix-agenda': { operation: 'creer', cibles: [], certitude: 0.9 },
      'params-agenda': { titre: 'Dentiste', date: '2026-12-10', debut: '15:00' },
    });
    assert.equal(c.etat.etat, 'fait');
    assert.equal(c.etat.actions[0].libelle, 'Événement ajouté : Dentiste → jeu. 10 déc. 15 h (Google)');
    assert.equal(dansGoogle().length, 1);
    const ev = dansGoogle()[0];
    assert.deepEqual([ev.summary, ev.start.dateTime, ev.start.timeZone, ev.end.dateTime], ['Dentiste', '2026-12-10T15:00:00', 'Europe/Paris', '2026-12-10T16:00:00']);
    const ligne = lignes()[0];
    assert.deepEqual([ligne.source, ligne.google_id, ligne.google_agenda, ligne.google_a_pousser], ['google', ev.id, PRINCIPAL, 0]);
    const id = ligne.id;

    // Déplacement, puis annulation
    const d = await confier(t, dossier, 'Décale le dentiste à vendredi 10h30', {
      routeur: { demandes: [demande('Déplacer Dentiste vendredi 10h30')] },
      'choix-agenda': { operation: 'deplacer', cibles: [id], certitude: 0.95 },
      'params-agenda': { date: '2026-12-11', debut: '10:30' },
    });
    assert.equal(d.etat.actions[0].libelle, 'Événement déplacé : Dentiste → ven. 11 déc. 10 h 30');
    assert.deepEqual([dansGoogle()[0].start.dateTime, dansGoogle()[0].end.dateTime], ['2026-12-11T10:30:00', '2026-12-11T11:30:00']);
    assert.deepEqual([lignes()[0].date, lignes()[0].debut], ['2026-12-11', '10:30']);
    assert.equal((await t.post(`/api/notes/${d.note.id}/annuler`, {})).statut, 200);
    assert.equal(dansGoogle()[0].start.dateTime, '2026-12-10T15:00:00');
    assert.deepEqual([lignes()[0].date, lignes()[0].debut], ['2026-12-10', '15:00']);

    // Modification (titre + lieu), puis annulation
    const m = await confier(t, dossier, 'Le dentiste, c’est chez Martin', {
      routeur: { demandes: [demande('Renommer Dentiste et lieu Cabinet Martin')] },
      'choix-agenda': { operation: 'modifier', cibles: [id], certitude: 0.9 },
      'params-agenda': { titre: 'Dentiste Martin', lieu: 'Cabinet Martin' },
    });
    assert.equal(m.etat.actions[0].libelle, 'Événement modifié : Dentiste Martin');
    assert.deepEqual([dansGoogle()[0].summary, dansGoogle()[0].location], ['Dentiste Martin', 'Cabinet Martin']);
    await t.post(`/api/notes/${m.note.id}/annuler`, {});
    assert.deepEqual([dansGoogle()[0].summary, dansGoogle()[0].location], ['Dentiste', undefined]);
    assert.deepEqual([lignes()[0].titre, lignes()[0].lieu], ['Dentiste', null]);

    // Suppression, puis annulation : l'événement revient chez Google et garde son id local
    const s = await confier(t, dossier, 'Supprime le dentiste', {
      routeur: { demandes: [demande('Supprimer Dentiste')] },
      'choix-agenda': { operation: 'supprimer', cibles: [id], certitude: 0.95 },
    });
    assert.equal(s.etat.actions[0].libelle, 'Événement supprimé : Dentiste');
    assert.equal(dansGoogle().length, 0);
    assert.equal(lignes().length, 0);
    assert.equal((await t.post(`/api/notes/${s.note.id}/annuler`, {})).statut, 200);
    assert.equal(dansGoogle().length, 1);
    assert.equal(lignes().length, 1);
    assert.equal(lignes()[0].id, id);

    // Annuler la création : retiré de Google et du local
    assert.equal((await t.post(`/api/notes/${c.note.id}/annuler`, {})).statut, 200);
    assert.equal(dansGoogle().length, 0);
    assert.equal(lignes().length, 0);

    // Un événement local « manuel » antérieur reste local : aucun appel à Google.
    t.db.prepare("INSERT INTO evenements (id, titre, date, debut, fin, source) VALUES ('evt_manuel01', 'Ancien', '2026-12-12', '10:00', '11:00', 'manuel')").run();
    const appelsAvant = g.etat.appels.length;
    const ag = fournisseurAgenda(t.db, undefined, { google: () => t.app.clientGoogle() });
    assert.equal((await ag.lire('evt_manuel01')).modifiable, true);
    await ag.deplacer('evt_manuel01', { date: '2026-12-13' });
    assert.equal(t.db.prepare("SELECT date FROM evenements WHERE id = 'evt_manuel01'").get().date, '2026-12-13');
    assert.equal(g.etat.appels.length, appelsAvant);
  } finally {
    await t.fermer();
    fs.rmSync(dossier, { recursive: true, force: true });
  }
});

test('modifiable : agenda principal oui ; Travail / Cours, multi-jours, ICS non', async () => {
  const { t, agenda } = await monter({
    calendriers: {
      [PRINCIPAL]: { evenements: [
        horaire('a', 'Réunion', '2026-12-10T10:00:00+01:00', '2026-12-10T11:00:00+01:00'),
        journee('b', 'Congrès', '2026-12-14', '2026-12-16'),
        // Occurrence d'une série : identifiant propre à l'occurrence.
        horaire('serie_20261211T090000Z', 'Sport', '2026-12-11T10:00:00+01:00', '2026-12-11T11:00:00+01:00'),
        horaire('serie_20261218T090000Z', 'Sport', '2026-12-18T10:00:00+01:00', '2026-12-18T11:00:00+01:00'),
      ] },
      [TRAVAIL]: { evenements: [journee('f', 'Férié', '2026-12-25', '2026-12-26')] },
    },
    agendas: { principal: PRINCIPAL, travail: TRAVAIL },
  });
  try {
    await t.app.synchroniserGoogle();
    t.db.prepare("INSERT INTO evenements (id, titre, date, source, flux, uid) VALUES ('evt_ics_x', 'ICS', '2026-12-10', 'ics', 'f', 'u')").run();
    const liste = await agenda().lister('2026-12-01', '2026-12-31');
    const par = (titre, date) => liste.find((e) => e.titre === titre && (!date || e.date === date));
    assert.equal(par('Réunion').modifiable, true);
    assert.equal(par('Congrès').modifiable, false);
    assert.equal(par('Férié').modifiable, false);
    assert.equal(par('ICS').modifiable, false);
    // Une occurrence de série : seule elle est déplacée chez Google.
    await agenda().deplacer(par('Sport', '2026-12-11').id, { date: '2026-12-12' });
    const g = t.app.clientGoogle();
    assert.ok(g);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM evenements WHERE titre = 'Sport' AND date = '2026-12-18'").get().n, 1);
    await assert.rejects(agenda().supprimer(par('Congrès', '2026-12-14').id), /plusieurs jours/);
    await assert.rejects(agenda().supprimer('evt_ics_x'), /agenda externe/);
  } finally {
    await t.fermer();
  }
});

test('panne de Google : événement gardé en local, libellé « pas encore dans Google », puis poussé sans doublon', async () => {
  const { t, g, lignes } = await monter();
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-matin-google-'));
  try {
    await t.post('/api/installation/claude/jeton', { jeton: JETON_CLAUDE });
    g.etat.panne = 'reseau';
    const c = await confier(t, dossier, 'Dîner jeudi à 20h', {
      routeur: { demandes: [demande('Créer Dîner jeudi 20h')] },
      'choix-agenda': { operation: 'creer', cibles: [], certitude: 0.9 },
      'params-agenda': { titre: 'Dîner', date: '2026-12-10', debut: '20:00' },
    });
    assert.equal(c.etat.actions[0].libelle, 'Événement ajouté : Dîner → jeu. 10 déc. 20 h (pas encore dans Google)');
    assert.equal(lignes().length, 1);
    assert.equal(lignes()[0].google_a_pousser, 1);
    // Par l'API aussi (503 chez Google = panne passagère).
    g.etat.panne = 503;
    const r = await t.post('/api/evenements', { titre: 'Cinéma', date: '2026-12-11', debut: '21:00' });
    assert.equal(r.statut, 201);
    assert.equal(r.corps.pas_encore_dans_google, true);
    assert.equal(lignes().length, 2);

    // Google revient : la synchro envoie, une seule fois, sous l'id choisi à l'avance.
    g.etat.panne = null;
    const idsGoogle = lignes().map((l) => l.google_id);
    const sync = await t.app.synchroniserGoogle();
    assert.equal(sync.ok, true, sync.erreurs.join(' ; '));
    assert.deepEqual(g.evenements(PRINCIPAL).map((e) => e.id).sort(), [...idsGoogle].sort());
    assert.equal(lignes().length, 2, 'pas de doublon local');
    assert.ok(lignes().every((l) => l.google_a_pousser === 0));
    await t.app.synchroniserGoogle();
    assert.equal(g.evenements(PRINCIPAL).length, 2);
    assert.equal(lignes().length, 2);

    // 409 (déjà créé chez Google) : traité comme un succès.
    g.etat.panne = 'reseau';
    const x = (await t.post('/api/evenements', { titre: 'Concert', date: '2026-12-12', debut: '20:00' })).corps;
    g.etat.panne = null;
    const ligne = t.db.prepare('SELECT * FROM evenements WHERE id = ?').get(x.id);
    g.ajouter(PRINCIPAL, horaire(ligne.google_id, 'Concert', '2026-12-12T20:00:00+01:00', '2026-12-12T21:00:00+01:00'));
    assert.equal((await t.app.synchroniserGoogle()).ok, true);
    assert.equal(g.evenements(PRINCIPAL).filter((e) => e.summary === 'Concert').length, 1);
    assert.equal(lignes().filter((l) => l.titre === 'Concert').length, 1);
    // Supprimer un événement jamais parti : local seulement.
    g.etat.panne = 'reseau';
    const y = (await t.post('/api/evenements', { titre: 'Brouillon', date: '2026-12-13', debut: '09:00' })).corps;
    assert.equal((await t.del(`/api/evenements/${y.id}`)).statut, 200);
    assert.equal(lignes().filter((l) => l.titre === 'Brouillon').length, 0);
  } finally {
    await t.fermer();
    fs.rmSync(dossier, { recursive: true, force: true });
  }
});

test('route : DELETE /api/evenements/:id supprime aussi chez Google (404 / 410 = déjà supprimé) ; échec = rien ne change', async () => {
  const { t, g, lignes } = await monter();
  try {
    const a = (await t.post('/api/evenements', { titre: 'À supprimer', date: '2026-12-11', debut: '10:00', fin: '11:00' })).corps;
    assert.equal(g.evenements(PRINCIPAL).length, 1);
    g.etat.panne = 503;
    const raté = await t.del(`/api/evenements/${a.id}`);
    assert.equal(raté.statut, 502);
    assert.equal(lignes().length, 1, 'Google a échoué : rien ne change en local');
    g.etat.panne = null;
    assert.equal((await t.del(`/api/evenements/${a.id}`)).statut, 200);
    assert.equal(g.evenements(PRINCIPAL).length, 0);
    // Déjà supprimé chez Google entre-temps : 410, on retire quand même la ligne locale.
    const b = (await t.post('/api/evenements', { titre: 'Déjà parti', date: '2026-12-11', debut: '12:00' })).corps;
    g.calendrier(PRINCIPAL).evenements.get(lignes().find((l) => l.id === b.id).google_id).status = 'cancelled';
    assert.equal((await t.del(`/api/evenements/${b.id}`)).statut, 200);
    assert.equal(lignes().length, 0);
  } finally {
    await t.fermer();
  }
});

test('concurrence : une écriture faite pendant une synchro n’est pas effacée par la liste lue avant elle', async () => {
  const { t, g, agenda, lignes } = await monter({ calendriers: { [PRINCIPAL]: { evenements: [horaire('e1', 'Existant', '2026-12-10T10:00:00+01:00', '2026-12-10T11:00:00+01:00')] } } });
  try {
    g.etat.apresInstantane = async () => { await agenda().creer({ titre: 'Écrit pendant la synchro', date: '2026-12-11', debut: '09:00' }); };
    const r = await t.app.synchroniserGoogle();
    assert.equal(r.ok, true);
    assert.deepEqual(lignes().map((l) => l.titre).sort(), ['Existant', 'Écrit pendant la synchro']);
    assert.equal(g.evenements(PRINCIPAL).length, 2);
  } finally {
    await t.fermer();
  }
});

test('déconnecter : oublie la clé et retire les événements Google locaux', async () => {
  const { t, lignes } = await monter({ calendriers: { [PRINCIPAL]: { evenements: [horaire('e1', 'Un', '2026-12-10T10:00:00+01:00', '2026-12-10T11:00:00+01:00')] } } });
  try {
    await t.app.synchroniserGoogle();
    t.db.prepare("INSERT INTO evenements (id, titre, date, source) VALUES ('evt_manuel02', 'Local', '2026-12-10', 'manuel')").run();
    assert.equal(lignes().length, 1);
    const r = await t.del('/api/reglages/google');
    assert.deepEqual([r.corps.configure, r.corps.client_email], [false, null]);
    assert.equal(lignes().length, 0);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM evenements WHERE source = 'manuel'").get().n, 1);
    assert.equal((await t.post('/api/reglages/google/synchroniser', {})).statut, 503);
    // Sans Google, la création revient au fournisseur « appli ».
    assert.equal((await t.post('/api/evenements', { titre: 'Retour local', date: '2026-12-11', debut: '10:00' })).corps.source, 'manuel');
  } finally {
    await t.fermer();
  }
});
