// Flux iCal typés (cours / travail / événements), lecture HyperPlanning (matière + salle),
// chaîne de priorité des sources du planning et routes /api/reglages/ics. Données fictives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ouvrirBase } from '../src/db.js';
import { rafraichirAgenda } from '../src/agenda.js';
import { evenementsDepuisIcs } from '../src/ics.js';
import { evenementCours, lieuCours, lireDescriptionCours } from '../src/ics-cours.js';
import { calculerJours } from '../src/planning.js';
import { ajouterJours, dateLocale } from '../src/dates.js';
import { demarrerApp } from './aide.js';

/** VEVENT au format HyperPlanning (heures en UTC, matière / salle dans la description). */
function cours({ uid, debut, fin, matiere, salle, memo, lieu = salle }) {
  const desc = [`Matière : ${matiere}`, 'Intervenant : Monsieur EXEMPLE', 'Classe : Ville | FILIERE A1', salle ? `Salle : ${salle}` : null, 'Type : TDP', memo ? `Mémo : ${memo}` : null]
    .filter(Boolean).join('\\n');
  return ['BEGIN:VEVENT', `UID:${uid}`, `DTSTART:${debut}`, `DTEND:${fin}`,
    `SUMMARY;LANGUAGE=fr:${matiere} - Monsieur EXEMPLE - Ville | FILIERE A1 - TDP`,
    lieu ? `LOCATION;LANGUAGE=fr:${lieu}` : null, `DESCRIPTION;LANGUAGE=fr:${desc}`, 'END:VEVENT'].filter(Boolean).join('\r\n');
}
const calendrier = (...evenements) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:Exemple', ...evenements, 'END:VCALENDAR'].join('\r\n');

const ICS_COURS = calendrier(
  cours({ uid: 'c1', debut: '20261216T130000Z', fin: '20261216T170000Z', matiere: 'Réseaux', salle: 'Salle 204 ETAGE 2' }),
  cours({ uid: 'c2', debut: '20261217T090000Z', fin: '20261217T110000Z', matiere: 'Matière à préciser', memo: 'ATELIER MENTOR', salle: 'Salle 207 ETAGE 2' }),
  cours({ uid: 'c3', debut: '20261218T080000Z', fin: '20261218T100000Z', matiere: 'Suivi', lieu: null }),
);

test('cours : matière, salle et mémo lus dans la description', () => {
  assert.deepEqual(lireDescriptionCours('Matière : OSINT\nIntervenant : Madame X\nClasses : A\\, B\nSalle : Salle 1\nType : FFP\n'),
    { matiere: 'OSINT', intervenant: 'Madame X', classes: 'A\\, B', salle: 'Salle 1', type: 'FFP' });
  assert.equal(lireDescriptionCours('Rendez-vous chez le dentiste'), null);
  assert.equal(lireDescriptionCours(null), null);

  const evs = evenementsDepuisIcs(ICS_COURS, { de: '2026-12-01', a: '2026-12-31' }).map(evenementCours);
  // 13:00Z = 14:00 à Paris en décembre
  assert.deepEqual(evs.map((e) => [e.date, e.debut, e.fin, e.titre, e.lieu]), [
    ['2026-12-16', '14:00', '18:00', 'Réseaux', 'Salle 204 ETAGE 2'],
    ['2026-12-17', '10:00', '12:00', 'ATELIER MENTOR', 'Salle 207 ETAGE 2'], // « Matière à préciser » : le mémo
    ['2026-12-18', '09:00', '11:00', 'Suivi', null], // pas de salle
  ]);
});

test('cours : un flux qui n’est pas du HyperPlanning garde son titre et son lieu', () => {
  const e = evenementCours({ titre: 'Cours de yoga', lieu: 'Gymnase', description: 'Apportez un tapis' });
  assert.equal(e.titre, 'Cours de yoga');
  assert.equal(e.lieu, 'Gymnase');
  // salle absente de LOCATION : on la prend dans la description
  assert.equal(evenementCours({ titre: 'x', lieu: null, description: 'Matière : Maths\nSalle : B12' }).lieu, 'B12');
  // pas de salle mais un cours à distance : « En ligne »
  assert.equal(evenementCours({ titre: 'x', lieu: null, description: 'Matière : Anglais\nType : E-learning' }).lieu, 'En ligne');
  assert.equal(evenementCours({ titre: 'x', lieu: null, description: 'Matière : Anglais\nType : TDP' }).lieu, null);
});

