// Bilan lancé par l'appli : planificateur (heure, rattrapage, pas de double lancement), suivi, environnement
// du processus enfant, et matin/lancer.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { demarrerApp } from './aide.js';
import { deduireEtape, instantParis, partiesParis } from '../src/bilan-quotidien.js';

const a = (s) => new Date(`2026-12-04T${s}:00+01:00`); // vendredi 4 décembre 2026, heure de Paris (hiver)
const lendemain = (s) => new Date(`2026-12-05T${s}:00+01:00`);

async function attendreFin(t) {
  for (let i = 0; i < 100 && t.app.bilan.etat.enCours; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(t.app.bilan.etat.enCours, false, 'le bilan devrait être terminé');
}
const lireFaux = (t) => JSON.parse(fs.readFileSync(path.join(t.dossier, 'faux-lanceur.json'), 'utf8'));

test('heure de Paris : conversion dans les deux sens, hiver et été', () => {
  assert.deepEqual(partiesParis(new Date('2026-12-04T03:59:00Z')), { date: '2026-12-04', heure: '04:59' });
  assert.deepEqual(partiesParis(new Date('2026-07-01T22:30:00Z')), { date: '2026-07-02', heure: '00:30' });
  assert.equal(instantParis('2026-12-04', '05:00').toISOString(), '2026-12-04T04:00:00.000Z');
  assert.equal(instantParis('2026-07-01', '05:00').toISOString(), '2026-07-01T03:00:00.000Z');
});

test('étape déduite des lignes du journal', () => {
  assert.equal(deduireEtape([]), null);
  assert.equal(deduireEtape(['=== début ===', '[étape] preparation', 'bla']), 'preparation');
  assert.equal(deduireEtape(['[étape] preparation', '[étape] agents', 'sortie']), 'agents');
  assert.equal(deduireEtape(['[étape] voix']), 'voix');
});

test('planificateur : lancé à l\'heure réglée, une seule fois par jour', async () => {
  const t = await demarrerApp();
  try {
    assert.equal(t.app.bilan.verifier(a('04:58')), false);
    assert.equal(t.app.bilan.verifier(a('04:59')), false);
    assert.equal(t.app.bilan.verifier(a('05:00')), true);
    assert.equal(t.app.bilan.etat.enCours, true);
    assert.equal(t.app.bilan.verifier(a('05:00')), false, 'déjà en cours');
    await attendreFin(t);
    assert.equal(t.app.bilan.verifier(a('05:01')), false, 'déjà essayé aujourd\'hui');
    assert.equal(t.app.bilan.verifier(a('12:00')), false);
    // Le lendemain : nouveau lancement.
    assert.equal(t.app.bilan.verifier(lendemain('04:59')), false);
    assert.equal(t.app.bilan.verifier(lendemain('05:00')), true);
    await attendreFin(t);
  } finally {
    await t.fermer();
  }
});

test('planificateur : rattrapage au démarrage, sauf bilan déjà présent ou essai déjà fait', async () => {
  // Heure passée, rien de fait : on rattrape au premier passage.
  let t = await demarrerApp();
  try {
    assert.equal(t.app.bilan.verifier(a('08:00')), true);
    await attendreFin(t);
  } finally {
    await t.fermer();
  }
  // Heure pas encore venue : rien au démarrage.
  t = await demarrerApp();
  try {
    assert.equal(t.app.bilan.verifier(a('03:00')), false);
  } finally {
    await t.fermer();
  }
  // Un bilan existe déjà pour aujourd'hui.
  t = await demarrerApp();
  try {
    t.db.prepare('INSERT INTO bilans (date, contenu, recu_le) VALUES (?, ?, ?)').run('2026-12-04', '{}', '2026-12-04T04:30:00+01:00');
    assert.equal(t.app.bilan.verifier(a('08:00')), false);
  } finally {
    await t.fermer();
  }
  // Un essai a déjà eu lieu aujourd'hui (même échoué) : pas de nouvel essai.
  t = await demarrerApp();
  try {
    t.db.prepare("INSERT INTO parametres (cle, valeur) VALUES ('bilan_execution', ?)")
      .run(JSON.stringify({ date: '2026-12-04', debut: '2026-12-04T05:00:00+01:00', fin: '2026-12-04T05:01:00+01:00', code: 1 }));
    assert.equal(t.app.bilan.verifier(a('08:00')), false);
    assert.equal(t.app.bilan.verifier(lendemain('08:00')), true, 'mais le lendemain, oui');
    await attendreFin(t);
  } finally {
    await t.fermer();
  }
});

test('planificateur : désactivé, ou heure changée après coup', async () => {
  const t = await demarrerApp();
  try {
    await t.put('/api/reglages/bilan', { actif: false });
    assert.equal(t.app.bilan.verifier(a('04:59')), false);
    assert.equal(t.app.bilan.verifier(a('05:30')), false);
    assert.equal((await t.get('/api/bilan/execution')).corps.prochain, null);

    // Réactivé et heure ramenée avant l'heure courante : pas de lancement surprise.
    await t.put('/api/reglages/bilan', { actif: true, heure: '04:30' });
    assert.equal(t.app.bilan.verifier(a('07:00')), false);
    // Heure repoussée dans le futur : lancé quand elle est franchie.
    await t.put('/api/reglages/bilan', { heure: '09:00' });
    assert.equal(t.app.bilan.verifier(a('08:59')), false);
    assert.equal(t.app.bilan.verifier(a('09:00')), true);
    await attendreFin(t);
  } finally {
    await t.fermer();
  }
});

test('prochain lancement prévu', async () => {
  const t = await demarrerApp();
  try {
    assert.equal(t.app.bilan.prochain(a('03:00')), '2026-12-04T05:00:00+01:00');
    assert.equal(t.app.bilan.prochain(a('06:00')), '2026-12-05T05:00:00+01:00');
  } finally {
    await t.fermer();
  }
});

test('lancement manuel : un seul à la fois, suivi, environnement de l\'enfant, pas de secret dans le journal', async () => {
  process.env.FAUX_LANCEUR_MS = '600';
  const t = await demarrerApp({ jetonAgents: '' }, { MONMATIN_CLAUDE_MODELE: 'opus' });
  try {
    t.app.reglages.ecrireClaude({ methode: 'jeton', jeton: 'sk-ant-oat01-jeton-de-test-0123456789' });
    let r = await t.get('/api/bilan/execution');
    assert.deepEqual([r.corps.en_cours, r.corps.debut, r.corps.etape, r.corps.code], [false, null, null, null]);

    r = await t.post('/api/bilan/lancer', {});
    assert.equal(r.statut, 200);
    assert.equal(r.corps.en_cours, true);
    assert.match(r.corps.debut, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal((await t.post('/api/bilan/lancer', {})).statut, 409);

    // Étape lue dans le journal.
    let suivi;
    for (let i = 0; i < 40; i++) {
      suivi = (await t.get('/api/bilan/execution')).corps;
      if (suivi.etape === 'agents') break;
      await new Promise((x) => setTimeout(x, 50));
    }
    assert.equal(suivi.en_cours, true);
    assert.equal(suivi.etape, 'agents');
    assert.equal(suivi.fin, null);

    await attendreFin(t);
    suivi = await t.get('/api/bilan/execution');
    assert.deepEqual([suivi.corps.en_cours, suivi.corps.code, suivi.corps.etape], [false, 0, null]);
    assert.ok(suivi.corps.fin);
    assert.match(suivi.corps.journal, /=== fin ===/);
    const genere = t.app.reglages.jetonAgents();
    assert.ok(!suivi.texte.includes(genere), 'le jeton agents est masqué');
    assert.ok(suivi.corps.journal.includes('jeton agents : ***'));

    const faux = lireFaux(t);
    assert.equal(faux.env.MONMATIN_DATA, t.dossier);
    assert.equal(faux.env.MONMATIN_PORT, String(new URL(t.base).port));
    assert.equal(faux.env.MONMATIN_JETON_AGENTS, genere);
    assert.equal(faux.env.MONMATIN_CLAUDE_MODELE, 'opus');
    assert.equal(faux.env.CLAUDE_CODE_OAUTH_TOKEN, 'sk-ant-oat01-jeton-de-test-0123456789');
    assert.equal(faux.env.ANTHROPIC_API_KEY, null);
    assert.equal(faux.env.TZ, 'Europe/Paris');
    assert.ok(Array.isArray(JSON.parse(faux.env.MONMATIN_CLAUDE_BIN)));
  } finally {
    delete process.env.FAUX_LANCEUR_MS;
    await t.fermer();
  }
});

test('lancement : code de sortie en erreur conservé, essai mémorisé', async () => {
  process.env.FAUX_LANCEUR_CODE = '3';
  process.env.FAUX_LANCEUR_MS = '10';
  const t = await demarrerApp();
  try {
    await t.post('/api/bilan/lancer', {});
    await attendreFin(t);
    const r = (await t.get('/api/bilan/execution')).corps;
    assert.deepEqual([r.en_cours, r.code], [false, 3]);
    const essai = JSON.parse(t.db.prepare("SELECT valeur FROM parametres WHERE cle = 'bilan_execution'").get().valeur);
    assert.equal(essai.code, 3);
  } finally {
    delete process.env.FAUX_LANCEUR_CODE;
    delete process.env.FAUX_LANCEUR_MS;
    await t.fermer();
  }
});

test('matin/lancer.mjs : journal et étapes (--voix-seule), argument inconnu refusé', { skip: fs.existsSync(path.join(fileURLToPath(new URL('../..', import.meta.url)), 'voix', 'preset.json')) }, async () => {
  const racine = fileURLToPath(new URL('../..', import.meta.url));
  const t = await demarrerApp();
  try {
    const lancer = (...args) => spawnSync(process.execPath, [path.join(racine, 'matin', 'lancer.mjs'), ...args],
      { env: { ...process.env, MONMATIN_DATA: t.dossier }, encoding: 'utf8' });
    const r = lancer('2026-12-04', '--voix-seule');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /=== bilan du 2026-12-04/);
    assert.match(r.stdout, /\[étape\] voix/);
    const journal = fs.readFileSync(path.join(t.dossier, 'matin', '2026-12-04', 'journal.txt'), 'utf8');
    assert.match(journal, /\[étape\] voix/);
    assert.match(journal, /=== fin /);
    assert.equal(lancer('--bizarre').status, 2);
  } finally {
    await t.fermer();
  }
});
