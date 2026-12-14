// Envoi des tâches et projets de l'appli vers la page Notion « Objectifs » (faux Notion en mémoire).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyserObjectifs } from '../src/notion.js';
import { dateLongue, lireTexteCase, texteCase, texteProjet } from '../src/envoi-notion.js';
import { demarrerApp } from './aide.js';
import { bloc, fauxNotion, PARENT, uuid } from './faux-notion.js';

const PAGE = PARENT;
const texte = (b) => b[b.type].rich_text[0].plain_text;
const vivants = (faux) => faux.pages.get(PAGE).blocs.filter((b) => !b.archived);
const textes = (faux) => vivants(faux).map(texte);
const parTexte = (faux, t) => vivants(faux).find((b) => texte(b) === t);
const nbAjouts = (faux) => faux.appels.filter((a) => a === `PATCH /blocks/${PAGE}/children`).length;

const pageInitiale = () => [
  bloc(uuid(1), 'heading_2', 'Critique'),
  bloc(uuid(2), 'to_do', 'Rendu du dossier', { checked: false, color: 'red' }),
  bloc(uuid(3), 'heading_2', 'Important'),
  bloc(uuid(4), 'to_do', 'Appeler la mutuelle', { checked: false, color: 'yellow' }),
  bloc(uuid(5), 'to_do', 'Lettre de motivation', { checked: false, color: 'yellow' }),
  bloc(uuid(6), 'heading_2', 'S’en rappeler'),
  bloc(uuid(7), 'to_do', 'Vlog', { checked: false, color: 'blue' }),
  bloc(uuid(8), 'heading_2', 'philosophie'),
];

async function appli({ blocs = pageInitiale(), notion = true, options } = {}) {
  const faux = fauxNotion([{ id: PAGE, titre: 'Objectifs', parent: uuid(900), blocs }], options);
  const t = await demarrerApp({
    fetch: faux.fetch,
    ...(notion ? { notion: { jeton: 'jeton-notion-test', objectifs: PAGE, emploiDuTemps: null, memoire: null } } : {}),
  });
  const sync = async () => { const r = await t.app.synchroniserNotion(); assert.deepEqual(r.erreurs, []); return r; };
  return { t, faux, sync, envoyer: () => t.app.pousserNotion() };
}
const tache = (t, id) => t.db.prepare('SELECT * FROM taches WHERE id = ?').get(id);

test('textes : date longue, case avec échéance, aller-retour, titre de projet', () => {
  assert.equal(dateLongue('2027-02-28'), '28 février 2027');
  assert.equal(dateLongue('2027-03-01'), '1er mars 2027');
  assert.equal(texteCase('Payer', '2027-02-28'), 'Payer — avant le 28 février 2027');
  assert.equal(texteCase('Payer', null), 'Payer');
  assert.deepEqual(lireTexteCase('Payer — avant le 28 février 2027'), { titre: 'Payer', echeance: '2027-02-28' });
  assert.deepEqual(lireTexteCase('Payer — avant le 1er mars 2027'), { titre: 'Payer', echeance: '2027-03-01' });
  assert.deepEqual(lireTexteCase('Payer — avant le 31 février 2027'), { titre: 'Payer — avant le 31 février 2027', echeance: null });
  assert.deepEqual(lireTexteCase('Payer'), { titre: 'Payer', echeance: null });
  assert.equal(texteProjet({ titre: 'Portfolio', echeance: '2026-12-06' }), 'Portfolio — échéance 6 décembre 2026');
  assert.equal(texteProjet({ titre: 'Portfolio', echeance: null }), 'Portfolio');
});

test('lecture : un titre de projet ne change pas la section et rattache ses cases', () => {
  const b = (id, type, t, extra) => bloc(id, type, t, extra);
  const { cases, projets } = analyserObjectifs([
    b('a', 'heading_2', 'S’en rappeler'),
    b('b', 'to_do', 'Hors projet', { checked: false }),
    b('c', 'heading_2', 'Projets'),
    b('d', 'heading_3', 'Important chantier — échéance 6 décembre 2026', { color: 'red' }),
    b('e', 'to_do', 'Dans le projet', { checked: false }),
    b('f', 'to_do', 'Colorée', { checked: false, color: 'red' }),
    b('g', 'heading_2', 'Autre'),
    b('h', 'to_do', 'Après', { checked: false }),
  ]);
  assert.deepEqual(cases.map((c) => [c.titre, c.priorite, c.parent_notion_id]), [
    ['Hors projet', 'rappel', null],
    ['Dans le projet', 'rappel', 'd'],
    ['Colorée', 'critique', 'd'],
    ['Après', 'rappel', null],
  ]);
  assert.deepEqual(projets, [{ notion_id: 'd', texte: 'Important chantier — échéance 6 décembre 2026' }]);
});

