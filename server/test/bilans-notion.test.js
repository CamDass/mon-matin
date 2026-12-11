// Bilans lus dans Notion : analyse des blocs, règles d'écriture, source « notion » (planificateur muet),
// détection de la page, transmission de la configuration Notion au lanceur. Faux Notion, aucun réseau.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { demarrerApp } from './aide.js';
import { bloc, fauxNotion, uuid } from './faux-notion.js';
import { analyserBlocs, importerBilansNotion, isoParis } from '../src/bilans-notion.js';
import { envClaude, envSansNotion } from '../src/claude.js';
import { lireBilan, marquerLu } from '../src/bilans.js';
import { creerBilan } from '../src/bilan-quotidien.js';

let n = 0;
const b = (type, texte, extra) => bloc(uuid(++n + 5000), type, texte, extra);
const h2 = (t) => b('heading_2', t);
const h3 = (t) => b('heading_3', t);
const puce = (t) => b('bulleted_list_item', t);
const para = (t) => b('paragraph', t);

/** Entrée de bilan type : titre, sujets, annonces, podcast facultatif. */
function entree(titre, { sujets = [], annonces = [], podcast = [] } = {}) {
  return [
    h2(titre),
    h3('Sujets traités'), ...sujets.map(puce),
    h3('Annoncé pour la suite (dates)'), ...annonces.map(puce),
    ...(podcast.length ? [h3('Texte du podcast envoyé'), ...podcast.map(para)] : []),
  ];
}
const SUJETS = ['Météo : 4 à 9 °C, couvert, pluie fine dans l\'après-midi. Vent faible.', 'Monde : un sommet s\'ouvre à Exemple-Ville.', 'Mot du jour : sérendipité'];
const MAINTENANT = new Date('2026-12-09T08:00:00+01:00'); // mercredi 9 décembre 2026

test('analyse : page complète (plus récent d\'abord, sous-page et intro ignorées)', () => {
  const { entrees, erreurs } = analyserBlocs([
    para('Voici les derniers bilans.'),
    ...entree('Bilan du mercredi 9 décembre 2026', { sujets: SUJETS, annonces: ['Jeudi 10 : visite chez le dentiste'], podcast: ['Bonjour, voici le bilan.', '', 'Bonne journée.'] }),
    ...entree('Bilan du mardi 8 décembre 2026 (il y a 1 jour)', { sujets: ['Météo : pluie.'] }),
    { id: uuid(9999), type: 'child_page', has_children: true, child_page: { title: 'Archives' } },
  ]);
  assert.deepEqual(erreurs, []);
  assert.equal(entrees.length, 2);
  const [a, c] = entrees;
  assert.equal(a.date, '2026-12-09');
  assert.equal(a.podcast, 'Bonjour, voici le bilan.\n\nBonne journée.');
  assert.deepEqual(a.sujets.map((s) => s.rubrique), ['Météo', 'Monde', 'Mot du jour']);
  assert.match(a.sujets[0].texte, /^4 à 9 °C/);
  assert.deepEqual(a.annonces, ['Jeudi 10 : visite chez le dentiste']);
  assert.equal(c.date, '2026-12-08');
  assert.equal(c.podcast, null);
  assert.deepEqual(c.sujets, [{ rubrique: 'Météo', texte: 'pluie.' }]);
});

test('analyse : « 1er », accents et casse libres, podcast vide ou retiré = null', () => {
  const { entrees, erreurs } = analyserBlocs([
    ...entree('BILAN DU JEUDI 1ER OCTOBRE 2026', { sujets: ['meteo: frais'], podcast: ['(supprimé)'] }),
    ...entree('bilan du mercredi 30 septembre 2026', { sujets: ['MONDE : calme'] }),
  ]);
  assert.deepEqual(erreurs, []);
  assert.deepEqual(entrees.map((e) => e.date), ['2026-10-01', '2026-09-30']);
  assert.equal(entrees[0].podcast, null);
  assert.equal(entrees[0].sujets[0].rubrique, 'Météo');
  assert.equal(entrees[1].sujets[0].rubrique, 'Monde');
});

