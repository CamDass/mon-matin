// Mise à jour depuis Réglages : mode serveur (fichier de demande), mode local (git pull), indisponible.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { demarrerApp } from './aide.js';

// Faux git : « rev-parse » affiche une version, « pull » se comporte selon FAUX_GIT_MODE.
const FAUX_GIT = `
const [, , cmd] = process.argv;
if (cmd === 'rev-parse') { console.log(process.env.FAUX_GIT_MODE === 'ok' && require('fs').existsSync(process.env.FAUX_GIT_MARQUE) ? 'def5678' : 'abc1234'); process.exit(0); }
if (cmd === 'pull') {
  const m = process.env.FAUX_GIT_MODE;
  if (m === 'deja') { console.log('Already up to date.'); process.exit(0); }
  if (m === 'ok') { require('fs').writeFileSync(process.env.FAUX_GIT_MARQUE, '1'); console.log('Updating abc1234..def5678\\nFast-forward'); process.exit(0); }
  console.error('fatal: Not possible to fast-forward, aborting.'); process.exit(1);
}
process.exit(2);
`;

function dossierTemp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mon-matin-maj-'));
}

async function attendre(fn, delai = 5000) {
  const fin = Date.now() + delai;
  for (;;) {
    const r = await fn();
    if (r) return r;
    if (Date.now() > fin) throw new Error('délai dépassé');
    await new Promise((ok) => setTimeout(ok, 25));
  }
}

test('mise à jour, mode serveur : la demande est écrite, 409 si déjà demandée, GET lit l’état et le journal', async () => {
  const sys = dossierTemp();
  const unite = path.join(sys, 'mon-matin-maj.path');
  fs.writeFileSync(unite, '');
  const t = await demarrerApp({ uniteMaj: unite, dossierApp: sys });
  try {
    let r = (await t.get('/api/maj')).corps;
    assert.equal(r.mode, 'serveur');
    assert.equal(r.etat, 'aucune');
    assert.equal(r.journal, '');

    const p = await t.post('/api/maj', {});
    assert.equal(p.statut, 202);
    assert.equal(p.corps.etat, 'en_cours');
    assert.ok(fs.existsSync(path.join(t.dossier, 'maj.demande')));
    assert.equal((await t.post('/api/maj', {})).statut, 409);
    assert.equal((await t.get('/api/maj')).corps.etat, 'en_cours');

    // Le script root a pris la demande et terminé.
    fs.rmSync(path.join(t.dossier, 'maj.demande'));
    fs.writeFileSync(path.join(t.dossier, 'maj.etat'), JSON.stringify({
      etat: 'ok', debut: '2026-12-09T05:00:00Z', fin: '2026-12-09T05:01:00Z', version_avant: 'abc1234', version_apres: 'def5678',
    }));
    const lignes = Array.from({ length: 40 }, (_, i) => `ligne ${i + 1}`);
    fs.writeFileSync(path.join(t.dossier, 'maj.log'), `${lignes.join('\n')}\n`);
    r = (await t.get('/api/maj')).corps;
    assert.equal(r.etat, 'ok');
    assert.equal(r.version_avant, 'abc1234');
    assert.equal(r.version_apres, 'def5678');
    assert.equal(r.fin, '2026-12-09T05:01:00Z');
    const journal = r.journal.split('\n');
    assert.equal(journal.length, 30);
    assert.equal(journal[0], 'ligne 11');
    assert.equal(journal[29], 'ligne 40');

    // Une mise à jour « en cours » depuis plus de 15 min est considérée comme abandonnée.
    fs.writeFileSync(path.join(t.dossier, 'maj.etat'), JSON.stringify({ etat: 'en_cours', debut: new Date(Date.now() - 20 * 60_000).toISOString() }));
    assert.equal((await t.get('/api/maj')).corps.etat, 'echec');
    assert.equal((await t.post('/api/maj', {})).statut, 202);
  } finally {
    await t.fermer();
    fs.rmSync(sys, { recursive: true, force: true });
  }
});

