// Réglages en base, priorité des variables d'environnement, jeton agents généré, routes /api/reglages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demarrerApp, JETON } from './aide.js';

const geocodage = (resultats) => async (url) => {
  assert.match(String(url), /^https:\/\/geocoding-api\.open-meteo\.com\/v1\/search\?/);
  return new Response(JSON.stringify(resultats === null ? {} : { results: resultats }), { status: 200 });
};

test('réglages : valeurs par défaut', async () => {
  const t = await demarrerApp();
  try {
    const r = (await t.get('/api/reglages')).corps;
    assert.equal(r.personnalite.nom, 'Assistant');
    assert.equal(r.personnalite.personnalise, false);
    assert.equal(typeof r.personnalite.prompt_defaut, 'string');
    assert.equal(r.personnalite.prompt, r.personnalite.prompt_defaut);
    assert.equal(r.a_propos, '');
    assert.deepEqual(r.bilan, { actif: true, heure: '05:00', modele: 'sonnet' });
    assert.equal(r.meteo, null);
    assert.equal(r.too_good_to_go, null);
  } finally {
    await t.fermer();
  }
});

test('personnalité, à propos, bilan : écriture, validation, retour au défaut, contexte des agents', async () => {
  const t = await demarrerApp();
  try {
    let r = await t.put('/api/reglages/personnalite', { nom: 'Rose', prompt: 'Tu es pince-sans-rire.' });
    assert.equal(r.statut, 200);
    assert.deepEqual([r.corps.personnalite.nom, r.corps.personnalite.prompt, r.corps.personnalite.personnalise], ['Rose', 'Tu es pince-sans-rire.', true]);
    assert.equal((await t.put('/api/reglages/personnalite', { nom: '  ' })).statut, 400);
    assert.equal((await t.put('/api/reglages/personnalite', { nom: 3 })).statut, 400);
    // Le nom seul ne touche pas au prompt.
    r = await t.put('/api/reglages/personnalite', { nom: 'Violette' });
    assert.equal(r.corps.personnalite.prompt, 'Tu es pince-sans-rire.');

    r = await t.put('/api/reglages/a-propos', { texte: '  Étudiante en histoire, ton direct.  ' });
    assert.equal(r.corps.a_propos, 'Étudiante en histoire, ton direct.');
    assert.equal((await t.put('/api/reglages/a-propos', { texte: 'x'.repeat(10_001) })).statut, 400);

    r = await t.put('/api/reglages/bilan', { actif: false, heure: '06:30', modele: 'opus' });
    assert.deepEqual(r.corps.bilan, { actif: false, heure: '06:30', modele: 'opus' });
    assert.equal((await t.put('/api/reglages/bilan', { heure: '6h30' })).statut, 400);
    assert.equal((await t.put('/api/reglages/bilan', { actif: 'oui' })).statut, 400);
    assert.equal((await t.put('/api/reglages/bilan', { modele: 'un modèle; rm' })).statut, 400);
    assert.equal((await t.get('/api/reglages')).corps.bilan.heure, '06:30');

    const ctx = (await t.get('/api/agents/contexte', { enTetes: t.agents })).corps;
    assert.deepEqual(ctx.personnalite, { nom: 'Violette', prompt: 'Tu es pince-sans-rire.' });
    assert.equal(ctx.a_propos, 'Étudiante en histoire, ton direct.');
    assert.deepEqual(ctx.bilan, { modele: 'opus' });
    assert.equal(ctx.meteo, null);
    assert.equal(ctx.too_good_to_go, null);

    // Prompt vide ou null : retour au défaut du fichier.
    r = await t.put('/api/reglages/personnalite', { prompt: '' });
    assert.equal(r.corps.personnalite.personnalise, false);
    assert.equal(r.corps.personnalite.prompt, r.corps.personnalite.prompt_defaut);
    assert.equal(r.corps.personnalite.nom, 'Violette');
  } finally {
    await t.fermer();
  }
});

test('météo : géocodage Open-Meteo, ville introuvable, effacement', async () => {
  const t = await demarrerApp({ fetch: geocodage([{ name: 'Exempleville', latitude: 48.5, longitude: 2.25 }]) });
  try {
    let r = await t.put('/api/reglages/meteo', { ville: 'Exempleville' });
    assert.equal(r.statut, 200);
    assert.deepEqual(r.corps.meteo, { ville: 'Exempleville', lat: 48.5, lon: 2.25 });
    assert.deepEqual((await t.get('/api/agents/contexte', { enTetes: t.agents })).corps.meteo, { ville: 'Exempleville', lat: 48.5, lon: 2.25 });
    assert.equal((await t.put('/api/reglages/meteo', {})).statut, 400);
    r = await t.put('/api/reglages/meteo', { ville: null });
    assert.equal(r.corps.meteo, null);
  } finally {
    await t.fermer();
  }
  const sans = await demarrerApp({ fetch: geocodage(null) });
  try {
    const r = await sans.put('/api/reglages/meteo', { ville: 'Nullepart' });
    assert.equal(r.statut, 404);
  } finally {
    await sans.fermer();
  }
});