test('analyse : jour de la semaine incohérent, année absente, doublon → entrée ignorée avec erreur', () => {
  const { entrees, erreurs } = analyserBlocs([
    ...entree('Bilan du lundi 9 décembre 2026', { sujets: ['Météo : x'] }),
    ...entree('Bilan du mercredi 9 décembre', { sujets: ['Météo : x'] }),
    ...entree('Bilan du mardi 8 décembre 2026', { sujets: ['Météo : première'] }),
    ...entree('Bilan du mardi 8 décembre 2026 (il y a 1 jour)', { sujets: ['Météo : seconde'] }),
  ]);
  assert.deepEqual(entrees.map((e) => e.date), ['2026-12-08']);
  assert.equal(entrees[0].sujets[0].texte, 'première');
  assert.equal(erreurs.length, 3);
  assert.match(erreurs[0], /lundi ne tombe pas le 2026-12-09/);
});

test('analyse : titres repliables et éléments imbriqués', () => {
  const sous = (type, texte, enfants) => ({ ...b(type, texte), has_children: true, enfants });
  const { entrees, erreurs } = analyserBlocs([
    sous('heading_2', 'Bilan du mercredi 9 décembre 2026', [
      sous('heading_3', 'Sujets traités', [
        sous('bulleted_list_item', 'Monde :', [puce('Premier fait'), puce('Second fait')]),
        puce('France : budget voté'),
      ]),
      sous('toggle', 'Texte du podcast envoyé', [para('Bonjour.'), para('Au revoir.')]),
    ]),
  ]);
  assert.deepEqual(erreurs, []);
  assert.equal(entrees.length, 1);
  assert.deepEqual(entrees[0].sujets, [
    { rubrique: 'Monde', texte: 'Premier fait\nSecond fait' },
    { rubrique: 'France', texte: 'budget voté' },
  ]);
  assert.equal(entrees[0].podcast, 'Bonjour.\n\nAu revoir.');
});

test('isoParis : décalage d\'été et d\'hiver', () => {
  assert.equal(isoParis(new Date('2026-12-09T05:42:00Z')), '2026-12-09T06:42:00+01:00');
  assert.equal(isoParis(new Date('2026-07-01T04:30:00Z')), '2026-07-01T06:30:00+02:00');
});

function importer(t, entrees, options = {}) {
  return importerBilansNotion({ db: t.db, dossierDonnees: t.dossier, entrees, maintenant: MAINTENANT, ...options });
}
const e = (date, { podcast = null, sujets = [{ rubrique: 'Météo', texte: 'Frais. Vent.' }], annonces = [] } = {}) => ({ date, podcast, sujets, annonces });
const contenu = (t, date) => JSON.parse(lireBilan(t.db, date).contenu);

test('écriture : création, format du bilan, accroche, heure de génération', async () => {
  const t = await demarrerApp();
  try {
    const r = importer(t, [e('2026-12-09', { podcast: 'Bonjour à tous.', annonces: ['Jeudi : dentiste'] }), e('2026-07-01')],
      { modifieLe: '2026-12-09T05:42:00.000Z' });
    assert.deepEqual([r.crees, r.nombre], [2, 2]);
    const jour = contenu(t, '2026-12-09');
    assert.equal(jour.source, 'notion');
    assert.equal(jour.genere_le, '2026-12-09T06:42:00+01:00');
    assert.equal(jour.accroche, 'Frais.');
    assert.equal(jour.podcast.texte, 'Bonjour à tous.');
    assert.equal(jour.meteo, undefined);
    assert.deepEqual(jour.rappels, []);
    assert.match(jour.bilan_rapide.markdown, /\*\*Météo\*\* : Frais\. Vent\./);
    assert.match(jour.bilan_rapide.markdown, /Annoncé pour la suite\*\*\n- Jeudi : dentiste/);
    assert.equal(contenu(t, '2026-07-01').genere_le, '2026-07-01T06:30:00+02:00');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM validations').get().n, 0, 'aucune validation depuis Notion');
    assert.ok(fs.existsSync(path.join(t.dossier, 'bilans', '2026-12-09.json')));
    // L'accroche n'affirme jamais « Rien à valider ».
    const liste = (await t.get('/api/bilans')).corps;
    assert.ok(liste.every((x) => !/valider/.test(x.accroche)));
    assert.equal(t.db.prepare('SELECT 1 FROM bilans').all().length, 2);
  } finally {
    await t.fermer();
  }
});

