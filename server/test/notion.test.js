// Notion : lecture des pages « objectif » et « Emploi du temps », synchro avec les tâches et le planning.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { idPage, lireEmploiDuTemps, lireObjectifs, enMarkdown } from '../src/notion.js';
import { synchroniserNotion } from '../src/synchro-notion.js';
import { demarrerApp } from './aide.js';

let n = 0;
const rt = (texte, color = 'default') => [{ plain_text: texte, annotations: { color } }];
const bloc = (type, texte, extra = {}, color) => ({ id: `b${++n}`, type, has_children: false, [type]: { rich_text: rt(texte, color), ...extra } });
const para = (t, color) => bloc('paragraph', t, {}, color);
const puce = (t) => bloc('bulleted_list_item', t);
const caseA = (t, color, checked = false) => bloc('to_do', t, { checked }, color);
const titre2 = (t) => bloc('heading_2', t);

// Même structure que la vraie page « objectif » (contenu fictif).
const OBJECTIFS = [
  para('Importance : '),
  para('Critique ', 'red'),
  caseA('Rendu du dossier', 'default'),
  para(''),
  para('Important'),
  caseA('Podcast sur NotebookLM'),
  caseA('Lettre de motivation', 'yellow'),
  caseA('Appeler la mutuelle', 'yellow', true),
  para("S'en rappeler"),
  caseA('Vlog', 'blue'),
  caseA('Salle de sport', 'blue'),
  titre2('philosophie'),
  para('Travailler plus'),
];

// Même structure que la vraie page « Emploi du temps » (horaires fictifs).
const EDT = [
  para("À jour jusqu'au : mercredi 16 décembre 2026 (dernière date couverte)"),
  para('Planning de travail du lundi 2 novembre au mercredi 16 décembre 2026 (captures transcrites).'),
  puce('Lundi 2 : 09:30 à 19:00 (pause repas)'),
  puce('Mardi 3 : 09:30 à 12:30'),
  puce('Vendredi 6 : repos'),
  puce('Dimanche 29 : 10:00 à 13:00'),
  puce('Lundi 30 : 09:00 à 12:30'),
  puce('Mardi 1er décembre : 09:15 à 12:30'),
  puce('Mercredi 2 décembre : repos'),
  puce('Jeudi 3 au dimanche 6 décembre : inconnu (absent des captures)'),
  puce('Lundi 7 : 9h30 à 12h30 et 14h à 17h'),
  puce('Mercredi 16 : repos'),
  para('Remplacer chaque lundi par la nouvelle capture.'),
  titre2('Vacances scolaires (pas de cours pendant ces dates)'),
  puce('19 décembre au 4 janvier 2027 : Noël'),
  titre2('Cours (fixes, hors vacances)'),
  puce('Lundi, mardi, jeudi, vendredi : 14h à 18h'),
];

test('idPage : URL Notion ou identifiant brut', () => {
  assert.equal(idPage('https://app.notion.com/p/0123456789abcdef0123456789abcdef'), '01234567-89ab-cdef-0123-456789abcdef');
  assert.equal(idPage('https://www.notion.so/Objectif-0123456789abcdef0123456789abcdef?pvs=4'), '01234567-89ab-cdef-0123-456789abcdef');
  assert.equal(idPage('fedcba98-7654-3210-fedc-ba9876543210'), 'fedcba98-7654-3210-fedc-ba9876543210');
  assert.equal(idPage(''), null);
});

test('objectifs : priorité par section puis par couleur', () => {
  const o = lireObjectifs(OBJECTIFS);
  assert.deepEqual(o.map((x) => [x.titre, x.priorite, x.fait]), [
    ['Rendu du dossier', 'critique', false],
    ['Podcast sur NotebookLM', 'important', false],
    ['Lettre de motivation', 'important', false],
    ['Appeler la mutuelle', 'important', true],
    ['Vlog', 'rappel', false],
    ['Salle de sport', 'rappel', false],
  ]);
  assert.match(enMarkdown(OBJECTIFS), /- \[x\] Appeler la mutuelle/);
});