test('mise à jour, mode serveur : un état « en_cours » récent bloque une nouvelle demande', async () => {
  const sys = dossierTemp();
  const unite = path.join(sys, 'mon-matin-maj.path');
  fs.writeFileSync(unite, '');
  const t = await demarrerApp({ uniteMaj: unite, dossierApp: sys });
  try {
    fs.writeFileSync(path.join(t.dossier, 'maj.etat'), JSON.stringify({ etat: 'en_cours', debut: new Date().toISOString() }));
    assert.equal((await t.post('/api/maj', {})).statut, 409);
    assert.ok(!fs.existsSync(path.join(t.dossier, 'maj.demande')));
  } finally {
    await t.fermer();
    fs.rmSync(sys, { recursive: true, force: true });
  }
});

test('mise à jour, mode local : git pull réussi, déjà à jour, échec', async () => {
  const app = dossierTemp();
  fs.mkdirSync(path.join(app, '.git'));
  const git = path.join(app, 'faux-git.cjs');
  fs.writeFileSync(git, FAUX_GIT);
  process.env.FAUX_GIT_MARQUE = path.join(app, 'marque');
  const t = await demarrerApp({ uniteMaj: path.join(app, 'absente.path'), dossierApp: app, binGit: [process.execPath, git] });
  try {
    assert.equal((await t.get('/api/maj')).corps.mode, 'local');

    for (const [mode, attendu] of [['ok', 'ok'], ['deja', 'deja_a_jour'], ['echec', 'echec']]) {
      process.env.FAUX_GIT_MODE = mode;
      const p = await t.post('/api/maj', {});
      assert.equal(p.statut, 202, mode);
      const r = await attendre(async () => {
        const g = (await t.get('/api/maj')).corps;
        return g.etat !== 'en_cours' ? g : null;
      });
      assert.equal(r.etat, attendu, mode);
      assert.equal(r.version_avant, 'abc1234');
      assert.ok(r.fin);
      if (mode === 'ok') {
        assert.equal(r.version_apres, 'def5678');
        assert.match(r.message, /Redémarre l’appli \(npm start\)/);
        assert.match(r.journal, /Fast-forward/);
      }
      if (mode === 'deja') assert.match(r.journal, /Already up to date/);
      if (mode === 'echec') assert.match(r.journal, /fatal/);
    }
  } finally {
    delete process.env.FAUX_GIT_MODE;
    delete process.env.FAUX_GIT_MARQUE;
    await t.fermer();
    fs.rmSync(app, { recursive: true, force: true });
  }
});

test('mise à jour, mode local : un second lancement pendant l’exécution renvoie 409', async () => {
  const app = dossierTemp();
  fs.mkdirSync(path.join(app, '.git'));
  const lent = path.join(app, 'git-lent.cjs');
  fs.writeFileSync(lent, `
if (process.argv[2] === 'pull') setTimeout(() => { console.log('Already up to date.'); }, 400);
else console.log('abc1234');
`);
  const t = await demarrerApp({ uniteMaj: path.join(app, 'absente.path'), dossierApp: app, binGit: [process.execPath, lent] });
  try {
    assert.equal((await t.post('/api/maj', {})).statut, 202);
    assert.equal((await t.post('/api/maj', {})).statut, 409);
    const r = await attendre(async () => {
      const g = (await t.get('/api/maj')).corps;
      return g.etat !== 'en_cours' ? g : null;
    });
    assert.equal(r.etat, 'deja_a_jour');
  } finally {
    await t.fermer();
    fs.rmSync(app, { recursive: true, force: true });
  }
});

test('mise à jour, indisponible : dossier sans .git', async () => {
  const app = dossierTemp();
  const t = await demarrerApp({ uniteMaj: path.join(app, 'absente.path'), dossierApp: app });
  try {
    const r = (await t.get('/api/maj')).corps;
    assert.equal(r.mode, 'indisponible');
    assert.equal(r.message, 'Ce dossier n’est pas un clone Git : récupère la nouvelle version à la main.');
    const p = await t.post('/api/maj', {});
    assert.equal(p.statut, 400);
    assert.match(p.corps.erreur, /pas un clone Git/);
    assert.ok(!fs.existsSync(path.join(t.dossier, 'maj.demande')));
  } finally {
    await t.fermer();
    fs.rmSync(app, { recursive: true, force: true });
  }
});
