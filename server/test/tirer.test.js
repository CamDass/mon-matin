import { test } from 'node:test';
import assert from 'node:assert/strict';
import { creerTirage, juger, REGLAGES } from '../../web/js/tirer.js';

// Un doigt et une horloge factices autour de la logique du geste (aucun DOM).
function monter(options = {}) {
  let tacs = 0;
  const t = creerTirage({ tac: () => tacs++, ...options });
  const avancer = (ms) => {
    for (let reste = ms; reste > 0; reste -= 16) t.avancer(Math.min(16, reste));
  };
  const tirer = (course) => {
    t.engager(0);
    t.deplacer(course);
    avancer(32);
  };
  return { t, avancer, tirer, vue: () => t.vue(), tacs: () => tacs };
}
const FRANC = 150; // course du doigt au-delà du seuil (le contenu résiste : environ 109 px)

test('direction : attendre dans le jeu, tirer vers le bas, laisser le reste au navigateur', () => {
  assert.equal(juger(3, 4), 'attendre');
  assert.equal(juger(4, 40), 'tirer');
  assert.equal(juger(40, 12), 'laisser');
  assert.equal(juger(0, -30), 'laisser');
});

test('sous le seuil : résistance, aucun rayon, retour sans actualiser', () => {
  const { t, avancer, tirer, vue, tacs } = monter();
  tirer(60);
  assert.equal(t.etat, 'tirage');
  assert.ok(vue().y > 40 && vue().y < 60);
  avancer(1000);
  assert.equal(vue().charge, 0);
  assert.equal(t.lacher(), false);
  assert.equal(t.etat, 'retour');
  avancer(300);
  assert.equal(t.etat, 'repos');
  assert.equal(vue().y, 0);
  assert.equal(tacs(), 0);
});

test('maintien : relâcher avant le cinquième rayon ne valide rien ; repasser sous le seuil rétracte', () => {
  const { t, avancer, tirer, vue, tacs } = monter();
  tirer(FRANC);
  avancer(Math.round(REGLAGES.CHARGE / 2));
  assert.equal(t.etat, 'maintien');
  assert.ok(vue().charge > 0.3 && vue().charge < 0.7);
  t.deplacer(60);
  avancer(REGLAGES.RETRAIT + 32);
  assert.equal(t.etat, 'tirage');
  assert.equal(vue().charge, 0);
  t.deplacer(FRANC);
  avancer(Math.round(REGLAGES.CHARGE / 2));
  assert.equal(t.lacher(), false);
  avancer(400);
  assert.equal(t.etat, 'repos');
  assert.equal(tacs(), 0);
});

test('validation : un tac, le contenu se bloque même si le doigt descend encore', () => {
  const { t, avancer, tirer, vue, tacs } = monter();
  tirer(FRANC);
  avancer(REGLAGES.CHARGE);
  assert.equal(t.etat, 'arme');
  assert.equal(tacs(), 1);
  const bloque = vue().y;
  t.deplacer(FRANC + 200);
  avancer(200);
  assert.equal(vue().y, bloque);
  assert.equal(tacs(), 1);
});

test('annulation : remonter un peu ne change rien, remonter nettement désarme sans saut', () => {
  const { t, avancer, tirer, vue } = monter();
  tirer(FRANC);
  avancer(700);
  const bloque = vue().y;
  t.deplacer(FRANC - 30);
  avancer(32);
  assert.equal(t.etat, 'arme');
  t.deplacer(FRANC - 50);
  t.avancer(16);
  assert.equal(t.etat, 'tirage');
  assert.ok(bloque - vue().y < 15, 'pas de saut à la première image');
  avancer(600);
  assert.ok(vue().y < REGLAGES.SEUIL);
  assert.equal(vue().charge, 0);
  assert.equal(t.lacher(), false);

  // On peut aussi annuler juste avant de lâcher, puis recommencer jusqu'à la validation.
  avancer(400);
  tirer(FRANC);
  avancer(700);
  t.deplacer(FRANC - 60);
  assert.equal(t.lacher(), false);
});

test('actualisation : au moins 900 ms, un second tac, pas de second déclenchement, puis « à jour » et repos', () => {
  const { t, avancer, tirer, vue, tacs } = monter();
  tirer(FRANC);
  avancer(700);
  assert.equal(t.lacher(), true);
  assert.equal(tacs(), 2);
  assert.equal(t.etat, 'actu');
  assert.equal(t.lacher(), false);
  assert.equal(t.engager(0), false);
  t.terminer(true);
  avancer(REGLAGES.ATTENTE_MIN - 100);
  assert.equal(t.etat, 'actu');
  assert.equal(vue().y, REGLAGES.POSE);
  avancer(150);
  assert.equal(t.etat, 'ajour');
  assert.equal(t.engager(0), false);
  avancer(REGLAGES.A_JOUR + 100);
  assert.equal(t.etat, 'fin');
  avancer(800);
  assert.equal(t.etat, 'repos');
  assert.equal(vue().y, 0);
});

test('actualisation lente : on attend la réponse ; en échec, « hors ligne » et jamais « à jour »', () => {
  const { t, avancer, tirer } = monter();
  tirer(FRANC);
  avancer(700);
  t.lacher();
  avancer(3000);
  assert.equal(t.etat, 'actu');
  t.terminer(false);
  const vus = new Set();
  for (let i = 0; i < 150; i++) {
    t.avancer(16);
    vus.add(t.etat);
  }
  assert.deepEqual([...vus], ['horsligne', 'fin', 'repos']);
});

test('geste interrompu après validation : aucune actualisation', () => {
  const { t, avancer, tirer, tacs } = monter();
  tirer(FRANC);
  avancer(700);
  t.abandonner();
  assert.equal(t.etat, 'retour');
  assert.equal(t.lacher(), false);
  avancer(400);
  assert.equal(t.etat, 'repos');
  assert.equal(tacs(), 1);
});

test('rattrapage : le retour se reprend sans saut, et la remontée après actualisation ne redéclenche pas', () => {
  const { t, avancer, tirer, vue, tacs } = monter();
  tirer(60);
  t.lacher();
  avancer(48);
  const enVol = vue().y;
  assert.equal(t.engager(500), true);
  t.avancer(16);
  assert.ok(Math.abs(vue().y - enVol) < 0.5);
  t.lacher();
  avancer(400);

  tirer(FRANC);
  avancer(700);
  t.lacher();
  t.terminer(true);
  avancer(REGLAGES.ATTENTE_MIN + REGLAGES.A_JOUR + 60);
  assert.equal(t.etat, 'fin');
  assert.equal(t.engager(500), true);
  avancer(1500);
  assert.equal(t.etat, 'tirage');
  assert.equal(tacs(), 2);
});

test('mouvement réduit : ni lumière ni vaguelettes pendant l’attente', () => {
  const { t, avancer, tirer, vue } = monter({ sobre: () => true });
  tirer(FRANC);
  avancer(700);
  t.lacher();
  avancer(500);
  assert.equal(vue().onde, 0);
});