test('écriture : identique = aucune écriture ; lu_le gardé ; entrée complétée au passage suivant', async () => {
  const t = await demarrerApp();
  try {
    importer(t, [e('2026-12-09')], { modifieLe: '2026-12-09T05:30:00.000Z' }); // page en cours d'écriture : sans texte
    const avant = lireBilan(t.db, '2026-12-09');
    marquerLu(t.db, '2026-12-09', '2026-12-09T07:00:00+01:00');

    // Même contenu, page modifiée depuis : rien ne bouge (ni recu_le ni genere_le).
    const r = importer(t, [e('2026-12-09')], { modifieLe: '2026-12-09T06:50:00.000Z', maintenant: new Date('2026-12-09T09:00:00+01:00') });
    assert.deepEqual([r.identiques, r.crees, r.remplaces], [1, 0, 0]);
    const meme = lireBilan(t.db, '2026-12-09');
    assert.equal(meme.recu_le, avant.recu_le);
    assert.equal(meme.genere_le, avant.genere_le);

    // Le texte arrive : l'entrée est complétée, lu_le conservé.
    const r2 = importer(t, [e('2026-12-09', { podcast: 'Texte du jour.' })], { modifieLe: '2026-12-09T05:50:00.000Z' });
    assert.equal(r2.remplaces, 1);
    const fin = lireBilan(t.db, '2026-12-09');
    assert.equal(JSON.parse(fin.contenu).podcast.texte, 'Texte du jour.');
    assert.equal(fin.lu_le, '2026-12-09T07:00:00+01:00');
  } finally {
    await t.fermer();
  }
});

test('écriture : un bilan demo est remplacé, les autres demo supprimés (base + fichier) après un import réussi', async () => {
  const t = await demarrerApp();
  try {
    const ranger = (date, c) => {
      t.db.prepare('INSERT INTO bilans (date, contenu, genere_le, recu_le) VALUES (?, ?, ?, ?)').run(date, JSON.stringify(c), `${date}T06:00:00+01:00`, `${date}T06:00:00+01:00`);
      fs.writeFileSync(path.join(t.dossier, 'bilans', `${date}.json`), JSON.stringify(c));
    };
    ranger('2026-12-09', { demo: true, date: '2026-12-09', podcast: { texte: 'Texte fictif' } });
    ranger('2026-12-01', { demo: true, date: '2026-12-01', podcast: { texte: 'Texte fictif' } });
    ranger('2026-11-30', { date: '2026-11-30', podcast: { texte: 'Vrai bilan' } });
    // Une erreur (aucune entrée) ne supprime rien.
    assert.equal(importer(t, [], { nettoyerDemos: true }).demos_supprimes, 0);
    const r = importer(t, [e('2026-12-09')], { nettoyerDemos: true });
    assert.equal(contenu(t, '2026-12-09').source, 'notion', 'demo remplacé même sans texte');
    assert.equal(r.demos_supprimes, 1);
    assert.equal(lireBilan(t.db, '2026-12-01'), null);
    assert.ok(!fs.existsSync(path.join(t.dossier, 'bilans', '2026-12-01.json')));
    assert.ok(lireBilan(t.db, '2026-11-30'), 'un vrai bilan reste');
  } finally {
    await t.fermer();
  }
});

test('écriture : avec texte Notion remplace le bilan de l\'appli ; sans texte, il ne l\'écrase pas mais comble une date absente', async () => {
  const t = await demarrerApp();
  try {
    const appli = (date, texte) => t.db.prepare('INSERT INTO bilans (date, contenu, genere_le, recu_le) VALUES (?, ?, ?, ?)')
      .run(date, JSON.stringify({ date, podcast: texte ? { texte } : undefined, meteo: { min_c: 1, max_c: 2 } }), `${date}T05:10:00+01:00`, `${date}T05:10:00+01:00`);
    appli('2026-12-08', 'Texte rédigé par l\'appli');
    appli('2026-12-07', 'Autre texte de l\'appli');
    const r = importer(t, [e('2026-12-09'), e('2026-12-08'), e('2026-12-07', { podcast: 'Texte Notion' }), e('2026-12-06')]);
    assert.deepEqual([r.crees, r.remplaces, r.conserves], [2, 1, 1]);
    assert.equal(contenu(t, '2026-12-08').podcast.texte, 'Texte rédigé par l\'appli');
    assert.equal(contenu(t, '2026-12-07').podcast.texte, 'Texte Notion');
    assert.ok(lireBilan(t.db, '2026-12-06'), 'date absente comblée');
  } finally {
    await t.fermer();
  }
});

