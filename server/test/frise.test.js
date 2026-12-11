import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculerFrise, calculerPiste } from '../../web/js/frise.js';

const h = (hh, mm = 0) => hh * 60 + mm;
const base = {
  occupations: [{ type: 'travail', debut: h(9, 30), fin: h(18) }],
};

const contigus = (segments, debut, fin) => {
  assert.equal(segments[0].a, debut);
  assert.equal(segments.at(-1).b, fin);
  for (let i = 1; i < segments.length; i++) assert.equal(segments[i].a, segments[i - 1].b);
  for (const s of segments) assert.equal(s.b - s.a, s.duree);
};

test('10:00 : fenêtre de base, curseur à ~5,9 %', () => {
  const f = calculerFrise({ ...base, maintenant: h(10) });
  assert.equal(f.debut, h(9, 30));
  assert.equal(f.fin, h(18));
  assert.ok(Math.abs(f.curseur - 5.88) < 0.1);
});

test('20:10 : fenêtre glissée, curseur à 75 %, la suite est un gap continu', () => {
  const f = calculerFrise({ ...base, maintenant: h(20, 10) });
  assert.ok(f.debut > h(9, 30));
  assert.ok(f.fin <= 1440);
  assert.ok(Math.abs(f.curseur - 75) < 1e-9);
  assert.equal(f.segments.at(-1).type, 'gap');
  assert.ok(f.segments.every((s) => s.type !== 'libre'));
});

test('23:50 : la fenêtre se cale sur minuit', () => {
  const f = calculerFrise({ ...base, maintenant: h(23, 50) });
  assert.equal(f.fin, 1440);
  assert.ok(f.curseur > 75 && f.curseur < 100);
});

test('8:00 : fenêtre de base, pas de curseur', () => {
  const f = calculerFrise({ ...base, maintenant: h(8) });
  assert.equal(f.debut, h(9, 30));
  assert.equal(f.fin, h(18));
  assert.equal(f.curseur, null);
});

test('segments : contigus, titre et lieu conservés', () => {
  const occupations = [{ type: 'travail', debut: h(9, 30), fin: h(18), titre: 'Atelier', lieu: 'Salle 2' }];
  const f = calculerFrise({ occupations, maintenant: h(21) });
  contigus(f.segments, f.debut, f.fin);
  const g = calculerFrise({ occupations, maintenant: h(10) });
  assert.equal(g.segments[0].titre, 'Atelier');
  assert.equal(g.segments[0].lieu, 'Salle 2');
  assert.equal(g.segments[0].a, h(9, 30));
});

test('gap continu : le temps sans rien n’est jamais coupé', () => {
  const f = calculerFrise({
    occupations: [{ type: 'cours', debut: h(9), fin: h(10) }, { type: 'travail', debut: h(15), fin: h(18) }],
    maintenant: h(9, 30),
  });
  assert.deepEqual(f.segments.map((s) => s.type), ['cours', 'gap', 'travail']);
  const g = f.segments[1];
  assert.equal(g.a, h(10));
  assert.equal(g.b, h(15));
  assert.equal(g.titre, null);
  assert.equal(g.reel_a, h(10));
  assert.equal(g.reel_b, h(15));
});

test('bloc rogné par la fenêtre : reel_a/reel_b gardent les vraies bornes', () => {
  const f = calculerFrise({ occupations: [{ type: 'cours', debut: h(14), fin: h(18) }], maintenant: h(20, 10) });
  const c = f.segments.find((s) => s.type === 'cours');
  assert.equal(c.reel_a, 840);
  assert.equal(c.reel_b, h(18));
  assert.ok(c.a >= f.debut);
  for (const s of f.segments) assert.ok(Number.isFinite(s.reel_a) && Number.isFinite(s.reel_b));
});

test('événement au-dessus du travail : il découpe le bloc, qui reprend après', () => {
  const f = calculerFrise({
    occupations: [
      { type: 'travail', debut: h(9), fin: h(17), titre: 'Atelier' },
      { type: 'evt', debut: h(12), fin: h(13), titre: 'Dentiste' },
    ],
    maintenant: h(10),
  });
  assert.deepEqual(f.segments.map((s) => s.type), ['travail', 'evt', 'travail']);
  assert.deepEqual(f.segments.map((s) => [s.a, s.b]), [[h(9), h(12)], [h(12), h(13)], [h(13), h(17)]]);
  assert.equal(f.segments[2].titre, 'Atelier');
  assert.equal(f.segments[2].reel_a, h(9));
  assert.equal(f.segments[1].titre, 'Dentiste');
});

test('événement qui commence avant le travail : jamais masqué', () => {
  const f = calculerFrise({
    occupations: [
      { type: 'evt', debut: h(8), fin: h(11) },
      { type: 'travail', debut: h(9), fin: h(14) },
    ],
    maintenant: h(8, 30),
  });
  assert.deepEqual(f.segments.map((s) => [s.type, s.a, s.b]), [['evt', h(8), h(11)], ['travail', h(11), h(14)]]);
});

test('cours/travail qui se chevauchent : le premier commencé garde la place', () => {
  const f = calculerFrise({
    occupations: [
      { type: 'cours', debut: h(9), fin: h(12) },
      { type: 'travail', debut: h(10), fin: h(14) },
    ],
    maintenant: h(9, 30),
  });
  assert.deepEqual(f.segments.slice(0, 2).map((s) => [s.type, s.a, s.b]), [['cours', h(9), h(12)], ['travail', h(12), h(14)]]);
});