test('tâche créée dans l’appli : case colorée sous sa section, liée, sans doublon ni changement à la synchro', async () => {
  const { t, faux, sync, envoyer } = await appli();
  try {
    await sync();
    const avant = t.db.prepare('SELECT COUNT(*) AS n FROM taches').get().n;
    const rep = await t.post('/api/taches', { titre: 'Payer la taxe', priorite: 'important', echeance: '2027-02-28' });
    assert.equal(rep.statut, 201);
    await envoyer();
    const liste = vivants(faux);
    const i = liste.findIndex((b) => texte(b) === 'Payer la taxe — avant le 28 février 2027');
    assert.equal(liste[i - 1].id, uuid(5), 'juste après la dernière case de la section Important');
    assert.equal(liste[i + 1].id, uuid(6), 'avant le titre suivant');
    assert.equal(liste[i].to_do.color, 'yellow');
    assert.equal(liste[i].to_do.checked, false);
    const ligne = tache(t, rep.corps.id);
    assert.equal(ligne.notion_id, liste[i].id);
    assert.equal(ligne.origine, 'appli');

    // Synchro : aucun doublon, titre / échéance / projet / ordre inchangés, rien de renvoyé.
    const ajouts = nbAjouts(faux);
    const r = await sync();
    assert.equal(r.objectifs.creees, 0);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM taches').get().n, avant + 1);
    const apres = tache(t, rep.corps.id);
    assert.deepEqual([apres.titre, apres.echeance, apres.priorite, apres.projet_id, apres.ordre, apres.origine],
      ['Payer la taxe', '2027-02-28', 'important', null, ligne.ordre, 'appli']);
    assert.equal(nbAjouts(faux), ajouts);

    // Suit ensuite les règles des cases Notion : cocher pousse, supprimer dans Notion supprime dans l'appli.
    await t.patch(`/api/taches/${rep.corps.id}`, { fait: true });
    await envoyer();
    assert.equal(liste[i].to_do.checked, true);
    liste[i].archived = true;
    await sync();
    assert.equal(tache(t, rep.corps.id), undefined);
  } finally { await t.fermer(); }
});

test('sans intitulé de section : case à la fin de la page, couleur de la priorité', async () => {
  const { t, faux, envoyer } = await appli({ blocs: [bloc(uuid(1), 'paragraph', 'Page vide')] });
  try {
    await t.post('/api/taches', { titre: 'Vite', priorite: 'critique' });
    await t.post('/api/taches', { titre: 'Plus tard', priorite: 'rappel' });
    await envoyer();
    assert.deepEqual(textes(faux), ['Page vide', 'Vite', 'Plus tard']);
    assert.deepEqual([parTexte(faux, 'Vite').to_do.color, parTexte(faux, 'Plus tard').to_do.color], ['red', 'blue']);
  } finally { await t.fermer(); }
});