test('écriture : le texte de la veille est gardé quand l\'automatisation le retire ; une date future est ignorée', async () => {
  const t = await demarrerApp();
  try {
    importer(t, [e('2026-12-08', { podcast: 'Texte de la veille' })], { maintenant: new Date('2026-12-08T08:00:00+01:00') });
    const r = importer(t, [e('2026-12-09', { podcast: 'Texte du jour' }), e('2026-12-08'), e('2026-12-10', { podcast: 'Demain ?' })]);
    assert.deepEqual([r.futures, r.conserves, r.crees, r.nombre], [1, 1, 1, 2]);
    assert.equal(contenu(t, '2026-12-08').podcast.texte, 'Texte de la veille');
    assert.equal(lireBilan(t.db, '2026-12-10'), null);
    // Et ça reste stable aux passages suivants.
    const r2 = importer(t, [e('2026-12-09', { podcast: 'Texte du jour' }), e('2026-12-08')]);
    assert.deepEqual([r2.identiques, r2.conserves, r2.crees, r2.remplaces], [1, 1, 0, 0]);
  } finally {
    await t.fermer();
  }
});

// ------------------------------------------------------------------ Synchro complète avec le faux Notion

const JETON_TEST = 'ntn_jeton_de_test_0123456789';
const PAGE = uuid(201);

function pagesFaux() {
  return [
    { id: uuid(200), titre: 'Mémoire', parent: null, modifie: '2026-12-09T05:00:00.000Z' },
    { id: PAGE, titre: 'Mémoire des 7 derniers bilans', parent: null, modifie: '2026-12-09T05:42:00.000Z', blocs: [
      para('Intro.'),
      ...entree('Bilan du mercredi 9 décembre 2026', { sujets: SUJETS, podcast: ['Bonjour.'] }),
      ...entree('Bilan du mardi 8 décembre 2026 (il y a 1 jour)', { sujets: ['Monde : calme.'] }),
    ] },
    { id: uuid(202), titre: 'Mémoire des 7 derniers bilans', parent: null, modifie: '2026-11-01T05:00:00.000Z' },
    { id: uuid(203), titre: 'Bilans du matin', parent: null, modifie: '2026-10-01T05:00:00.000Z' },
    { id: uuid(204), titre: 'Archives', parent: PAGE, blocs: [h2('Bilan du lundi 7 décembre 2026')] },
  ];
}

async function appNotion(options = {}) {
  const faux = fauxNotion(pagesFaux(), options);
  const t = await demarrerApp({ fetch: faux.fetch });
  t.app.reglages.ecrireNotion({ jeton: JETON_TEST });
  return { t, faux };
}

test('synchro : page trouvée (la plus récente parmi les homonymes), import, mode notion', async () => {
  const { t, faux } = await appNotion();
  try {
    t.app.reglages.ecrireBilan({ source: 'notion' });
    const r = await t.app.bilanNotion.synchroniser(MAINTENANT);
    assert.equal(r.ok, true, JSON.stringify(r.erreurs));
    assert.equal(r.page.id, PAGE);
    assert.equal(r.nombre, 2);
    assert.ok(lireBilan(t.db, '2026-12-09'));
    assert.equal(lireBilan(t.db, '2026-12-07'), null, 'la sous-page est ignorée');
    const regl = (await t.get('/api/reglages')).corps.bilan;
    assert.equal(regl.source, 'notion');
    assert.equal(regl.notion.page.id, PAGE);
    assert.equal(regl.notion.page.auto, true);
    assert.equal(regl.notion.page.autres, 2);
    assert.equal(regl.notion.nombre, 2);
    assert.deepEqual(regl.notion.erreurs, []);
    assert.ok(regl.notion.derniere_synchro);
    assert.ok(!JSON.stringify(regl).includes(JETON_TEST));
    assert.ok(faux.appels.includes('POST /search'));
  } finally {
    await t.fermer();
  }
});