test('événement ponctuel sans fin : 60 min', () => {
  const f = calculerFrise({ occupations: [{ type: 'evt', debut: h(10), fin: null }, { type: 'cours', debut: h(14), fin: h(18) }], maintenant: h(9) });
  const e = f.segments.find((s) => s.type === 'evt');
  assert.equal(e.a, h(10));
  assert.equal(e.b, h(11));
});

const cours = { occupations: [{ type: 'cours', debut: h(14), fin: h(18) }] };
const demain = { occupations: [{ type: 'travail', debut: h(7), fin: h(12), titre: 'Atelier', lieu: 'Atelier B' }] };
const apresDemain = { occupations: [{ type: 'cours', debut: h(7), fin: h(12), titre: 'TP' }] };

test('piste à 20:10 : 14:10 → +36 h (après-demain 08:10), deux minuits, segments décalés', () => {
  const p = calculerPiste({ jours: [cours, demain, apresDemain], maintenant: h(20, 10) });
  assert.equal(p.debut, h(14, 10));
  assert.equal(p.fin, h(20, 10) + 36 * 60);
  assert.equal(p.fin, 3370);
  assert.deepEqual(p.minuits, [1440, 2880]);
  const t = p.segments.find((s) => s.type === 'travail');
  assert.equal(t.a, 1440 + h(7));
  assert.equal(t.reel_b, 1440 + h(12));
  assert.equal(t.titre, 'Atelier');
  assert.equal(t.lieu, 'Atelier B');
  const c = p.segments.find((s) => s.titre === 'TP');
  assert.equal(c.a, 2880 + h(7));
  assert.equal(c.b, 3370);
  assert.equal(c.reel_b, 2880 + h(12));
  assert.equal(c.reel_a, 2880 + h(7));
  assert.ok(p.graduations.includes(1440) && p.graduations.includes(2880) && p.graduations.every((m) => m % 60 === 0));
});

test('piste à 03:00 : début borné à 00:00, un seul minuit, curseur visible dans la fenêtre', () => {
  const p = calculerPiste({ jours: [cours], maintenant: h(3) });
  assert.equal(p.debut, 0);
  assert.deepEqual(p.minuits, [1440]);
  assert.ok(p.curseur > 0 && p.curseur < 100);
  assert.ok(h(3) >= p.fenetre.debut && h(3) <= p.fenetre.fin);
});

test('piste : le curseur est toujours dans la fenêtre initiale, incluse dans la piste', () => {
  for (const m of [h(3), h(8), h(10), h(17), h(20, 10), h(23, 50)]) {
    const p = calculerPiste({ jours: [base], maintenant: m });
    assert.ok(m >= p.fenetre.debut && m <= p.fenetre.fin, `curseur hors fenêtre à ${m}`);
    assert.ok(p.debut <= p.fenetre.debut && p.fin >= p.fenetre.fin);
  }
});

test('piste : segments contigus sur toute la piste, sans demain tout est « gap »', () => {
  const p = calculerPiste({ jours: [cours], maintenant: h(20, 10) });
  contigus(p.segments, p.debut, p.fin);
  assert.equal(p.segments.at(-1).type, 'gap');
  assert.equal(p.segments.filter((s) => s.type === 'gap').length, 1);
  assert.equal(calculerPiste({ maintenant: null }), null);
});

test('piste : graduations toutes les 2 h (fenêtre > 6 h), chaque heure sinon', () => {
  const long = calculerPiste({ jours: [base], maintenant: h(10) });
  assert.ok(long.graduations.every((m, i, a) => i === 0 || m - a[i - 1] === 120));
  const court = calculerPiste({ jours: [cours], maintenant: h(15) });
  assert.ok(court.graduations.every((m, i, a) => i === 0 || m - a[i - 1] === 60));
});

test('jour vide : la piste existe, curseur vers 25 %, tout est gap jusqu’au prochain bloc', () => {
  const p = calculerPiste({ jours: [{ occupations: [] }, demain], maintenant: h(10) });
  assert.ok(p);
  assert.ok(p.fenetre.fin - p.fenetre.debut >= 12 * 60 && p.fenetre.fin - p.fenetre.debut <= 18 * 60);
  const part = (h(10) - p.fenetre.debut) / (p.fenetre.fin - p.fenetre.debut);
  assert.ok(part >= 0.2 && part <= 0.3);
  assert.deepEqual(p.segments.map((s) => s.type), ['gap', 'travail', 'gap']);
  contigus(p.segments, p.debut, p.fin);
  assert.equal(calculerPiste({ jours: [], maintenant: h(10) }).segments.length, 1);
});

test('soirée vide : la fenêtre initiale montre le prochain bloc de demain, au-delà de minuit', () => {
  const p = calculerPiste({ jours: [cours, demain], maintenant: h(21) });
  assert.ok(p.fenetre.fin > 1440);
  assert.ok(Math.abs((h(21) - p.fenetre.debut) / (p.fenetre.fin - p.fenetre.debut) - 0.25) < 1e-9);
  const t = p.segments.find((s) => s.type === 'travail');
  assert.ok(t.a >= p.fenetre.debut && t.a < p.fenetre.fin, 'le travail de demain est visible');
  const minuit = calculerPiste({ jours: [cours, demain], maintenant: h(23, 50) });
  assert.ok(minuit.fenetre.fin > 1440 + h(7));
  assert.ok(h(23, 50) >= minuit.fenetre.debut);
});
