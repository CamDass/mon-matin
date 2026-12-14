// Ligne météo de l'accueil : bilan, puis relevé OpenWeather du jour, puis texte d'un bilan Notion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demarrerApp } from './aide.js';
import { fourchetteMeteo } from '../src/bilan-rubriques.js';
import { ecrireParametre } from '../src/db.js';
import { releveDuJour } from '../src/meteo.js';

const rubrique = (texte) => [{ id: 'meteo', titre: 'Météo', blocs: [{ titre: null, paragraphes: [texte] }] }];

test('fourchette : les trois formes, unité exigée, rien d’inventé', () => {
  for (const [texte, min_c, max_c] of [
    ['Il fera 4 à 9 °C.', 4, 9],
    ['Comptez de -2 à 5 degrés.', -2, 5],
    ['Entre 4 et 9 °C cet après-midi.', 4, 9],
    ['De moins 3 à 2 degrés.', -3, 2],
    ['Pluie de 8 à 10 h. Ensuite 6 à 11 °C.', 6, 11],
    ['Demain, 1 à 3 °C. Aujourd’hui, 7 à 12 °C.', 7, 12],
  ]) assert.deepEqual(fourchetteMeteo(rubrique(texte)), { min_c, max_c }, texte);
  for (const texte of ['Pluie de 8 à 10 h.', 'De 9 à 4 °C.', 'Il fera 9 °C.', 'De 2 à 3 degrés de plus qu’hier.']) {
    assert.equal(fourchetteMeteo(rubrique(texte)), null, texte);
  }
  assert.equal(fourchetteMeteo(undefined), null);
});

test('relevé : température actuelle et créneaux restants du jour, description en majuscule', () => {
  const creneau = (quand, temp) => ({ dt: Date.parse(quand) / 1000, main: { temp_min: temp, temp_max: temp } });
  const r = releveDuJour({
    instant: { main: { temp: 3.4 }, weather: [{ description: 'éclaircies' }] },
    previsions: [creneau('2026-12-14T04:00:00+01:00', -20), creneau('2026-12-14T16:00:00+01:00', 9.6), creneau('2026-12-15T13:00:00+01:00', 30)],
    decalage: 3600,
  }, new Date('2026-12-14T06:00:00+01:00'));
  assert.deepEqual(r, { date: '2026-12-14', min_c: 3, max_c: 10, conditions: 'Éclaircies' });
});

test('accueil : ordre bilan, relevé du jour, texte Notion', async () => {
  const t = await demarrerApp();
  try {
    const meteo = async () => (await t.get(`/api/accueil?maintenant=${encodeURIComponent('2026-12-14T08:00:00+01:00')}`)).corps.meteo;
    const bilan = (contenu) => t.db.prepare('INSERT OR REPLACE INTO bilans (date, contenu, recu_le) VALUES (?, ?, ?)')
      .run('2026-12-14', JSON.stringify({ date: '2026-12-14', ...contenu }), '2026-12-14T06:30:00+01:00');
    const releve = (date) => ecrireParametre(t.db, 'meteo_notion_etat', { releve: { date, min_c: 1, max_c: 6, conditions: 'Brume' } });

    assert.equal(await meteo(), null);
    bilan({ source: 'notion', podcast: { texte: '§§ Météo\nEntre 4 et 9 °C, couvert.' } });
    assert.deepEqual(await meteo(), { min_c: 4, max_c: 9, conditions: null, conseil: null });
    releve('2026-12-13');
    assert.equal((await meteo()).min_c, 4, 'relevé de la veille ignoré');
    releve('2026-12-14');
    assert.deepEqual(await meteo(), { min_c: 1, max_c: 6, conditions: 'Brume', conseil: null });
    bilan({ meteo: { min_c: -1, max_c: 2, conditions: 'Neige', conseil: null } });
    assert.equal((await meteo()).conditions, 'Neige');
  } finally {
    await t.fermer();
  }
});
