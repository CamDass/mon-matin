// Actualisation à la main de tout ce qui se lit dans Notion : POST /api/notion/synchroniser (bouton des Réglages).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demarrerApp } from './aide.js';
import { bloc, fauxNotion, uuid } from './faux-notion.js';

const OBJECTIFS = uuid(1);
const EDT = uuid(2);

const pageEdt = (jusquAu, lignes) => [
  bloc('e1', 'paragraph', `À jour jusqu'au : ${jusquAu} (dernière date couverte)`),
  bloc('e2', 'paragraph', 'Planning de travail du lundi 14 décembre au jeudi 17 décembre 2026.'),
  ...lignes.map((l, i) => bloc(`e${i + 3}`, 'bulleted_list_item', l)),
];

test('actualiser Notion à la main : planning et tâches relus tout de suite, bilans seulement en mode Notion', async () => {
  const faux = fauxNotion([
    { id: OBJECTIFS, titre: 'Objectifs', blocs: [bloc('o1', 'paragraph', 'Critique'), bloc('o2', 'to_do', 'Rendu du dossier', { checked: false })] },
    { id: EDT, titre: 'Emploi du temps', blocs: pageEdt('mercredi 16 décembre 2026', ['Mardi 15 : 09:30 à 12:30', 'Mercredi 16 : repos']) },
  ]);
  const t = await demarrerApp({ fetch: faux.fetch });
  try {
    // Notion pas relié : refus clair.
    assert.equal((await t.post('/api/notion/synchroniser', {})).statut, 503);

    t.app.reglages.ecrireNotion({ jeton: 'jeton-de-test', objectifs: OBJECTIFS, emploi_du_temps: EDT });
    let r = await t.post('/api/notion/synchroniser', {});
    assert.equal(r.statut, 200);
    assert.deepEqual(r.corps.erreurs, []);
    assert.deepEqual(r.corps.emploi_du_temps, { a_jour_jusqu_au: '2026-12-16', plages: 1, repos: 1, inconnus: 0, vacances: 0 });
    assert.equal(r.corps.objectifs.creees, 1);
    assert.equal(r.corps.bilans, undefined, 'bilans rédigés par l’appli : rien à relire dans Notion');

    // Le planning change dans Notion : l'actualisation à la main le reprend sans attendre les 10 minutes.
    faux.pages.get(EDT).blocs = pageEdt('jeudi 17 décembre 2026', ['Mardi 15 : 09:30 à 12:30', 'Mercredi 16 : repos', 'Jeudi 17 : 14:00 à 18:00']);
    r = await t.post('/api/notion/synchroniser', {});
    assert.deepEqual(r.corps.emploi_du_temps, { a_jour_jusqu_au: '2026-12-17', plages: 2, repos: 1, inconnus: 0, vacances: 0 });
    assert.equal((await t.get('/api/notion')).corps.derniere.emploi_du_temps.plages, 2, 'état de la synchro à jour');

    // « Lu dans Notion » : les bilans sont relus aussi, avec leur propre résultat (ici : aucune page de bilans partagée).
    t.app.reglages.ecrireBilan({ source: 'notion', page_bilans: null });
    r = await t.post('/api/notion/synchroniser', {});
    assert.equal(r.statut, 200);
    assert.equal(r.corps.emploi_du_temps.plages, 2);
    assert.equal(r.corps.bilans.ok, false);
    assert.match(r.corps.bilans.erreurs[0], /Aucune page/);
  } finally {
    await t.fermer();
  }
});