test('projet : titre sous « Projets » (créé en fin de page) puis ses 3 cases, rattachées par notion_id', async () => {
  const { t, faux, sync, envoyer } = await appli();
  try {
    await sync();
    const p = (await t.post('/api/projets', { titre: 'Portfolio', priorite: 'critique', echeance: '2026-12-06' })).corps;
    const ids = [];
    for (const [titre, priorite] of [['Maquette', 'critique'], ['Textes', 'important'], ['Mise en ligne', 'rappel']]) {
      ids.push((await t.post('/api/taches', { titre, priorite, projet_id: p.id })).corps.id);
    }
    await envoyer();
    const fin = vivants(faux).slice(-5);
    assert.deepEqual(fin.map(texte), ['Projets', 'Portfolio — échéance 6 décembre 2026', 'Maquette', 'Textes', 'Mise en ligne']);
    assert.deepEqual(fin.map((b) => b.type), ['heading_2', 'heading_3', 'to_do', 'to_do', 'to_do']);
    assert.equal(fin[1].heading_3.color, 'red');
    assert.deepEqual(fin.slice(2).map((b) => b.to_do.color), ['red', 'yellow', 'blue']);
    assert.equal(t.db.prepare('SELECT notion_id FROM projets WHERE id = ?').get(p.id).notion_id, fin[1].id);
    assert.deepEqual(ids.map((id) => tache(t, id).notion_id), fin.slice(2).map((b) => b.id));

    // Synchro : les tâches restent dans leur projet (lien par notion_id), priorités lues dans les couleurs.
    const r = await sync();
    assert.equal(r.objectifs.creees, 0);
    assert.deepEqual(ids.map((id) => tache(t, id).projet_id), [p.id, p.id, p.id]);
    assert.deepEqual(ids.map((id) => tache(t, id).priorite), ['critique', 'important', 'rappel']);

    // Une case ajoutée à la main sous le titre du projet est rattachée à ce projet ; ailleurs, sans projet.
    const liste = faux.pages.get(PAGE).blocs;
    liste.splice(liste.findIndex((b) => b.id === fin[4].id) + 1, 0, bloc(uuid(500), 'to_do', 'Ajoutée à la main', { checked: false }));
    await sync();
    const main = t.db.prepare("SELECT * FROM taches WHERE notion_id = ?").get(uuid(500));
    assert.deepEqual([main.projet_id, main.origine], [p.id, 'notion']);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM taches WHERE projet_id = ?').get(p.id).n, 4);

    // Un deuxième projet : réutilise « Projets », s'ajoute en fin de section.
    const q = (await t.post('/api/projets', { titre: 'Site', priorite: 'important' })).corps;
    await t.post('/api/taches', { titre: 'Domaine', projet_id: q.id });
    await envoyer();
    assert.equal(textes(faux).filter((x) => x === 'Projets').length, 1);
    assert.deepEqual(vivants(faux).slice(-2).map(texte), ['Site', 'Domaine']);
    assert.equal(vivants(faux).at(-2).heading_3.color, 'yellow');
  } finally { await t.fermer(); }
});

test('modifications depuis l’appli : titre, priorité, échéance, projet renommé, suppressions', async () => {
  const { t, faux, sync, envoyer } = await appli();
  try {
    await sync();
    const p = (await t.post('/api/projets', { titre: 'Portfolio', priorite: 'important' })).corps;
    const a = (await t.post('/api/taches', { titre: 'Libre', priorite: 'rappel' })).corps;
    const b = (await t.post('/api/taches', { titre: 'Du projet', priorite: 'important', projet_id: p.id })).corps;
    await envoyer();
    const blocA = tache(t, a.id).notion_id;
    const blocB = tache(t, b.id).notion_id;
    const blocP = t.db.prepare('SELECT notion_id FROM projets WHERE id = ?').get(p.id).notion_id;
    const dans = (id) => faux.pages.get(PAGE).blocs.find((x) => x.id === id);

    await t.patch(`/api/taches/${a.id}`, { titre: 'Libre renommée', priorite: 'critique', echeance: '2027-03-01' });
    await envoyer();
    assert.equal(texte(dans(blocA)), 'Libre renommée — avant le 1er mars 2027');
    assert.equal(dans(blocA).to_do.color, 'red');
    await sync();
    assert.deepEqual([tache(t, a.id).titre, tache(t, a.id).priorite, tache(t, a.id).echeance], ['Libre renommée', 'critique', '2027-03-01']);
    // Échéance retirée.
    await t.patch(`/api/taches/${a.id}`, { echeance: null });
    await envoyer();
    assert.equal(texte(dans(blocA)), 'Libre renommée');

    // Un changement fait dans Notion est repris (Notion reste la source) ; en attente côté appli, c'est l'appli qui gagne.
    dans(blocA).to_do.color = 'blue';
    await sync();
    assert.equal(tache(t, a.id).priorite, 'rappel');

    await t.patch(`/api/projets/${p.id}`, { titre: 'Portfolio 2', echeance: '2027-01-15', priorite: 'critique' });
    await envoyer();
    assert.equal(texte(dans(blocP)), 'Portfolio 2 — échéance 15 janvier 2027');
    assert.equal(dans(blocP).heading_3.color, 'red');
    assert.equal(t.db.prepare('SELECT notion_a_maj FROM projets WHERE id = ?').get(p.id).notion_a_maj, 0);

    // Suppression d'une tâche de l'appli : bloc archivé, pas ressuscité par la synchro.
    assert.equal((await t.del(`/api/taches/${a.id}`)).statut, 200);
    await envoyer();
    assert.equal(dans(blocA).archived, true);
    await sync();
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM taches WHERE titre LIKE ?').get('Libre%').n, 0);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM notion_a_archiver').get().n, 0);

    // Suppression du projet : titre et cases archivés.
    assert.equal((await t.del(`/api/projets/${p.id}`)).statut, 200);
    await envoyer();
    assert.equal(dans(blocP).archived, true);
    assert.equal(dans(blocB).archived, true);
    await sync();
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM taches WHERE origine = 'notion' AND titre = 'Du projet'").get().n, 0);

    // Une tâche venue de Notion garde la règle : 409.
    const vlog = t.db.prepare("SELECT id FROM taches WHERE titre = 'Vlog'").get();
    assert.equal((await t.del(`/api/taches/${vlog.id}`)).statut, 409);
  } finally { await t.fermer(); }
});

