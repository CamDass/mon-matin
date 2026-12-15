// Météo du jour écrite dans Notion : faux OpenWeather et faux Notion, aucun appel réseau.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demarrerApp } from './aide.js';
import { bloc, fauxNotion, uuid, PARENT } from './faux-notion.js';
import { codePays, composerLignes, MAX_ESSAIS, resumeAccueil, TITRE_PAGE } from '../src/meteo.js';
import { envClaude } from '../src/claude.js';

const CLE = 'cle-openweather-de-test';
const PAGE_BILANS = uuid(1);
const PAGE_METEO = uuid(2);
const MAINTENANT = new Date('2026-12-14T06:00:00+01:00');

const unix = (texte) => Date.parse(texte) / 1000;
const creneau = (quand, temp, extra = {}) => ({
  dt: unix(quand), main: { temp, temp_min: temp, temp_max: temp }, weather: [{ description: 'couvert' }], wind: { speed: 5, gust: 10 }, pop: 0, ...extra,
});
const PREVISIONS = [
  creneau('2026-12-14T04:00:00+01:00', -20), // passé : ignoré
  creneau('2026-12-14T07:00:00+01:00', 2),
  creneau('2026-12-14T16:00:00+01:00', 9, { pop: 0.8, rain: { '3h': 2.4 }, weather: [{ description: 'légère pluie' }] }),
  creneau('2026-12-15T01:00:00+01:00', -1, { snow: { '3h': 1 }, pop: 0.4 }),
  creneau('2026-12-15T13:00:00+01:00', 4),
  creneau('2026-12-16T13:00:00+01:00', 30), // après-demain : ignoré
];
const INSTANT = { main: { temp: 3.4, feels_like: 0.6 }, weather: [{ description: 'brume' }], wind: { speed: 2 } };

/** fetch commun : OpenWeather simulé (`meteo` : panne, ville inconnue), le reste va au faux Notion. */
function faux(pages, meteo = {}) {
  const notion = fauxNotion(pages, meteo.notion);
  const appels = [];
  const fetch = async (url, init) => {
    const u = new URL(url);
    if (u.hostname !== 'api.openweathermap.org') return notion.fetch(url, init);
    appels.push(u);
    if (meteo.panne) throw new TypeError(`fetch failed ${url}`);
    if (meteo.statut) return new Response(JSON.stringify({ message: `refus ${url}` }), { status: meteo.statut });
    const corps = u.pathname === '/geo/1.0/direct'
      ? (meteo.inconnue ? [] : [{ name: 'Paris', local_names: { fr: 'Paris' }, lat: 48.85, lon: 2.35, country: 'FR' }])
      : u.pathname === '/data/2.5/forecast' ? { city: { timezone: 3600 }, list: PREVISIONS }
        : u.pathname === '/data/2.5/weather' ? INSTANT : null;
    return new Response(JSON.stringify(corps), { status: corps ? 200 : 404 });
  };
  return { fetch, notion, appels, meteo };
}

const racine = { id: PARENT, titre: 'Mon matin' };
const bilans = { id: PAGE_BILANS, titre: 'Mémoire des 7 derniers bilans', parent: PARENT };
const pageMeteo = (blocs = []) => ({ id: PAGE_METEO, titre: TITRE_PAGE, parent: PARENT, blocs });

async function preparer(pages, options = {}, { cle = CLE, reglage = {} } = {}) {
  const f = faux(pages, options);
  const t = await demarrerApp({ fetch: f.fetch }, cle ? { OPENWEATHER_API_KEY: cle } : {});
  t.app.reglages.ecrireNotion({ jeton: 'ntn_jeton_de_test_123' });
  t.app.reglages.ecrireMeteoNotion({ actif: true, ville: 'Paris', pays: 'FR', ...reglage });
  return { t, f };
}

