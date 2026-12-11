import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decouper, echelle, secondesVersPosition, positionVersSecondes, replierDebutMot, calibrer,
  normaliserVitesse, formaterTemps, dureeParlee, CPS_BASE,
} from '../../web/js/lecture.js';

const TEXTE = `Bonjour, ceci est le podcast. Il fait 3.5 degrés ce matin ! M. Dupont arrive à 8 h. Dr. Martin aussi, etc. et d'autres.

Deuxième paragraphe : une phrase simple. Et une autre ? Oui… vraiment.
J. Dupont a dit non.

1. Premier point.`;

test('découpage : aucune perte de texte', () => {
  assert.deepEqual(decouper(' \n '), []); // rien à lire
  for (const t of ['a', TEXTE, '\n\n  Début.\n\nFin.\n\n', 'Sans point final', 'x'.repeat(900), 'mot '.repeat(300)]) {
    const m = decouper(t);
    assert.equal(m.map((x) => x.texte).join(''), t);
    let fin = 0;
    for (const x of m) {
      assert.equal(x.debut, fin);
      assert.equal(x.texte, t.slice(x.debut, x.fin));
      fin = x.fin;
    }
    assert.equal(fin, m.length ? t.length : 0);
  }
});

test('découpage : phrases, abréviations, décimaux, paragraphes', () => {
  const m = decouper(TEXTE).map((x) => x.texte.trim());
  assert.ok(m.includes('Bonjour, ceci est le podcast.'));
  assert.ok(m.includes('Il fait 3.5 degrés ce matin !'));
  assert.ok(m.includes('M. Dupont arrive à 8 h.'));
  assert.ok(m.some((x) => x.startsWith('Dr. Martin aussi, etc. et d')));
  assert.ok(m.includes('J. Dupont a dit non.'));
  assert.ok(m.includes('1. Premier point.'));
  const paras = decouper(TEXTE).filter((x) => x.pause);
  assert.equal(paras.length, 3); // trois sauts de ligne, le texte ne finit pas par l'un d'eux
});

test('découpage : phrase trop longue recoupée à une virgule', () => {
  const t = Array.from({ length: 30 }, (_, i) => `élément numéro ${i}`).join(', ') + '.';
  assert.ok(t.length > 400);
  const m = decouper(t);
  assert.ok(m.length >= 2);
  for (const x of m) assert.ok(x.texte.trimEnd().length <= 250, `${x.texte.length}`);
  for (const x of m.slice(0, -1)) assert.match(x.texte.trimEnd(), /,$/);
  assert.equal(m.map((x) => x.texte).join(''), t);
  // pas de virgule ni d'espace : coupe dure, sans boucle infinie
  assert.ok(decouper('x'.repeat(1000)).length >= 4);
});

test('échelle, conversions aller-retour et bornes', () => {
  const m = decouper(TEXTE);
  const e = echelle(m, { cps: CPS_BASE, pause: 0.5 });
  assert.ok(e.total > 0);
  assert.equal(e.debuts[0], 0);
  for (let k = 1; k < m.length; k++) assert.ok(Math.abs(e.debuts[k] - (e.debuts[k - 1] + e.durees[k - 1])) < 1e-9);
  for (let s = 0; s <= e.total; s += e.total / 37) {
    const p = secondesVersPosition(e, m, s);
    const s2 = positionVersSecondes(e, m, p.i, p.offset);
    assert.ok(s2 <= s + 0.5 + 1e-9, `retour avant ${s} → ${s2}`); // dans une pause, on passe au morceau suivant
    assert.ok(s - s2 < 2, `écart trop grand ${s} → ${s2}`); // moins d'un mot + une pause
    const t = m[p.i].texte;
    assert.ok(p.offset === 0 || /\s/.test(t[p.offset - 1]) || p.offset === m[p.i].longueur, 'début de mot');
  }
  assert.deepEqual(secondesVersPosition(e, m, -5), { i: 0, offset: 0 });
  const fin = secondesVersPosition(e, m, e.total + 100);
  assert.equal(fin.i, m.length - 1);
  assert.equal(fin.offset, m[m.length - 1].longueur);
  assert.equal(positionVersSecondes(e, m, m.length, 0), e.total);
  assert.deepEqual(secondesVersPosition(echelle([], {}), [], 3), { i: 0, offset: 0 });
});

test('repli au début du mot', () => {
  assert.equal(replierDebutMot('bonjour le monde', 0), 0);
  assert.equal(replierDebutMot('bonjour le monde', 3), 0);
  assert.equal(replierDebutMot('bonjour le monde', 8), 8);
  assert.equal(replierDebutMot('bonjour le monde', 10), 8);
  assert.equal(replierDebutMot('bonjour le monde', 99), 11);
});

test('vitesse : durée proportionnelle et normalisation', () => {
  const m = decouper(TEXTE);
  const d1 = echelle(m, { cps: CPS_BASE, pause: 0.5 }).total;
  const d2 = echelle(m, { cps: CPS_BASE * 2, pause: 0.25 }).total;
  assert.ok(Math.abs(d1 / 2 - d2) < 1e-9);
  assert.equal(normaliserVitesse('1,5'), 1.5);
  assert.equal(normaliserVitesse(2), 2);
  assert.equal(normaliserVitesse('3'), 1);
  assert.equal(normaliserVitesse(null), 1);
});

test('calibrage doux et borné', () => {
  assert.equal(calibrer(15, 10, 0.2), 15); // mesure inutilisable
  assert.equal(calibrer(15, 100, 0), 15);
  const n = calibrer(15, 300, 10); // mesure : 30 c/s
  assert.ok(n > 15 && n < 30);
  assert.ok(Math.abs(n - (15 + 15 * 0.35)) < 1e-9);
  assert.ok(calibrer(15, 5000, 1.5) <= 90);
  assert.ok(calibrer(15, 30, 100) >= 4);
  let c = 15;
  for (let k = 0; k < 40; k++) c = calibrer(c, 200, 10);
  assert.ok(Math.abs(c - 20) < 0.01);
});

test('formats de durée', () => {
  assert.equal(formaterTemps(0), '0:00');
  assert.equal(formaterTemps(65.9), '1:05');
  assert.equal(formaterTemps(-3), '0:00');
  assert.equal(formaterTemps(NaN), '0:00');
  assert.equal(dureeParlee(65), '1 minute 5 secondes');
  assert.equal(dureeParlee(120), '2 minutes');
  assert.equal(dureeParlee(0), '0 seconde');
});