test('synchro : page configurée à la main (adresse), recherche non utilisée', async () => {
  const { t, faux } = await appNotion();
  try {
    const r = await t.put('/api/reglages/bilan', { source: 'notion', page_bilans: `https://www.notion.so/Memoire-${PAGE.replace(/-/g, '')}` });
    assert.equal(r.statut, 200);
    assert.equal(r.corps.bilan.page_bilans, PAGE);
    assert.equal(r.corps.bilan.notion.ok, true, 'passer en mode notion synchronise tout de suite');
    assert.equal(r.corps.bilan.notion.page.auto, false);
    assert.ok(!faux.appels.includes('POST /search'));
    assert.equal((await t.put('/api/reglages/bilan', { page_bilans: 'pas une page' })).statut, 400);
    assert.equal((await t.put('/api/reglages/bilan', { source: 'ailleurs' })).statut, 400);
  } finally {
    await t.fermer();
  }
});

test('synchro : une erreur Notion ne supprime rien et est expliquée', async () => {
  const { t } = await appNotion({ jetonValide: 'autre-jeton' });
  try {
    t.db.prepare('INSERT INTO bilans (date, contenu, recu_le) VALUES (?, ?, ?)').run('2026-12-01', '{"demo":true}', '2026-12-01T06:00:00+01:00');
    t.app.reglages.ecrireBilan({ source: 'notion' });
    const r = await t.app.bilanNotion.synchroniser(MAINTENANT);
    assert.equal(r.ok, false);
    assert.match(r.erreurs[0], /Notion/);
    assert.ok(lireBilan(t.db, '2026-12-01'), 'rien supprimé');
    // Sans jeton : message clair.
    t.app.reglages.oublierNotion();
    const r2 = await t.app.bilanNotion.synchroniser(MAINTENANT);
    assert.match(r2.erreurs[0], /n'est pas connecté/);
  } finally {
    await t.fermer();
  }
});

test('mode notion : planificateur muet, pas de prochain, lancement manuel refusé, récupération manuelle', async () => {
  const { t } = await appNotion();
  try {
    const a = (s) => new Date(`2026-12-04T${s}:00+01:00`);
    // Mode appli : la route de récupération refuse.
    assert.equal((await t.post('/api/bilans/notion', {})).statut, 409);

    t.app.reglages.ecrireBilan({ source: 'notion', page_bilans: null });
    assert.equal(t.app.bilan.verifier(a('08:00')), false, 'aucun bilan lancé par l\'appli');
    assert.equal(t.app.bilan.etat.enCours, false);
    assert.equal(t.app.bilan.prochain(a('03:00')), null);
    assert.equal((await t.get('/api/bilan/execution')).corps.prochain, null);
    const lancer = await t.post('/api/bilan/lancer', {});
    assert.equal(lancer.statut, 409);
    assert.match(lancer.corps.erreur, /Notion/);

    const r = await t.post('/api/bilans/notion', {});
    assert.equal(r.statut, 200);
    assert.equal(r.corps.ok, true);
    assert.equal(r.corps.nombre, 2);

    // De retour en mode appli : le planificateur reprend.
    await t.put('/api/reglages/bilan', { source: 'appli' });
    assert.ok(t.app.bilan.prochain(a('03:00')));
  } finally {
    await t.fermer();
  }
});

test('synchro : cadence (10 min, 2 min le matin tant que le texte manque), une seule à la fois', async () => {
  const { t } = await appNotion();
  try {
    const hm = (s) => new Date(`2026-12-09T${s}:00+01:00`);
    assert.equal(t.app.bilanNotion.doitSynchroniser(hm('07:00')), false, 'mode appli : jamais');
    t.app.reglages.ecrireBilan({ source: 'notion' });
    assert.equal(t.app.bilanNotion.doitSynchroniser(hm('07:00')), true, 'au démarrage');
    const [p1, p2] = [t.app.bilanNotion.synchroniser(hm('07:00')), t.app.bilanNotion.synchroniser(hm('07:00'))];
    assert.equal(p1, p2, 'une seule à la fois');
    await p1;
    assert.equal(t.app.bilanNotion.doitSynchroniser(hm('07:01')), false);
    // Le bilan du jour a déjà son texte (importé) : cadence normale.
    assert.equal(t.app.bilanNotion.doitSynchroniser(hm('07:03')), false);
    assert.equal(t.app.bilanNotion.doitSynchroniser(hm('07:11')), true);
    // Sans texte du jour : toutes les 2 minutes le matin seulement.
    t.db.prepare('DELETE FROM bilans').run();
    assert.equal(t.app.bilanNotion.doitSynchroniser(hm('07:03')), true);
    assert.equal(t.app.bilanNotion.doitSynchroniser(hm('07:01')), false);
    await t.app.bilanNotion.synchroniser(hm('11:00'));
    t.db.prepare('DELETE FROM bilans').run();
    assert.equal(t.app.bilanNotion.doitSynchroniser(hm('11:03')), false, 'hors 6 h - 10 h : 10 min');
    assert.equal(t.app.bilanNotion.doitSynchroniser(hm('11:11')), true);
  } finally {
    await t.fermer();
  }
});

// ------------------------------------------------------------------ Configuration Notion transmise au lanceur

test('lanceur : la configuration Notion de l\'appli est transmise, jamais affichée dans le journal', async () => {
  const t = await demarrerApp();
  try {
    const pages = { objectifs: uuid(301), emploi_du_temps: uuid(302), memoire: uuid(303) };
    t.app.reglages.ecrireNotion({ jeton: JETON_TEST, ...pages });
    assert.equal((await t.post('/api/bilan/lancer', {})).statut, 200);
    for (let i = 0; i < 100 && t.app.bilan.etat.enCours; i++) await new Promise((r) => setTimeout(r, 50));
    const faux = JSON.parse(fs.readFileSync(path.join(t.dossier, 'faux-lanceur.json'), 'utf8'));
    assert.equal(faux.env.MONMATIN_NOTION_TOKEN, JETON_TEST);
    assert.equal(faux.env.MONMATIN_NOTION_OBJECTIFS, pages.objectifs);
    assert.equal(faux.env.MONMATIN_NOTION_EMPLOI_DU_TEMPS, pages.emploi_du_temps);
    assert.equal(faux.env.MONMATIN_NOTION_MEMOIRE, pages.memoire);
    const suivi = await t.get('/api/bilan/execution');
    assert.ok(!suivi.texte.includes(JETON_TEST), 'jeton masqué');
    assert.match(suivi.corps.journal, /notion : \*\*\*/);
  } finally {
    await t.fermer();
  }
});

test('claude : ni Claude ni ses agents ne reçoivent la configuration Notion', () => {
  const base = { MONMATIN_NOTION_TOKEN: 'x', MONMATIN_NOTION_MEMOIRE: 'y', MONMATIN_PORT: '1', PATH: 'p' };
  assert.deepEqual(envSansNotion(base), { MONMATIN_PORT: '1', PATH: 'p' });
  const env = envClaude({ methode: 'jeton', jeton: 'sk-ant-oat01-aaaaaaaaaaaaaaaa' }, base);
  assert.equal(env.MONMATIN_NOTION_TOKEN, undefined);
  assert.equal(env.MONMATIN_PORT, '1');
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, 'sk-ant-oat01-aaaaaaaaaaaaaaaa');
});