test('Too Good To Go : lien http(s), libellé, effacement', async () => {
  const t = await demarrerApp();
  try {
    let r = await t.put('/api/reglages/too-good-to-go', { lien: 'https://example.org/panier', libelle: 'Boulangerie' });
    assert.deepEqual(r.corps.too_good_to_go, { lien: 'https://example.org/panier', libelle: 'Boulangerie' });
    assert.equal((await t.put('/api/reglages/too-good-to-go', { lien: 'javascript:alert(1)' })).statut, 400);
    assert.equal((await t.put('/api/reglages/too-good-to-go', { libelle: 'sans lien' })).statut, 400);
    r = await t.put('/api/reglages/too-good-to-go', null);
    assert.equal(r.statut, 200);
    assert.equal(r.corps.too_good_to_go, null);
  } finally {
    await t.fermer();
  }
});

test('les variables d\'environnement priment sur la base', async () => {
  const t = await demarrerApp({}, {
    MONMATIN_VILLE: 'Ville-test', MONMATIN_METEO_LAT: '48.5', MONMATIN_METEO_LON: '2.5',
    MONMATIN_TGTG_LIEN: 'https://example.org/env', MONMATIN_TGTG_LIBELLE: 'Via env',
    MONMATIN_CLAUDE_MODELE: 'haiku',
  });
  try {
    await t.put('/api/reglages/too-good-to-go', { lien: 'https://example.org/appli' });
    await t.put('/api/reglages/bilan', { modele: 'opus' });
    const r = (await t.get('/api/reglages')).corps;
    assert.deepEqual(r.meteo, { ville: 'Ville-test', lat: 48.5, lon: 2.5 });
    assert.deepEqual(r.too_good_to_go, { lien: 'https://example.org/env', libelle: 'Via env' });
    assert.equal(r.bilan.modele, 'haiku');
  } finally {
    await t.fermer();
  }
});

test('Notion et Claude : l\'environnement prime sur la base', async () => {
  const t = await demarrerApp(
    { notion: { jeton: 'secret_env_0123456789', objectifs: null, emploiDuTemps: null, memoire: null } },
    { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-env-0123456789' },
  );
  try {
    t.app.reglages.ecrireNotion({ jeton: 'secret_base_0123456789' });
    t.app.reglages.ecrireClaude({ methode: 'cle', cle: 'sk-ant-api03-base-0123456789' });
    assert.deepEqual([t.app.reglages.notion().jeton, t.app.reglages.notion().source], ['secret_env_0123456789', 'env']);
    assert.deepEqual([t.app.reglages.claude().methode, t.app.reglages.claude().jeton], ['jeton', 'sk-ant-oat01-env-0123456789']);
    const etat = (await t.get('/api/installation')).corps;
    assert.deepEqual([etat.notion.source, etat.notion.fin_jeton, etat.claude.methode], ['env', '6789', 'jeton']);
  } finally {
    await t.fermer();
  }
});

test('jeton des agents : celui de l\'environnement, sinon un jeton généré et gardé', async () => {
  const t = await demarrerApp({ jetonAgents: '' });
  try {
    const genere = t.app.reglages.jetonAgents();
    assert.match(genere, /^[0-9a-f]{64}$/);
    assert.equal(t.app.reglages.jetonAgents(), genere, 'stable');
    const stocke = JSON.parse(t.db.prepare("SELECT valeur FROM parametres WHERE cle = 'jeton_agents'").get().valeur);
    assert.equal(stocke, genere);
    assert.equal((await t.get('/api/agents/contexte', { enTetes: { Authorization: `Bearer ${genere}` } })).statut, 200);
    assert.equal((await t.get('/api/agents/contexte', { enTetes: t.agents })).statut, 401);
  } finally {
    await t.fermer();
  }
  const avec = await demarrerApp();
  try {
    assert.equal(avec.app.reglages.jetonAgents(), JETON);
    assert.equal(avec.db.prepare("SELECT COUNT(*) AS n FROM parametres WHERE cle = 'jeton_agents'").get().n, 0);
  } finally {
    await avec.fermer();
  }
});

test('accueil : installation_terminee', async () => {
  const t = await demarrerApp();
  try {
    assert.equal((await t.get('/api/accueil')).corps.installation_terminee, false);
    assert.deepEqual((await t.post('/api/installation/terminer', {})).corps, { terminee: true });
    assert.equal((await t.get('/api/accueil')).corps.installation_terminee, true);
  } finally {
    await t.fermer();
  }
});