const textes = (page) => page.blocs.filter((b) => !b.archived && b.type === 'paragraph').map((b) => b.paragraph.rich_text[0].plain_text);
const actualiser = (t) => t.post(`/api/reglages/meteo-notion/actualiser?maintenant=${encodeURIComponent('2026-12-14T06:00:00+01:00')}`, {});
const hm = (heure, jour = '14') => new Date(`2026-12-${jour}T${heure}:00+01:00`);

test('météo : pays par nom français ou code ISO', () => {
  for (const [saisie, code] of [['France', 'FR'], ['fr', 'FR'], ['  états-unis ', 'US'], ['Allemagne', 'DE'], ['Côte d’Ivoire', 'CI'], ['UK', 'GB']]) {
    assert.equal(codePays(saisie), code, saisie);
  }
  for (const saisie of ['', 'ZZ', 'QQ', 'Atlantide', null]) assert.equal(codePays(saisie), null, String(saisie));
});

test('météo : jours de la ville, créneaux restants seulement, unités', () => {
  const lignes = composerLignes({ lieu: { nom: 'Paris', pays: 'FR' }, instant: INSTANT, previsions: PREVISIONS, decalage: 3600 }, MAINTENANT);
  assert.equal(lignes[0], 'Météo du lundi 14 décembre 2026 (2026-12-14) : Paris, France. Relevé à 06:00 (heure de Paris).');
  assert.match(lignes[1], /^Aujourd'hui : en ce moment 3 °C \(ressenti 1 °C\), brume, vent 7 km\/h\. .*à partir de 7 h/);
  assert.match(lignes[1], /de 2 à 9 °C ; ciel : couvert, légère pluie ; pluie 2,4 mm ; probabilité de précipitations jusqu'à 80 % \(créneaux concernés : vers 16 h\) ; vent jusqu'à 18 km\/h ; rafales jusqu'à 36 km\/h/);
  assert.match(lignes[2], /^Demain : de -1 à 4 °C .*neige 1 mm .*vers 1 h/);
  assert.equal(lignes[3], 'Source : OpenWeather');
  const soir = composerLignes({ lieu: { nom: 'Paris', pays: 'FR' }, instant: INSTANT, previsions: PREVISIONS, decalage: 3600 }, hm('23:30'));
  assert.match(soir[1], /Plus de prévision pour le reste de la journée\.$/);
});

test('météo : page créée à côté des bilans, puis réutilisée ; ancien texte archivé après ajout', async () => {
  const { t, f } = await preparer([racine, bilans]);
  try {
    let r = await actualiser(t);
    assert.equal(r.statut, 200);
    assert.equal(r.corps.derniere_erreur, null);
    assert.ok(r.corps.dernier_succes);
    const pages = () => [...f.notion.pages.values()].filter((p) => p.titre === TITRE_PAGE);
    assert.equal(pages().length, 1);
    assert.equal(pages()[0].parent, PARENT);
    assert.equal(textes(pages()[0]).length, 4);

    f.notion.appels.length = 0;
    r = await actualiser(t);
    assert.equal(r.corps.derniere_erreur, null);
    assert.equal(pages().length, 1);
    assert.equal(textes(pages()[0]).length, 4, 'ancien texte archivé');
    const ecritures = f.notion.appels.filter((a) => a.startsWith('PATCH'));
    assert.match(ecritures[0], /\/children$/, 'ajout avant archivage');
    assert.equal(ecritures.length, 5);

    assert.equal(f.appels[0].searchParams.get('q'), 'Paris,FR');
    assert.equal(f.appels[1].searchParams.get('units'), 'metric');
    assert.equal(f.appels[1].searchParams.get('lang'), 'fr');
    assert.ok(!f.appels.some((u) => u.pathname.includes('onecall')));
  } finally {
    await t.fermer();
  }
});

test('météo : page retrouvée par son titre exact ; sous-pages et bases jamais archivées', async () => {
  const blocs = [
    bloc(uuid(10), 'paragraph', 'vieux texte'),
    { id: uuid(11), type: 'child_database', has_children: false, child_database: { title: 'Base' } },
    { id: uuid(12), type: 'child_page', has_children: true, child_page: { title: 'Sous-page' } },
  ];
  const piege = { id: uuid(3), titre: `${TITRE_PAGE} (archives)`, parent: PARENT, blocs: [bloc(uuid(13), 'paragraph', 'à garder')] };
  const { t, f } = await preparer([racine, bilans, pageMeteo(blocs), piege]);
  try {
    assert.equal((await actualiser(t)).corps.derniere_erreur, null);
    const page = f.notion.pages.get(PAGE_METEO);
    assert.deepEqual(page.blocs.filter((b) => b.archived).map((b) => b.id), [uuid(10)]);
    assert.equal(textes(page).length, 4);
    assert.deepEqual(textes(f.notion.pages.get(uuid(3))), ['à garder']);
    assert.equal(f.notion.pages.size, 4);
  } finally {
    await t.fermer();
  }
});

test('météo : adresse réglée vers une autre page, ou sous les bilans : rien n’est écrit', async () => {
  const autre = { id: uuid(3), titre: 'Journal', parent: PARENT, blocs: [bloc(uuid(10), 'paragraph', 'précieux')] };
  const dessous = { ...pageMeteo([bloc(uuid(11), 'paragraph', 'vieux')]), parent: PAGE_BILANS };
  for (const [page, motif] of [[autre, /n'est pas « Météo du jour »/], [dessous, /sous la page des bilans/]]) {
    const { t, f } = await preparer([racine, bilans, structuredClone(page)], {}, { reglage: { page: page.id } });
    try {
      assert.match((await actualiser(t)).corps.derniere_erreur.message, motif);
      assert.ok(!f.notion.appels.some((a) => a.startsWith('PATCH') || a === 'POST /pages'), f.notion.appels.join());
    } finally {
      await t.fermer();
    }
  }
});

test('météo : création impossible (bilans à la racine ou absents), message d’aide', async () => {
  for (const pages of [[{ ...bilans, parent: undefined }], [racine]]) {
    const { t, f } = await preparer(pages);
    try {
      assert.match((await actualiser(t)).corps.derniere_erreur.message, /Impossible de créer .*Connexions/);
      assert.ok(!f.notion.appels.includes('POST /pages'));
    } finally {
      await t.fermer();
    }
  }
});

test('météo : erreurs OpenWeather claires, sans clé ni URL, Notion intact', async () => {
  for (const [options, motif] of [[{ panne: true }, /injoignable/], [{ statut: 401 }, /refusé la clé/], [{ statut: 500 }, /HTTP 500/], [{ inconnue: true }, /Ville introuvable/]]) {
    const { t, f } = await preparer([racine, bilans], options);
    try {
      const r = await actualiser(t);
      assert.match(r.corps.derniere_erreur.message, motif);
      assert.ok(!r.texte.includes(CLE) && !r.texte.includes('appid') && !r.texte.includes('http://') && !r.texte.includes('https://'));
      assert.equal(f.notion.appels.length, 0);
      assert.ok(!JSON.stringify(t.db.prepare('SELECT * FROM parametres').all()).includes(CLE));
    } finally {
      await t.fermer();
    }
  }
});

test('météo : réglages, validation, clé absente', async () => {
  const { t } = await preparer([racine], {}, { cle: null, reglage: { actif: false, ville: null, pays: null } });
  try {
    let r = (await t.get('/api/reglages')).corps.meteo_notion;
    assert.deepEqual([r.actif, r.ville, r.pays, r.heure, r.page, r.cle_presente], [false, null, null, '06:00', null, false]);
    const put = (corps) => t.put('/api/reglages/meteo-notion', corps);
    assert.equal((await put({ actif: true })).statut, 400);
    assert.equal((await put({ pays: 'Atlantide' })).statut, 400);
    assert.equal((await put({ ville: 'Paris,FR' })).statut, 400);
    assert.equal((await put({ heure: '6h' })).statut, 400);
    assert.equal((await put({ page: 'pas une page' })).statut, 400);
    r = (await put({ actif: true, ville: 'Paris', pays: 'france', heure: '05:45' })).corps.meteo_notion;
    assert.deepEqual([r.actif, r.pays, r.pays_nom, r.heure], [true, 'FR', 'France', '05:45']);
    assert.equal((await actualiser(t)).statut, 503);
    assert.equal(t.app.meteoNotion.verifier(MAINTENANT), false, 'sans clé : aucun essai');
  } finally {
    await t.fermer();
  }
});

test('météo : une fois par jour à l’heure réglée, rattrapage le jour même', async () => {
  const { t, f } = await preparer([racine, bilans, pageMeteo()]);
  try {
    const verifier = (quand) => t.app.meteoNotion.verifier(quand);
    assert.equal(verifier(hm('05:59')), false);
    // Un essai manuel avant l'heure ne remplace pas le relevé du matin.
    assert.equal(await t.app.meteoNotion.actualiser(hm('05:00')), true);
    assert.equal(await verifier(hm('09:30')), true, 'rattrapage');
    assert.equal(verifier(hm('09:45')), false);
    assert.equal(verifier(hm('05:59', '15')), false);
    assert.equal(await verifier(hm('06:00', '15')), true);
    t.app.reglages.ecrireMeteoNotion({ actif: false });
    assert.equal(verifier(hm('06:00', '16')), false);
    assert.equal(f.appels.length, 9);
  } finally {
    await t.fermer();
  }
});

test('météo : nouvel essai toutes les 10 minutes, nombre borné', async () => {
  const { t, f } = await preparer([racine, bilans, pageMeteo()], { panne: true });
  try {
    const verifier = (quand) => t.app.meteoNotion.verifier(quand);
    const debut = hm('06:00').getTime();
    const a = (minutes) => new Date(debut + minutes * 60_000);
    assert.equal(await verifier(a(0)), false);
    assert.equal(f.appels.length, 1);
    assert.equal(verifier(a(9)), false);
    assert.equal(f.appels.length, 1);
    for (let i = 1; i < MAX_ESSAIS + 3; i++) await verifier(a(10 * i));
    assert.equal(f.appels.length, MAX_ESSAIS);
    f.meteo.panne = false;
    await verifier(hm('06:00', '15'));
    assert.equal(t.app.meteoNotion.etatPublic().derniere_erreur, null, 'compteur remis à zéro le lendemain');
  } finally {
    await t.fermer();
  }
});

test('météo : planificateur coupé en test, clé retirée de l’environnement de Claude', async () => {
  const { t, f } = await preparer([racine, bilans]);
  try {
    assert.equal(t.app.config.planificateurMeteo, false);
    assert.equal(f.appels.length, 0);
    assert.equal(envClaude(null, { OPENWEATHER_API_KEY: CLE }).OPENWEATHER_API_KEY, undefined);
  } finally {
    await t.fermer();
  }
});

const PARIS = { lieu: { nom: 'Paris', pays: 'FR' }, decalage: 3600 };
const enMinutes = (minutes) => encodeURIComponent(new Date(MAINTENANT.getTime() + minutes * 60_000).toISOString());

test('météo accueil : ciel, précipitations à venir, température de l’après-midi', () => {
  const avant = resumeAccueil({ ...PARIS, instant: INSTANT, previsions: PREVISIONS }, MAINTENANT);
  assert.equal(avant.ville, 'Paris');
  assert.equal(avant.temp_c, 3);
  assert.equal(avant.ressenti_c, 1);
  assert.equal(avant.conditions, 'Brume');
  assert.equal(avant.texte, "brume, pluie vers 16 h, 9 °C l'après-midi");
  assert.deepEqual([avant.min_c, avant.max_c], [2, 9], 'créneau passé ignoré');

  // Il pleut : « averses jusqu'à 11 h, 9 °C l'après-midi ».
  const maintenant = new Date('2026-12-14T10:05:00+01:00');
  const averses = { main: { temp: 6, feels_like: 4 }, weather: [{ main: 'Rain', description: 'averses' }], rain: { '1h': 0.4 } };
  const previsions = [
    creneau('2026-12-14T11:00:00+01:00', 7, { pop: 0.7, rain: { '3h': 1 } }),
    creneau('2026-12-14T14:00:00+01:00', 9, { pop: 0.1 }),
    creneau('2026-12-14T17:00:00+01:00', 8),
  ];
  const r = resumeAccueil({ ...PARIS, instant: averses, previsions }, maintenant);
  assert.equal(r.texte, "averses jusqu'à 11 h, 9 °C l'après-midi");
  assert.equal(r.temp_c, 6);

  // Après 15 h : plus de température d'après-midi ; plus aucune prévision : ciel actuel seul.
  assert.equal(resumeAccueil({ ...PARIS, instant: INSTANT, previsions: PREVISIONS }, hm('16:30')).texte, 'brume');
  assert.equal(resumeAccueil({ ...PARIS, instant: INSTANT, previsions: [] }, MAINTENANT).texte, 'brume');
});

test('météo accueil : relevé à l’ouverture de la page, réutilisé 5 minutes, ancien relevé gardé en cas de panne', async () => {
  const { t, f } = await preparer([racine, bilans]);
  try {
    let r = await t.get(`/api/meteo?maintenant=${enMinutes(0)}`);
    assert.equal(r.statut, 200);
    assert.equal(r.corps.meteo.ville, 'Paris');
    assert.equal(r.corps.meteo.temp_c, 3);
    assert.equal(f.appels.length, 3, 'géocodage, prévisions, instant présent');
    assert.ok(!r.texte.includes(CLE) && !r.texte.includes('appid'));

    await t.get(`/api/meteo?maintenant=${enMinutes(4)}`);
    assert.equal(f.appels.length, 3, 'moins de 5 minutes : pas de nouvel appel');
    await t.get(`/api/meteo?maintenant=${enMinutes(6)}`);
    assert.equal(f.appels.length, 6, 'plus de 5 minutes : nouveau relevé');

    // L'accueil porte le relevé en direct, sans appel réseau.
    const accueil = (await t.get(`/api/accueil?maintenant=${enMinutes(7)}`)).corps;
    assert.equal(accueil.meteo.source, 'openweather');
    assert.equal(accueil.meteo.ville, 'Paris');
    assert.equal(f.appels.length, 6);

    // Panne : pas d'erreur HTTP, l'ancien relevé (moins de 3 h) reste affiché ; au-delà, plus rien.
    f.meteo.panne = true;
    r = await t.get(`/api/meteo?maintenant=${enMinutes(60)}`);
    assert.equal(r.statut, 200);
    assert.equal(r.corps.meteo.temp_c, 3);
    assert.ok(!r.texte.includes(CLE));
    r = await t.get(`/api/meteo?maintenant=${enMinutes(60 + 200)}`);
    assert.equal(r.corps.meteo, null);
  } finally {
    await t.fermer();
  }
});

test('météo accueil : ville du bilan (coordonnées connues) sans géocodage ; rien sans clé ni lieu', async () => {
  const { t, f } = await preparer([racine, bilans], {}, { reglage: { ville: null, pays: null } });
  try {
    assert.equal((await t.get('/api/meteo')).corps.meteo, null, 'aucun lieu');
    t.app.reglages.ecrireMeteo({ ville: 'Lille', lat: 50.63, lon: 3.06 });
    const r = await t.get(`/api/meteo?maintenant=${enMinutes(0)}`);
    assert.equal(r.corps.meteo.ville, 'Lille');
    assert.deepEqual(f.appels.map((u) => u.pathname), ['/data/2.5/forecast', '/data/2.5/weather']);
    assert.equal(f.appels[0].searchParams.get('lat'), '50.63');
  } finally {
    await t.fermer();
  }
  const sansCle = await preparer([racine, bilans], {}, { cle: null });
  try {
    assert.equal((await sansCle.t.get('/api/meteo')).corps.meteo, null);
    assert.equal(sansCle.f.appels.length, 0);
  } finally {
    await sansCle.t.fermer();
  }
});