test('emploi du temps : mois déduits, plages, repos, inconnus, vacances', () => {
  const e = lireEmploiDuTemps(EDT, { anneeParDefaut: 2026 });
  assert.deepEqual(e.erreurs, []);
  assert.equal(e.a_jour_jusqu_au, '2026-12-16');
  assert.deepEqual(e.plages.slice(0, 2), [
    { date: '2026-11-02', debut: '09:30', fin: '19:00', libelle: 'Travail' },
    { date: '2026-11-03', debut: '09:30', fin: '12:30', libelle: 'Travail' },
  ]);
  assert.ok(e.plages.some((p) => p.date === '2026-11-30' && p.debut === '09:00'));
  assert.ok(e.plages.some((p) => p.date === '2026-12-01' && p.debut === '09:15'));
  assert.deepEqual(e.plages.filter((p) => p.date === '2026-12-07').map((p) => `${p.debut}-${p.fin}`), ['09:30-12:30', '14:00-17:00']);
  assert.deepEqual(e.repos, ['2026-11-06', '2026-12-02', '2026-12-16']);
  assert.deepEqual(e.inconnus, ['2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
  assert.deepEqual(e.vacances, [{ debut: '2026-12-19', fin: '2027-01-04', libelle: 'Noël' }]);
});

test('emploi du temps : jour de semaine incohérent signalé, pas inventé', () => {
  const e = lireEmploiDuTemps([para('Planning de travail du lundi 2 novembre 2026'), puce('Mardi 2 : 09:00 à 12:00')], { anneeParDefaut: 2026 });
  assert.equal(e.plages.length, 0);
  assert.equal(e.erreurs.length, 1);
});

test('synchro Notion : tâches créées, cochées dans les deux sens, planning à jour', async () => {
  const t = await demarrerApp();
  try {
    const coches = [];
    const client = {
      blocs: async (id) => (id === 'obj' ? OBJECTIFS : EDT),
      cocher: async (id, c) => {
        coches.push([id, c]);
        const b = OBJECTIFS.find((x) => x.id === id);
        if (b) b.to_do.checked = c;
      },
    };
    const notion = { jeton: 'x', objectifs: 'obj', emploiDuTemps: 'edt' };
    const maintenant = new Date('2026-12-01T08:00:00+01:00');
    let r = await synchroniserNotion(t.app.db, notion, { client, maintenant });
    assert.deepEqual(r.erreurs, []);
    assert.equal(r.objectifs.creees, 6);

    let taches = (await t.requete('GET', '/api/taches')).corps;
    const vlog = taches.find((x) => x.titre === 'Vlog');
    assert.equal(vlog.origine, 'notion');

    // Cocher dans l'appli → poussé vers Notion.
    await t.requete('PATCH', `/api/taches/${vlog.id}`, { corps: { fait: true } });
    await new Promise((ok) => setTimeout(ok, 20));
    r = await synchroniserNotion(t.app.db, notion, { client, maintenant });
    assert.ok(coches.some(([, c]) => c === true));
    taches = (await t.requete('GET', '/api/taches')).corps;
    assert.equal(taches.find((x) => x.titre === 'Vlog').fait, true, 'la coche de l\'appli n\'est pas écrasée');

    // Une tâche venue de Notion ne se supprime pas dans l'appli.
    const sup = await t.requete('DELETE', `/api/taches/${vlog.id}`);
    assert.equal(sup.statut, 409);

    // Planning : le 1er décembre travaillé, le 3 inconnu, le 2 repos.
    const p = (await t.requete('GET', '/api/planning?debut=2026-12-01&jours=3')).corps;
    assert.equal(p.a_jour_jusqu_au, '2026-12-16');
    assert.deepEqual(p.jours.map((j) => j.travail_statut), ['connu', 'repos', 'inconnu']);
  } finally {
    await t.fermer();
  }
});

test('notes pour Kron : ajout, contexte des agents, marquées lues', async () => {
  const t = await demarrerApp();
  try {
    const n1 = await t.requete('POST', '/api/notes', { corps: { texte: "J'étais à la salle" } });
    assert.equal(n1.statut, 201);
    assert.equal((await t.requete('POST', '/api/notes', { corps: { texte: '  ' } })).statut, 400);
    const ctx = await t.requete('GET', '/api/agents/contexte', { enTetes: t.agents });
    assert.equal(ctx.statut, 200);
    assert.deepEqual(ctx.corps.notes.map((x) => x.texte), ["J'étais à la salle"]);
    await t.requete('POST', '/api/agents/notes/lues', { corps: { ids: [n1.corps.id] }, enTetes: t.agents });
    const ctx2 = await t.requete('GET', '/api/agents/contexte', { enTetes: t.agents });
    assert.equal(ctx2.corps.notes.length, 0);
    assert.equal((await t.requete('DELETE', `/api/notes/${n1.corps.id}`)).statut, 404, 'une note lue ne se supprime plus');
  } finally {
    await t.fermer();
  }
});
