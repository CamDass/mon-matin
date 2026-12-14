import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { demarrerApp } from './aide.js';

/** Requête brute (le chemin n'est pas normalisé, contrairement à fetch). */
function brute(base, chemin, enTetes = {}) {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname, port, path: chemin, method: 'GET', headers: enTetes }, (res) => {
      let texte = '';
      res.on('data', (m) => { texte += m; });
      res.on('end', () => resolve({ statut: res.statusCode, texte, enTetes: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

let t;
let web;
before(async () => {
  // Dossier web factice avec un secret « à côté » pour tester la traversée.
  web = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-matin-web-'));
  fs.mkdirSync(path.join(web, 'public'));
  fs.writeFileSync(path.join(web, 'public', 'index.html'), '<!doctype html><title>Mon matin</title>');
  fs.writeFileSync(path.join(web, 'public', 'app.js'), 'console.log(1);');
  fs.writeFileSync(path.join(web, 'public', 'sw.js'), 'self.addEventListener("fetch", () => {});');
  fs.writeFileSync(path.join(web, 'public', 'manifest.webmanifest'), '{}');
  fs.writeFileSync(path.join(web, 'public', 'icone.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  fs.writeFileSync(path.join(web, 'secret.txt'), 'SECRET');
  t = await demarrerApp({ dossierWeb: path.join(web, 'public') });
});
after(async () => {
  await t.fermer();
  fs.rmSync(web, { recursive: true, force: true });
});

test('en-têtes de sécurité sur toutes les réponses', async () => {
  for (const chemin of ['/api/sante', '/api/inconnue', '/', '/absent.css']) {
    const r = await t.get(chemin, { brut: true });
    assert.equal(r.enTetes.get('x-content-type-options'), 'nosniff', chemin);
    assert.equal(r.enTetes.get('referrer-policy'), 'no-referrer');
    assert.equal(r.enTetes.get('x-frame-options'), 'DENY');
    assert.equal(r.enTetes.get('content-security-policy'),
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; media-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  }
});

test('santé, 404 et corps JSON', async () => {
  const s = await t.get('/api/sante');
  assert.equal(s.statut, 200);
  assert.equal(s.corps.ok, true);
  assert.equal(s.corps.version, '1.0.0');
  assert.match(s.corps.maintenant, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);

  const r = await t.get('/api/inconnue');
  assert.equal(r.statut, 404);
  assert.equal(typeof r.corps.erreur, 'string');
  assert.equal((await t.get('/api/projets/prj_absent')).statut, 404);
  assert.equal((await t.post('/api/projets', '{mauvais')).statut, 400);
  assert.equal((await t.post('/api/projets', '[1,2]')).statut, 400);
  const gros = await t.post('/api/projets', { titre: 'x', description: 'y'.repeat(1024 * 1024 + 10) });
  assert.equal(gros.statut, 413);
});

test('fichiers statiques : index, types MIME, cache', async () => {
  let r = await t.get('/', { brut: true });
  assert.equal(r.statut, 200);
  assert.match(r.enTetes.get('content-type'), /^text\/html/);
  assert.equal(r.enTetes.get('cache-control'), 'no-cache');
  r = await t.get('/app.js', { brut: true });
  assert.match(r.enTetes.get('content-type'), /^text\/javascript/);
  assert.equal(r.enTetes.get('cache-control'), 'no-cache');
  r = await t.get('/sw.js', { brut: true });
  assert.equal(r.enTetes.get('cache-control'), 'no-cache');
  r = await t.get('/manifest.webmanifest', { brut: true });
  assert.match(r.enTetes.get('content-type'), /^application\/manifest\+json/);
  r = await t.get('/icone.png', { brut: true });
  assert.equal(r.enTetes.get('content-type'), 'image/png');
  assert.notEqual(r.enTetes.get('cache-control'), 'no-cache');
  assert.equal((await t.get('/absent.html')).statut, 404);
  assert.equal((await t.requete('POST', '/index.html')).statut, 404);
});

test('traversée de chemin refusée', async () => {
  for (const chemin of ['/../secret.txt', '/%2e%2e/secret.txt', '/%2e%2e%2fsecret.txt', '/..%2fsecret.txt', '/..%5csecret.txt',
    '/audio/../../secret.txt', '/audio/%2e%2e%2f%2e%2e%2fsecret.txt', '/%00index.html', '/.env']) {
    const r = await brute(t.base, chemin);
    assert.ok([400, 403, 404].includes(r.statut), `${chemin} → ${r.statut}`);
    assert.ok(!r.texte.includes('SECRET'), `${chemin} ne doit pas exposer le fichier`);
  }
});

test('MONMATIN_LOGINS défini : 403 sans en-tête Tailscale-User-Login valide', async () => {
  const p = await demarrerApp({ logins: ['moi@example.org', 'autre@example.org'], jetonAgents: 'jeton-de-test-0123456789' });
  try {
    let r = await p.get('/api/projets');
    assert.equal(r.statut, 403);
    assert.equal(typeof r.corps.erreur, 'string');
    assert.equal((await p.get('/')).statut, 403);
    r = await p.get('/api/projets', { enTetes: { 'Tailscale-User-Login': 'intrus@example.org' } });
    assert.equal(r.statut, 403);
    r = await p.get('/api/projets', { enTetes: { 'Tailscale-User-Login': 'autre@example.org' } });
    assert.equal(r.statut, 200);
    // Exemptions : santé (contrôle local) et jeton des agents valide.
    assert.equal((await p.get('/api/sante')).statut, 200);
    assert.equal((await p.get('/api/agents/etat', { enTetes: { Authorization: 'Bearer jeton-de-test-0123456789' } })).statut, 200);
    assert.equal((await p.get('/api/projets', { enTetes: { Authorization: 'Bearer faux' } })).statut, 403);
  } finally {
    await p.fermer();
  }
});

test('écriture venue de la page d’un autre site : refusée ; appli, agents et scripts : acceptés', async () => {
  const notes = () => t.db.prepare('SELECT COUNT(*) AS n FROM notes').get().n;
  const envoyer = (enTetes, chemin = '/api/notes', methode = 'POST') => fetch(t.base + chemin, {
    method: methode,
    headers: { 'Content-Type': 'text/plain', ...enTetes },
    body: JSON.stringify({ texte: 'note' }),
  });
  const avant = notes();
  for (const enTetes of [
    { 'Sec-Fetch-Site': 'cross-site', Origin: 'https://pirate.example' },
    { 'Sec-Fetch-Site': 'same-site' },
    { Origin: 'https://pirate.example' },
    { Origin: 'null' },
  ]) {
    assert.equal((await envoyer(enTetes)).status, 403, JSON.stringify(enTetes));
  }
  // Sans corps : une page étrangère n'a même pas besoin de pré-requête.
  const sansCorps = await fetch(`${t.base}/api/maj`, { method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(sansCorps.status, 403);
  assert.equal((await envoyer({ 'Sec-Fetch-Site': 'cross-site' }, '/api/notes', 'DELETE')).status, 403);
  assert.equal(notes(), avant, 'rien n’a été écrit');

  for (const enTetes of [
    { 'Sec-Fetch-Site': 'same-origin', Origin: 'https://mon-matin.exemple.ts.net' },
    { Origin: t.base },
    { Origin: 'https://mon-matin.exemple.ts.net', 'X-Forwarded-Host': 'mon-matin.exemple.ts.net' },
    {},
  ]) {
    assert.equal((await envoyer(enTetes)).status, 201, JSON.stringify(enTetes));
  }
  // La lecture reste ouverte : sans en-têtes CORS, l'autre site ne peut pas lire la réponse.
  assert.equal((await fetch(`${t.base}/api/sante`, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 200);
});