test('rattrapage : tâches et projet déjà créés, envoyés en peu d’appels, puis plus rien', async () => {
  const { t, faux, sync } = await appli();
  try {
    const ins = (id, titre, prio, projet = null, fait = 0) => t.db.prepare(`INSERT INTO taches (id, titre, priorite, fait, projet_id, origine, cree_le, ordre)
      VALUES (?, ?, ?, ?, ?, 'appli', '2026-12-01T08:00:00+01:00', ?)`).run(id, titre, prio, fait, projet, Number(id.slice(-2)));
    t.db.prepare("INSERT INTO projets (id, titre, priorite, echeance, cree_le, maj_le) VALUES ('prj_a', 'Site', 'critique', '2027-01-10', '2026-12-01T08:00:00+01:00', '2026-12-01T08:00:00+01:00')").run();
    ins('tch_a01', 'Un', 'critique'); ins('tch_a02', 'Deux', 'important'); ins('tch_a03', 'Trois', 'important');
    ins('tch_b01', 'P1', 'critique', 'prj_a'); ins('tch_b02', 'P2', 'rappel', 'prj_a'); ins('tch_b03', 'P3', 'important', 'prj_a');
    ins('tch_c04', 'Déjà faite', 'important', null, 1);
    const r = await sync();
    assert.deepEqual(r.envoi, { taches: 6, projets: 1, reprises: 0 });
    assert.equal(nbAjouts(faux), 3, 'un appel par section de priorité, un pour les projets');
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM taches WHERE notion_id IS NULL").get().n, 1, 'une tâche déjà faite n’est pas envoyée');
    assert.deepEqual(textes(faux).slice(-5), ['Projets', 'Site — échéance 10 janvier 2027', 'P1', 'P2', 'P3']);
    const ordre = textes(faux);
    assert.ok(ordre.indexOf('Deux') < ordre.indexOf('Trois') && ordre.indexOf('Trois') === ordre.indexOf('Deux') + 1);
    assert.equal(ordre[ordre.indexOf('Un') - 1], 'Rendu du dossier');
    const ajouts = nbAjouts(faux);
    const r2 = await sync();
    assert.equal(r2.envoi, undefined);
    assert.equal(nbAjouts(faux), ajouts);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM taches WHERE origine = 'notion'").get().n, 4, 'seules les 4 cases d’origine sont des tâches Notion');
  } finally { await t.fermer(); }
});