// ------------------------------------------------------------------ Texte du podcast : celui de Notion, à l'identique

test('podcast : le texte affiché et lu est exactement celui de Notion (paragraphes, espaces, ponctuation)', async () => {
  const paragraphes = [
    'Bonjour, voici le bilan du jour.',
    'Il fait  4 °C **à midi**.\nPuis « du soleil »… et c\'est tout !',
    'Bonne journée.  ',
  ];
  const pages = [{ id: PAGE, titre: 'Mémoire des 7 derniers bilans', parent: null, modifie: '2026-12-09T05:42:00.000Z', blocs: [
    ...entree('Bilan du mercredi 9 décembre 2026', { sujets: SUJETS, podcast: [paragraphes[0], '', paragraphes[1], '   ', paragraphes[2]] }),
  ] }];
  const t = await demarrerApp({ fetch: fauxNotion(pages).fetch });
  try {
    t.app.reglages.ecrireNotion({ jeton: JETON_TEST });
    t.app.reglages.ecrireBilan({ source: 'notion' });
    assert.equal((await t.app.bilanNotion.synchroniser(MAINTENANT)).ok, true);
    const attendu = [paragraphes[0], paragraphes[1], paragraphes[2].trim()].join('\n\n');
    const bilan = (await t.get('/api/bilans/2026-12-09')).corps;
    assert.equal(bilan.podcast.texte, attendu, 'aucune reformulation ni nettoyage');
    assert.equal(bilan.podcast.texte.split('\n\n').length, 3, 'paragraphes conservés');
    assert.equal(bilan.podcast.mots, attendu.split(/\s+/).filter(Boolean).length);
    assert.equal(bilan.source, 'notion');
  } finally {
    await t.fermer();
  }
});

