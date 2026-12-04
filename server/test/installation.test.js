// Écran d'installation : Notion (faux fetch), Claude (faux exécutable), aucun secret dans les réponses.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { demarrerApp } from './aide.js';
import { PARENT, fauxNotion } from './faux-notion.js';

const JETON_NOTION = 'secret_notion_de_test_0123456789';
const JETON_OAT = 'sk-ant-oat01-jeton-de-test-0123456789';
const CLE_API = 'sk-ant-api03-cle-de-test-0123456789';
const EMAIL = 'faux@example.org';
const SECRETS = [JETON_NOTION, JETON_OAT, CLE_API];

let dossierClaude;
before(() => {
  dossierClaude = fs.mkdtempSync(path.join(os.tmpdir(), 'faux-claude-'));
  process.env.FAUX_CLAUDE_DIR = dossierClaude;
});
after(() => {
  delete process.env.FAUX_CLAUDE_DIR;
  fs.rmSync(dossierClaude, { recursive: true, force: true });
});
const deconnecter = () => fs.rmSync(path.join(dossierClaude, 'connecte'), { force: true });

/** Vérifie qu'aucun secret ni e-mail n'apparaît dans une réponse. */
function sansSecret(rep) {
  for (const s of [...SECRETS, EMAIL]) assert.ok(!rep.texte.includes(s), `la réponse contient « ${s} »`);
}

test('installation : état initial', async () => {
  deconnecter();
  const t = await demarrerApp();
  try {
    const r = await t.get('/api/installation');
    assert.equal(r.statut, 200);
    assert.deepEqual(r.corps, {
      terminee: false,
      notion: { configure: false, source: null, fin_jeton: null, pages: { objectifs: null, emploi_du_temps: null, memoire: null } },
      claude: { installe: true, version: '9.9.9', connecte: false, methode: null, abonnement: null, connexion_en_cours: false },
      a_propos: { rempli: false },
    });
    await t.put('/api/reglages/a-propos', { texte: 'Quelques mots.' });
    assert.equal((await t.get('/api/installation')).corps.a_propos.rempli, true);
  } finally {
    await t.fermer();
  }
});

test('Notion : jeton refusé, page parente à choisir, création, relecture, oubli', async () => {
  const faux = fauxNotion([{ id: PARENT, titre: 'Mon matin' }], { jetonValide: JETON_NOTION });
  const t = await demarrerApp({ fetch: faux.fetch, synchroNotion: true });
  try {
    // Jeton refusé.
    let r = await t.post('/api/installation/notion', { jeton: 'secret_mauvais' });
    assert.equal(r.statut, 400);
    assert.match(r.corps.erreur, /^Jeton Notion refusé : /);
    assert.equal((await t.post('/api/installation/notion', {})).statut, 400, 'aucun jeton');
    assert.equal(t.app.etat.minuterieNotion, null);

    // Jeton valide mais aucune page connue : il faut choisir la page parente.
    r = await t.post('/api/installation/notion', { jeton: JETON_NOTION });
    assert.equal(r.statut, 200);
    assert.equal(r.corps.ok, false);
    assert.equal(r.corps.besoin_parent, true);
    assert.deepEqual(r.corps.pages_accessibles, [{ id: PARENT, titre: 'Mon matin' }]);
    assert.ok(r.corps.erreurs.length > 0);
    sansSecret(r);
    // Le jeton est gardé : la suite se passe sans le renvoyer.
    assert.equal((await t.get('/api/installation')).corps.notion.fin_jeton, '6789');

    // Avec la page parente : les trois pages sont créées, la synchro démarre sans redémarrage.
    r = await t.post('/api/installation/notion', { parent: PARENT });
    assert.equal(r.statut, 200);
    assert.deepEqual(r.corps.erreurs, []);
    assert.equal(r.corps.ok, true);
    assert.deepEqual(Object.keys(r.corps.pages), ['objectifs', 'emploi_du_temps', 'memoire']);
    assert.deepEqual(Object.values(r.corps.pages).map((p) => p.titre), ['Objectifs', 'Emploi du temps', 'Mémoire']);
    for (const p of Object.values(r.corps.pages)) assert.match(p.url, /^https:\/\/www\.notion\.so\/[0-9a-f]{32}$/);
    sansSecret(r);
    assert.equal(faux.appels.filter((a) => a === 'POST /pages').length, 3);
    assert.ok(t.app.etat.minuterieNotion, 'la minuterie de synchro est lancée');
    await t.app.synchroniserNotion();
    assert.equal(t.app.etat.notion.ok, true);
    assert.ok(faux.appels.some((a) => a.startsWith('GET /blocks/')), 'les pages sont relues');

    // Relance : rien n'est recréé.
    r = await t.post('/api/installation/notion', {});
    assert.equal(r.corps.ok, true);
    assert.equal(faux.appels.filter((a) => a === 'POST /pages').length, 3);

    const etat = await t.get('/api/installation');
    assert.deepEqual([etat.corps.notion.configure, etat.corps.notion.source, etat.corps.notion.fin_jeton], [true, 'appli', '6789']);
    assert.ok(etat.corps.notion.pages.memoire);
    sansSecret(etat);
    sansSecret(await t.get('/api/notion'));
    sansSecret(await t.get('/api/reglages'));

    // Oubli : plus de jeton, plus de pages, plus de synchro.
    r = await t.del('/api/installation/notion');
    assert.equal(r.statut, 200);
    assert.equal(t.app.etat.minuterieNotion, null);
    const apres = (await t.get('/api/installation')).corps.notion;
    assert.deepEqual([apres.configure, apres.source, apres.pages.objectifs], [false, null, null]);
  } finally {
    await t.fermer();
  }
});