test('reprise : une case ou un titre identique non lié est adopté, jamais dupliqué', async () => {
  const { t, faux, sync, envoyer } = await appli({
    blocs: [...pageInitiale(),
      bloc(uuid(20), 'heading_2', 'Projets'),
      bloc(uuid(21), 'heading_3', 'Refonte — échéance 6 décembre 2026', { color: 'red' }),
      bloc(uuid(22), 'to_do', 'Étape un', { checked: false, color: 'red' }),
    ],
  });
  try {
    const p = (await t.post('/api/projets', { titre: 'Refonte', priorite: 'critique', echeance: '2026-12-06' })).corps;
    const a = (await t.post('/api/taches', { titre: 'Étape un', priorite: 'critique', projet_id: p.id })).corps;
    const b = (await t.post('/api/taches', { titre: 'Vlog', priorite: 'rappel' })).corps; // même texte qu'une case déjà liée plus bas
    // Simule « envoi réussi, enregistrement raté » : les blocs existent mais aucun lien n'est enregistré, et le Vlog existant n'est pas lié non plus.
    await envoyer();
    assert.equal(t.db.prepare('SELECT notion_id FROM projets WHERE id = ?').get(p.id).notion_id, uuid(21));
    assert.equal(tache(t, a.id).notion_id, uuid(22));
    assert.equal(tache(t, b.id).notion_id, uuid(7), 'case Vlog existante reprise');
    assert.equal(nbAjouts(faux), 0, 'rien n’est ajouté');
    assert.equal(textes(faux).filter((x) => x === 'Vlog').length, 1);
    await sync();
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM taches WHERE titre IN ('Étape un', 'Vlog')").get().n, 2);
  } finally { await t.fermer(); }
});

test('chevauchement : synchros et envois simultanés ne dupliquent jamais', async () => {
  const { t, faux, sync, envoyer } = await appli();
  try {
    await t.post('/api/taches', { titre: 'Une seule fois', priorite: 'important' });
    const rs = await Promise.all([t.app.synchroniserNotion(), envoyer(), envoyer(), t.app.synchroniserNotion()]);
    assert.ok(rs);
    await sync();
    assert.equal(textes(faux).filter((x) => x === 'Une seule fois').length, 1);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM taches WHERE titre = 'Une seule fois'").get().n, 1);
  } finally { await t.fermer(); }
});

test('Notion refuse `after` : ajout en fin de page, tâche liée', async () => {
  const { t, faux, envoyer } = await appli({ options: { sansAfter: true } });
  try {
    const rep = (await t.post('/api/taches', { titre: 'À la fin', priorite: 'important' })).corps;
    await envoyer();
    assert.equal(textes(faux).at(-1), 'À la fin');
    assert.ok(tache(t, rep.id).notion_id);
  } finally { await t.fermer(); }
});

test('erreur Notion : la tâche reste locale, l’erreur est dans l’état de synchro, rattrapée ensuite', async () => {
  let panne = true;
  const faux = fauxNotion([{ id: PAGE, titre: 'Objectifs', parent: uuid(900), blocs: pageInitiale() }]);
  const t = await demarrerApp({
    fetch: (u, i) => (panne ? Promise.resolve(new Response('{"message":"indisponible"}', { status: 503 })) : faux.fetch(u, i)),
    notion: { jeton: 'jeton-notion-test', objectifs: PAGE, emploiDuTemps: null, memoire: null },
  });
  try {
    const rep = await t.post('/api/taches', { titre: 'Pendant la panne', priorite: 'important' });
    assert.equal(rep.statut, 201);
    await t.app.pousserNotion();
    assert.equal(tache(t, rep.corps.id).notion_id, null);
    assert.equal(t.app.etat.notion.ok, false);
    assert.match(t.app.etat.notion.erreurs.join(' '), /indisponible/);
    panne = false;
    const r = await t.app.synchroniserNotion();
    assert.deepEqual(r.erreurs, []);
    assert.ok(tache(t, rep.corps.id).notion_id);
    assert.equal(textes(faux).filter((x) => x === 'Pendant la panne').length, 1);
  } finally { await t.fermer(); }
});

test('sans Notion connecté : rien ne change, aucun lien ni file d’attente', async () => {
  const { t, faux } = await appli({ notion: false });
  try {
    const p = (await t.post('/api/projets', { titre: 'Local', priorite: 'important' })).corps;
    const a = (await t.post('/api/taches', { titre: 'Locale', projet_id: p.id, echeance: '2027-01-01' })).corps;
    await t.patch(`/api/taches/${a.id}`, { titre: 'Locale 2', fait: true });
    await t.patch(`/api/projets/${p.id}`, { titre: 'Local 2' });
    await t.del(`/api/taches/${a.id}`);
    await t.del(`/api/projets/${p.id}`);
    await t.app.pousserNotion();
    assert.deepEqual(faux.appels, []);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM notion_a_archiver').get().n, 0);
  } finally { await t.fermer(); }
});