test('cours : plusieurs salles raccourcies', () => {
  assert.equal(lieuCours('Salle 1, Salle 2'), 'Salle 1, Salle 2');
  assert.equal(lieuCours('Labo 2, Salle 001, Salle 008, Box 4'), 'Labo 2, Salle 001 +2');
  assert.equal(lieuCours(null), null);
});

function baseTemporaire() {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-matin-flux-'));
  const db = ouvrirBase(dossier);
  return { db, fin: () => { db.close(); fs.rmSync(dossier, { recursive: true, force: true }); } };
}

const MAINTENANT = new Date('2026-12-14T08:00:00+01:00');

test('flux : le type du flux donne le genre des lignes, un flux retiré disparaît', async () => {
  const { db, fin } = baseTemporaire();
  try {
    const faux = async () => new Response(ICS_COURS, { status: 200 });
    const r = await rafraichirAgenda(db, [{ id: 'ics_a', url: 'webcal://exemple.invalid/edt.ics', genre: 'cours', nom: 'Mes cours' }], { fetch: faux, maintenant: MAINTENANT });
    assert.equal(r.evenements, 3);
    assert.deepEqual(r.parFlux, [{ id: 'ics_a', ok: true, nombre: 3 }]);
    const lignes = db.prepare("SELECT titre, lieu, genre FROM evenements WHERE source = 'ics' ORDER BY date").all();
    assert.deepEqual(lignes.map((l) => [l.titre, l.genre]), [['Réseaux', 'cours'], ['ATELIER MENTOR', 'cours'], ['Suivi', 'cours']]);

    // Un flux en erreur garde ses lignes précédentes.
    const panne = await rafraichirAgenda(db, [{ id: 'ics_a', url: 'webcal://exemple.invalid/edt.ics', genre: 'cours' }], { fetch: async () => new Response('', { status: 503 }), maintenant: MAINTENANT });
    assert.deepEqual(panne.parFlux, [{ id: 'ics_a', ok: false, nombre: 0, erreur: 'HTTP 503' }]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM evenements WHERE source = 'ics'").get().n, 3);

    // Plus aucun flux : tout disparaît.
    await rafraichirAgenda(db, [], { maintenant: MAINTENANT });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM evenements WHERE source = 'ics'").get().n, 0);
  } finally {
    fin();
  }
});

const AUJOURDHUI = '2026-12-14';
let n = 0;
function ligne(db, { source, genre, date, debut, fin, titre, lieu = null }) {
  db.prepare(`INSERT INTO evenements (id, titre, date, debut, fin, toute_journee, lieu, source, flux, uid, genre)
    VALUES (?, ?, ?, ?, ?, 0, ?, ?, 'f', NULL, ?)`).run(`evt_t${++n}`, titre, date, debut, fin, lieu, source, genre);
}
const jour = (db, date) => calculerJours(db, date, 1, AUJOURDHUI).jours[0];

test('planning, cours : Google, puis flux iCal, puis horaires fixes', () => {
  const { db, fin } = baseTemporaire();
  try {
    // Rien de branché : horaires fixes (lundi 14 h – 18 h)
    let j = jour(db, '2026-12-14');
    assert.equal(j.cours_source, 'fixe');
    assert.deepEqual(j.cours.map((c) => c.debut), ['14:00']);

    // Flux iCal « cours » jusqu'au 16 : il remplace les horaires fixes, avec matière et salle.
    ligne(db, { source: 'ics', genre: 'cours', date: '2026-12-15', debut: '10:00', fin: '12:00', titre: 'Réseaux', lieu: 'Salle 204' });
    ligne(db, { source: 'ics', genre: 'cours', date: '2026-12-16', debut: '14:00', fin: '18:00', titre: 'Sécurité', lieu: 'Salle 9' });
    j = jour(db, '2026-12-15');
    assert.equal(j.cours_source, 'ics');
    assert.deepEqual(j.cours, [{ debut: '10:00', fin: '12:00', libelle: 'Réseaux', lieu: 'Salle 204' }]);
    // Le lundi 14 n'a pas de ligne iCal mais est avant le premier cours : c'est un jour sans cours pour le flux.
    assert.deepEqual(jour(db, '2026-12-14').cours, []);
    assert.equal(jour(db, '2026-12-14').cours_source, 'ics');
    // Après le dernier cours du flux : retour aux horaires fixes (jeudi 14 h – 18 h).
    j = jour(db, '2026-12-17');
    assert.equal(j.cours_source, 'fixe');
    assert.deepEqual(j.cours.map((c) => c.debut), ['14:00']);

    // L'agenda Google « cours », jusqu'au 15, passe devant le flux ; le flux reprend le 16.
    ligne(db, { source: 'google', genre: 'cours', date: '2026-12-15', debut: '08:00', fin: '09:00', titre: 'Cours Google' });
    j = jour(db, '2026-12-15');
    assert.equal(j.cours_source, 'google');
    assert.deepEqual(j.cours.map((c) => c.libelle), ['Cours Google']);
    j = jour(db, '2026-12-16');
    assert.equal(j.cours_source, 'ics');
    assert.deepEqual(j.cours.map((c) => c.libelle), ['Sécurité']);
  } finally {
    fin();
  }
});

test('planning, travail : Google, puis flux iCal, puis Notion, puis inconnu', () => {
  const { db, fin } = baseTemporaire();
  try {
    assert.equal(jour(db, '2026-12-15').travail_statut, 'inconnu');
    assert.equal(jour(db, '2026-12-15').travail_source, null);

    // Planning de travail lu dans Notion jusqu'au 16
    db.prepare("INSERT INTO travail_plages (date, debut, fin, libelle) VALUES ('2026-12-15', '09:00', '12:00', 'Notion')").run();
    db.prepare("INSERT INTO parametres (cle, valeur) VALUES ('travail_a_jour_jusqu_au', '\"2026-12-16\"')").run();
    let j = jour(db, '2026-12-15');
    assert.deepEqual([j.travail_source, j.travail_statut, j.travail.map((p) => p.libelle)], ['notion', 'connu', ['Notion']]);
    assert.equal(jour(db, '2026-12-16').travail_statut, 'repos');
    assert.equal(jour(db, '2026-12-17').travail_statut, 'inconnu');

    // Flux iCal « travail » jusqu'au 17 : devant Notion
    ligne(db, { source: 'ics', genre: 'travail', date: '2026-12-15', debut: '13:00', fin: '17:00', titre: 'Service iCal', lieu: 'Magasin' });
    ligne(db, { source: 'ics', genre: 'travail', date: '2026-12-17', debut: '09:00', fin: '12:00', titre: 'Service iCal' });
    j = jour(db, '2026-12-15');
    assert.deepEqual([j.travail_source, j.travail.map((p) => p.libelle), j.travail[0].lieu], ['ics', ['Service iCal'], 'Magasin']);
    j = jour(db, '2026-12-16');
    assert.deepEqual([j.travail_source, j.travail_statut], ['ics', 'repos']); // couvert par le flux : jour sans travail
    assert.equal(calculerJours(db, '2026-12-14', 7, AUJOURDHUI).aJour, '2026-12-17');

    // Agenda Google « travail » : devant le flux
    ligne(db, { source: 'google', genre: 'travail', date: '2026-12-15', debut: '08:00', fin: '09:00', titre: 'Service Google' });
    j = jour(db, '2026-12-15');
    assert.deepEqual([j.travail_source, j.travail.map((p) => p.libelle)], ['google', ['Service Google']]);
    j = jour(db, '2026-12-17'); // Google s'arrête le 15 : le flux couvre le 17
    assert.equal(j.travail_source, 'ics');
  } finally {
    fin();
  }
});

test('statut actuel : la salle du cours en cours', async () => {
  const t = await demarrerApp();
  try {
    t.db.prepare(`INSERT INTO evenements (id, titre, date, debut, fin, toute_journee, lieu, source, flux, genre)
      VALUES ('evt_salle', 'Réseaux', '2026-12-15', '10:00', '12:00', 0, 'Salle 204 ETAGE 2', 'ics', 'f', 'cours')`).run();
    const a = (await t.get('/api/accueil?maintenant=2026-12-15T10:30:00%2B01:00')).corps;
    assert.equal(a.statut_actuel.type, 'cours');
    assert.equal(a.statut_actuel.libelle, 'En cours · Réseaux');
    assert.equal(a.statut_actuel.lieu, 'Salle 204 ETAGE 2');
    assert.equal(a.aujourdhui.cours_source, 'ics');
  } finally {
    await t.fermer();
  }
});

test('API : ajouter, lire, retirer un flux iCal sans jamais renvoyer son adresse', async () => {
  const demain = ajouterJours(dateLocale(), 1);
  const sans = demain.replaceAll('-', '');
  const secret = 'https://edt.exemple.invalid/ical/Edt.ics?icalsecurise=SECRET0123456789ABCDEF';
  const faux = async (url) => {
    if (String(url).includes('panne')) return new Response('nope', { status: 404 });
    return new Response(calendrier(
      ['BEGIN:VEVENT', 'UID:x1', `DTSTART;TZID=Europe/Paris:${sans}T140000`, `DTEND;TZID=Europe/Paris:${sans}T160000`,
        'SUMMARY:Réseaux - Monsieur EXEMPLE', 'LOCATION:Salle 204', 'DESCRIPTION:Matière : Réseaux\\nSalle : Salle 204', 'END:VEVENT'].join('\r\n'),
    ), { status: 200 });
  };
  const t = await demarrerApp({ fetch: faux }, { MONMATIN_ICS_URLS: 'https://serveur.exemple.invalid/a.ics' });
  try {
    // Mauvaises entrées
    assert.equal((await t.post('/api/reglages/ics', { url: 'pas une adresse', genre: 'cours' })).statut, 400);
    assert.equal((await t.post('/api/reglages/ics', { url: 'ftp://exemple.invalid/x.ics', genre: 'cours' })).statut, 400);
    assert.equal((await t.post('/api/reglages/ics', { url: secret, genre: 'inconnu' })).statut, 400);
    // Une adresse qui ne répond pas n'est pas gardée
    const panne = await t.post('/api/reglages/ics', { url: 'https://panne.exemple.invalid/x.ics', genre: 'cours' });
    assert.equal(panne.statut, 400);
    assert.match(panne.corps.erreur ?? panne.corps.message ?? panne.texte, /HTTP 404/);
    assert.equal(t.app.reglages.icsEnregistres().length, 0);

    // Ajout
    const ajout = await t.post('/api/reglages/ics', { url: secret.replace('https://', 'webcal://'), genre: 'cours', nom: 'Mes cours' });
    assert.equal(ajout.statut, 201);
    assert.equal(ajout.corps.ajoute.nombre, 1);
    const f = ajout.corps.flux.find((x) => x.nom === 'Mes cours');
    assert.deepEqual([f.genre, f.hote, f.source, f.derniere.ok, f.derniere.nombre], ['cours', 'edt.exemple.invalid', 'appli', true, 1]);
    assert.ok(!ajout.texte.includes('SECRET0123456789ABCDEF'), 'l’adresse secrète ne sort jamais');
    assert.ok(!(await t.get('/api/reglages/ics')).texte.includes('SECRET0123456789ABCDEF'));
    assert.ok(!(await t.get('/api/reglages')).texte.includes('SECRET0123456789ABCDEF'));
    assert.equal((await t.post('/api/reglages/ics', { url: secret, genre: 'travail' })).statut, 400); // déjà ajouté
    assert.ok(t.app.reglages.secrets().includes(secret), 'masquée dans les journaux');

    // Le cours apparaît dans le planning avec sa salle ; le flux du serveur est listé mais ne se retire pas.
    const plan = (await t.get(`/api/planning?debut=${demain}&jours=1`)).corps.jours[0];
    assert.deepEqual(plan.cours.map((c) => [c.debut, c.fin, c.libelle, c.lieu]), [['14:00', '16:00', 'Réseaux', 'Salle 204']]);
    assert.equal(plan.cours_source, 'ics');
    const liste = (await t.get('/api/reglages/ics')).corps.flux;
    assert.deepEqual(liste.map((x) => x.source), ['env', 'appli']);
    assert.equal((await t.del(`/api/reglages/ics/${liste[0].id}`)).statut, 400);
    assert.equal((await t.del('/api/reglages/ics/ics_inconnu')).statut, 404);

    // Actualiser puis retirer : les cours du flux disparaissent, les horaires fixes reviennent.
    assert.equal((await t.post('/api/reglages/ics/actualiser', {})).statut, 200);
    const retrait = await t.del(`/api/reglages/ics/${f.id}`);
    assert.equal(retrait.statut, 200);
    assert.deepEqual(retrait.corps.flux.map((x) => x.source), ['env']);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM evenements WHERE source = 'ics' AND genre = 'cours'").get().n, 0);
    assert.equal((await t.get(`/api/planning?debut=${demain}&jours=1`)).corps.jours[0].cours_source, 'fixe');
  } finally {
    await t.fermer();
  }
});