test('Notion : pages du même nom reprises ; adresse de parent invalide', async () => {
  const faux = fauxNotion([{ id: PARENT, titre: 'Mon matin' }, { id: '00000000-0000-0000-0000-000000000009', titre: 'Mémoire de Kron', parent: PARENT }], { jetonValide: JETON_NOTION });
  const t = await demarrerApp({ fetch: faux.fetch });
  try {
    assert.equal((await t.post('/api/installation/notion', { jeton: JETON_NOTION, parent: 'pas une page' })).statut, 400);
    const r = await t.post('/api/installation/notion', { jeton: JETON_NOTION, parent: `https://www.notion.so/Mon-matin-${PARENT.replace(/-/g, '')}` });
    assert.equal(r.corps.ok, true);
    assert.equal(faux.appels.filter((a) => a === 'POST /pages').length, 2, 'la page « Mémoire de Kron » existante est reprise');
    assert.match(r.corps.pages.memoire.url, /0{23}9$/);
  } finally {
    await t.fermer();
  }
});

test('Claude : connexion à l\'abonnement sans terminal (URL, code refusé puis accepté)', async () => {
  deconnecter();
  const t = await demarrerApp();
  try {
    // Pas de connexion en cours : le code est refusé.
    assert.equal((await t.post('/api/installation/claude/code', { code: 'bon-code' })).statut, 409);

    let r = await t.post('/api/installation/claude/connexion', {});
    assert.equal(r.statut, 200);
    assert.match(r.corps.url, /^https:\/\/claude\.com\/cai\/oauth\/authorize\?/);
    assert.equal((await t.get('/api/installation/claude')).corps.connexion_en_cours, true);

    assert.equal((await t.post('/api/installation/claude/code', {})).statut, 400);
    r = await t.post('/api/installation/claude/code', { code: 'mauvais-code' });
    assert.equal(r.statut, 400);
    assert.match(r.corps.erreur, /^Code refusé/);
    assert.ok(!r.texte.includes('mauvais-code'), 'le code collé n\'est jamais renvoyé');

    // Le processus s'est arrêté : on relance, puis le bon code connecte.
    await t.post('/api/installation/claude/connexion', {});
    r = await t.post('/api/installation/claude/code', { code: 'bon-code' });
    assert.equal(r.statut, 200);
    assert.deepEqual(r.corps, { installe: true, version: '9.9.9', connecte: true, methode: 'compte', abonnement: 'pro', connexion_en_cours: false });
    sansSecret(r);
    const etat = await t.get('/api/installation');
    assert.equal(etat.corps.claude.connecte, true);
    sansSecret(etat);
  } finally {
    deconnecter();
    await t.fermer();
  }
});

test('Claude : jeton d\'abonnement ou clé d\'API, oubli, jeton invalide', async () => {
  deconnecter();
  const t = await demarrerApp();
  try {
    assert.equal((await t.post('/api/installation/claude/jeton', { jeton: 'azerty' })).statut, 400);
    assert.equal((await t.post('/api/installation/claude/jeton', { jeton: 'pas-un-jeton-claude-du-tout-0123' })).statut, 400);
    assert.equal((await t.post('/api/installation/claude/jeton', {})).statut, 400);

    let r = await t.post('/api/installation/claude/jeton', { jeton: JETON_OAT });
    assert.equal(r.statut, 200);
    assert.deepEqual([r.corps.methode, r.corps.connecte], ['jeton', true]);
    sansSecret(r);
    assert.equal(t.app.reglages.claude().jeton, JETON_OAT);

    r = await t.post('/api/installation/claude/jeton', { jeton: CLE_API });
    assert.deepEqual([r.corps.methode, r.corps.connecte], ['cle', true]);
    sansSecret(r);
    assert.equal(t.app.reglages.claude().cle, CLE_API);
    sansSecret(await t.get('/api/installation'));
    sansSecret(await t.get('/api/installation/claude'));

    r = await t.del('/api/installation/claude');
    assert.equal(r.statut, 200);
    assert.deepEqual([r.corps.methode, r.corps.connecte], [null, false]);
    assert.equal(t.app.reglages.claude().methode, null);
  } finally {
    await t.fermer();
  }
});

test('Claude : exécutable absent', async () => {
  const t = await demarrerApp({ claudeBin: ['claude-qui-n-existe-pas-0123'] });
  try {
    const r = await t.get('/api/installation/claude');
    assert.equal(r.statut, 200);
    assert.deepEqual([r.corps.installe, r.corps.connecte, r.corps.version], [false, false, null]);
    const c = await t.post('/api/installation/claude/connexion', {});
    assert.equal(c.statut, 409);
    assert.equal(c.corps.erreur, "Claude Code n'est pas installé : npm install -g @anthropic-ai/claude-code");
  } finally {
    await t.fermer();
  }
});
