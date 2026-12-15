import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyserIcs, evenementsDepuisIcs } from '../src/ics.js';
import { lireConfig } from '../src/config.js';
import { rafraichirAgenda } from '../src/agenda.js';
import { ouvrirBase } from '../src/db.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Petit calendrier d'exemple (lignes CRLF, ligne repliée, échappements, VALARM imbriqué).
const ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Exemple//FR',
  'BEGIN:VTIMEZONE',
  'TZID:Europe/Paris',
  'END:VTIMEZONE',
  'BEGIN:VEVENT',
  'UID:paris-1',
  'DTSTART;TZID=Europe/Paris:20261127T190000',
  'DTEND;TZID=Europe/Paris:20261127T200000',
  'SUMMARY:Dentiste\\, contrôle',
  'LOCATION:Cabinet fictif\\; Paris',
  'BEGIN:VALARM',
  'TRIGGER:-PT15M',
  'SUMMARY:Alarme à ignorer',
  'END:VALARM',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:utc-1',
  'DTSTART:20261128T090000Z',
  'DTEND:20261128T103000Z',
  'SUMMARY:Réunion en ',
  ' UTC',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:jour-1',
  'DTSTART;VALUE=DATE:20261205',
  'DTEND;VALUE=DATE:20261207',
  'SUMMARY:Week-end',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:hebdo-1',
  'DTSTART;TZID=Europe/Paris:20261102T080000',
  'DTEND;TZID=Europe/Paris:20261102T083000',
  'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=6',
  'EXDATE;TZID=Europe/Paris:20261111T080000',
  'SUMMARY:Sport',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:hebdo-2',
  'DTSTART;TZID=Europe/Paris:20261103T120000',
  'DURATION:PT1H',
  'RRULE:FREQ=WEEKLY;UNTIL=20261117T235959Z',
  'SUMMARY:Déjeuner',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:mensuel-1',
  'DTSTART;TZID=Europe/Paris:20261101T100000',
  'RRULE:FREQ=MONTHLY;COUNT=3',
  'SUMMARY:Mensuel',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:annule-1',
  'DTSTART:20261127T100000Z',
  'STATUS:CANCELLED',
  'SUMMARY:Annulé',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

test('analyse : VEVENT, TZID, UTC, date seule, lignes repliées, échappements', () => {
  const evs = analyserIcs(ICS);
  assert.equal(evs.length, 7);
  assert.equal(evs[0].titre, 'Dentiste, contrôle');
  assert.equal(evs[0].lieu, 'Cabinet fictif; Paris');
  assert.equal(evs[1].titre, 'Réunion en UTC');
});

test('événements quotidiens : heures locales, répétitions hebdomadaires, exclusions', () => {
  const evs = evenementsDepuisIcs(ICS, { de: '2026-11-01', a: '2026-12-31' });
  const par = (titre) => evs.filter((e) => e.titre === titre);

  assert.deepEqual(par('Dentiste, contrôle').map(({ date, debut, fin, toute_journee }) => ({ date, debut, fin, toute_journee })),
    [{ date: '2026-11-27', debut: '19:00', fin: '20:00', toute_journee: false }]);
  // 09:00Z = 10:00 à Paris en novembre (UTC+1)
  assert.deepEqual(par('Réunion en UTC').map((e) => `${e.date} ${e.debut}-${e.fin}`), ['2026-11-28 10:00-11:30']);
  // Date seule sur deux jours (DTEND exclusif)
  assert.deepEqual(par('Week-end').map((e) => [e.date, e.toute_journee, e.debut]), [['2026-12-05', true, null], ['2026-12-06', true, null]]);
  // FREQ=WEEKLY;BYDAY=MO,WE;COUNT=6 moins l'EXDATE du 11 novembre
  assert.deepEqual(par('Sport').map((e) => e.date), ['2026-11-02', '2026-11-04', '2026-11-09', '2026-11-16', '2026-11-18']);
  assert.ok(par('Sport').every((e) => e.debut === '08:00' && e.fin === '08:30'));
  // UNTIL + DURATION
  assert.deepEqual(par('Déjeuner').map((e) => `${e.date} ${e.debut}-${e.fin}`), ['2026-11-03 12:00-13:00', '2026-11-10 12:00-13:00', '2026-11-17 12:00-13:00']);
  // Règle non hebdomadaire : première occurrence seulement, sans fin connue
  assert.deepEqual(par('Mensuel').map((e) => [e.date, e.debut, e.fin]), [['2026-11-01', '10:00', null]]);
  // Annulé ignoré
  assert.equal(par('Annulé').length, 0);
  // Fenêtre respectée
  assert.equal(evenementsDepuisIcs(ICS, { de: '2026-12-01', a: '2026-12-31' }).filter((e) => e.titre === 'Sport').length, 0);
});

test('rafraîchissement : erreurs non bloquantes, remplacement des événements ics', async () => {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-matin-ics-'));
  const db = ouvrirBase(dossier);
  try {
    const urls = ['https://exemple.invalid/a.ics', 'https://exemple.invalid/b.ics'];
    const fauxFetch = async (url) => (url.endsWith('a.ics')
      ? new Response(ICS, { status: 200 })
      : new Response('introuvable', { status: 404 }));
    let r = await rafraichirAgenda(db, urls, { fetch: fauxFetch, maintenant: new Date('2026-11-20T08:00:00+01:00') });
    assert.equal(r.ok, true);
    assert.ok(r.evenements > 0);
    assert.equal(r.erreurs.length, 1);
    assert.match(r.erreurs[0], /HTTP 404/);
    const n1 = db.prepare("SELECT COUNT(*) AS n FROM evenements WHERE source = 'ics'").get().n;
    assert.equal(n1, r.evenements);
    // Deuxième passage : remplacement, pas d'accumulation
    r = await rafraichirAgenda(db, urls, { fetch: fauxFetch, maintenant: new Date('2026-11-20T08:00:00+01:00') });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM evenements WHERE source = 'ics'").get().n, n1);
    // Sans flux configuré
    assert.deepEqual(await rafraichirAgenda(db, lireConfig({}).icsUrls), { ok: true, evenements: 0, erreurs: ['aucun flux iCal configuré'], parFlux: [] });
  } finally {
    db.close();
    fs.rmSync(dossier, { recursive: true, force: true });
  }
});