// ------------------------------------------------------------------ Source automatique

/** Application avec détection active (synchroNotion) et Notion connecté après le démarrage. */
async function appDetection(pages, options = {}) {
  const faux = fauxNotion(pages, options);
  const t = await demarrerApp({ fetch: faux.fetch, synchroNotion: true });
  await t.app.bilanNotion.detectionEnCours(); // détection du démarrage (sans jeton) terminée
  t.app.reglages.ecrireNotion({ jeton: JETON_TEST });
  return { t, faux };
}

test('source automatique : jamais choisie + page lisible → « notion » enregistrée et import', async () => {
  const { t } = await appDetection(pagesFaux());
  try {
    assert.equal(t.app.reglages.sourceChoisie(), false);
    assert.equal(t.app.reglages.bilan().source, 'appli');
    assert.equal(await t.app.bilanNotion.detecterSource(MAINTENANT), 'notion');
    assert.equal(t.app.reglages.bilan().source, 'notion');
    assert.equal(t.app.reglages.sourceChoisie(), true, 'enregistrée');
    assert.ok(lireBilan(t.db, '2026-12-09'), 'bilans importés');
    assert.equal(t.app.bilanNotion.etat().nombre, 2);
    // Un choix explicite ultérieur n'est plus modifié.
    await t.put('/api/reglages/bilan', { source: 'appli' });
    assert.equal(await t.app.bilanNotion.detecterSource(MAINTENANT), 'choisie');
    assert.equal(t.app.reglages.bilan().source, 'appli');
  } finally {
    await t.fermer();
  }
});

test('source automatique : page sans entrée lisible, page absente ou erreur Notion → « appli », rien d\'enregistré', async () => {
  const vide = [{ id: PAGE, titre: 'Mémoire des 7 derniers bilans', parent: null, blocs: [para('Rien de lisible ici.')] }];
  for (const [pages, options] of [[vide, {}], [[], {}], [pagesFaux(), { jetonValide: 'autre-jeton' }]]) {
    const { t } = await appDetection(pages, options);
    try {
      assert.equal(await t.app.bilanNotion.detecterSource(MAINTENANT), 'appli');
      assert.equal(t.app.reglages.bilan().source, 'appli');
      assert.equal(t.app.reglages.sourceChoisie(), false, 'nouvel essai possible plus tard');
      assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM bilans').get().n, 0);
    } finally {
      await t.fermer();
    }
  }
});

test('source automatique : un choix explicite (appli ou notion) n\'est jamais modifié ; enregistrer l\'heure n\'est pas un choix', async () => {
  const { t, faux } = await appDetection(pagesFaux());
  try {
    await t.put('/api/reglages/bilan', { heure: '06:15' });
    assert.equal(t.app.reglages.sourceChoisie(), false, 'l\'heure seule ne choisit pas la source');
    await t.put('/api/reglages/bilan', { source: 'appli' });
    faux.appels.length = 0;
    assert.equal(await t.app.bilanNotion.detecterSource(MAINTENANT), 'choisie');
    assert.equal(t.app.reglages.bilan().source, 'appli');
    assert.deepEqual(faux.appels, [], 'aucune recherche Notion');
    await t.put('/api/reglages/bilan', { source: 'notion' });
    await t.put('/api/reglages/bilan', { heure: '07:00' });
    assert.equal(t.app.reglages.bilan().source, 'notion');
  } finally {
    await t.fermer();
  }
});

test('source automatique : connexion de Notion (installation) → détection, réponse et état', async () => {
  const faux = fauxNotion(pagesFaux());
  const t = await demarrerApp({ fetch: faux.fetch, synchroNotion: true });
  try {
    assert.equal((await t.get('/api/installation')).corps.bilan_source, 'appli');
    const r = await t.post('/api/installation/notion', { jeton: JETON_TEST });
    assert.equal(r.statut, 200);
    assert.equal(r.corps.bilan_source, 'notion');
    assert.equal((await t.get('/api/installation')).corps.bilan_source, 'notion');
    assert.ok(lireBilan(t.db, '2026-12-08') || lireBilan(t.db, '2026-12-09'));
  } finally {
    await t.fermer();
  }
});

test('source automatique : désactivée avec config.synchroNotion = false (tests)', async () => {
  const faux = fauxNotion(pagesFaux());
  const t = await demarrerApp({ fetch: faux.fetch });
  try {
    t.app.reglages.ecrireNotion({ jeton: JETON_TEST });
    assert.equal(await t.app.bilanNotion.detecterSource(MAINTENANT), 'appli');
    assert.equal(t.app.reglages.sourceChoisie(), false);
    assert.deepEqual(faux.appels, []);
  } finally {
    await t.fermer();
  }
});

test('source automatique : le planificateur attend la détection avant son rattrapage (60 s au plus)', async (ctx) => {
  const attendreFin = async (t) => { for (let i = 0; i < 100 && t.app.bilan.etat.enCours; i++) await new Promise((r) => setTimeout(r, 50)); };
  const creer = (t, detection) => creerBilan({ db: t.db, config: { ...t.app.config, planificateurBilan: true }, reglages: t.app.reglages, serveur: t.app.serveur, detectionEnCours: () => detection });
  const instant = () => new Promise((r) => setTimeout(r, 20));

  // Détection terminée en « notion » : aucun bilan lancé par l'appli.
  let t = await demarrerApp();
  try {
    t.app.reglages.ecrireBilan({ heure: '00:00' });
    let fin;
    const detection = new Promise((r) => { fin = r; });
    const planificateur = creer(t, detection);
    planificateur.demarrer();
    await instant();
    assert.equal(t.db.prepare("SELECT 1 FROM parametres WHERE cle = 'bilan_execution'").get(), undefined, 'rien lancé pendant la détection');
    t.app.reglages.ecrireBilan({ source: 'notion' });
    fin('notion');
    await instant();
    assert.equal(planificateur.etat.enCours, false);
    assert.equal(t.db.prepare("SELECT 1 FROM parametres WHERE cle = 'bilan_execution'").get(), undefined, 'source notion : pas de rattrapage');
    planificateur.arreter();
  } finally {
    await t.fermer();
  }

  // Détection terminée en « appli » : le rattrapage a lieu après elle.
  t = await demarrerApp();
  try {
    t.app.reglages.ecrireBilan({ heure: '00:00' });
    let fin;
    const planificateur = creer(t, new Promise((r) => { fin = r; }));
    planificateur.demarrer();
    await instant();
    assert.equal(planificateur.etat.enCours, false);
    fin('appli');
    await instant();
    assert.ok(planificateur.etat.enCours || planificateur.etat.debut, 'rattrapage après la détection');
    await new Promise((r) => { const v = setInterval(() => { if (!planificateur.etat.enCours) { clearInterval(v); r(); } }, 20); });
    planificateur.arreter();
  } finally {
    await t.fermer();
  }

  // Détection qui ne finit pas : le rattrapage a lieu après 60 s.
  ctx.mock.timers.enable({ apis: ['setTimeout'] });
  t = await demarrerApp();
  try {
    t.app.reglages.ecrireBilan({ heure: '00:00' });
    const planificateur = creer(t, new Promise(() => {}));
    planificateur.demarrer();
    ctx.mock.timers.tick(59_000);
    assert.equal(planificateur.etat.debut, null, 'toujours en attente à 59 s');
    ctx.mock.timers.tick(1_000);
    assert.ok(planificateur.etat.debut, 'rattrapage à 60 s');
    ctx.mock.timers.reset();
    await attendreFin(t);
    planificateur.arreter();
  } finally {
    ctx.mock.timers.reset();
    await t.fermer();
  }
});
