import { test } from 'node:test';
import assert from 'node:assert/strict';
import { creerLecteur } from '../../web/js/lecteur.js';

// Horloge et minuteurs factices.
function horloge() {
  let t = 0;
  let id = 0;
  const taches = new Map();
  return {
    maintenant: () => t,
    delai: (f, ms) => { taches.set(++id, { f, a: t + ms, ms: null }); return id; },
    annulerDelai: (i) => taches.delete(i),
    repeter: (f, ms) => { taches.set(++id, { f, a: t + ms, ms }); return id; },
    arreterRepetition: (i) => taches.delete(i),
    actifs: () => taches.size,
    avancer(ms) {
      const fin = t + ms;
      for (;;) {
        const prochaine = [...taches.entries()].filter(([, x]) => x.a <= fin).sort((p, q) => p[1].a - q[1].a)[0];
        if (!prochaine) break;
        const [i, x] = prochaine;
        t = x.a;
        if (x.ms) x.a += x.ms; else taches.delete(i);
        x.f();
      }
      t = fin;
    },
  };
}

// Faux speechSynthesis : un seul énoncé à la fois ; les énoncés annulés signalent leur fin plus tard.
function fauxSynth() {
  const s = {
    speaking: false, pending: false, courant: null, dits: [], annules: [], nbCancel: 0,
    speak(u) { s.dits.push(u); s.courant = u; s.speaking = true; },
    cancel() { s.nbCancel++; if (s.courant) s.annules.push(s.courant); s.courant = null; s.speaking = false; },
    finir() { const u = s.courant; s.courant = null; s.speaking = false; u.onend?.(); },
    tard() { for (const u of s.annules.splice(0)) { u.onerror?.({ error: 'interrupted' }); u.onend?.(); } },
    pause() { throw new Error('pause() ne doit pas servir'); },
    resume() { throw new Error('resume() ne doit pas servir'); },
  };
  return s;
}

const TEXTE = 'Première phrase du podcast ici. Deuxième phrase un peu plus longue que la première. Troisième phrase.\n\nSecond paragraphe avec une phrase. Et la dernière phrase du texte.';

function monter(extra = {}) {
  const h = horloge();
  const synth = fauxSynth();
  const stock = new Map();
  const avertissements = [];
  const l = creerLecteur({
    synthese: () => synth,
    creerEnonce: (texte) => ({ texte }),
    stockage: { lire: (c) => stock.get(c) ?? null, ecrire: (c, v) => stock.set(c, v) },
    avertir: (m) => avertissements.push(m),
    ...h, ...extra,
  });
  l.charger({ cle: '2026-12-11', texte: TEXTE, audioUrl: null });
  return { l, h, synth, stock, avertissements };
}

test('lecture : premier speak immédiat, enchaînement, fin → retour à 0', () => {
  const { l, synth } = monter();
  const etats = [];
  l.abonner((e) => etats.push(e));
  const progres = [];
  l.abonnerProgres((p, d) => progres.push([p, d]));
  l.ecouter();
  assert.equal(synth.dits.length, 1, 'speak dans le geste, sans délai');
  assert.equal(synth.dits[0].texte, 'Première phrase du podcast ici.');
  assert.equal(synth.dits[0].rate, 1);
  assert.equal(l.etat, 'lecture');
  let n = 1;
  while (synth.courant) {
    synth.finir();
    if (synth.courant) assert.equal(synth.dits.length, ++n);
  }
  assert.equal(n, 5);
  assert.equal(l.etat, 'arret');
  assert.deepEqual(etats, ['lecture', 'arret']);
  assert.equal(l.position(), 0);
  const [dernierP, dernierD] = progres.at(-1);
  assert.equal(dernierP, 0);
  const avantFin = progres.at(-2);
  assert.ok(Math.abs(avantFin[0] - avantFin[1]) < 1e-9, 'la barre atteint la fin avant de revenir à 0');
});

test('progression : interpolation bornée, minuteur seulement pendant la lecture', () => {
  const { l, h, synth } = monter();
  assert.equal(h.actifs(), 0);
  const off = l.abonnerProgres(() => {});
  assert.equal(h.actifs(), 0, 'pas de minuteur à l\'arrêt');
  l.ecouter();
  assert.equal(h.actifs(), 1);
  h.avancer(1000);
  const p1 = l.position();
  assert.ok(p1 > 0.5 && p1 < 1.5, String(p1));
  h.avancer(60000); // bien plus que le morceau : bornée à sa fin
  const p2 = l.position();
  assert.ok(p2 < l.duree() / 2, 'bornée à la fin du morceau en cours');
  l.pause();
  assert.equal(h.actifs(), 0);
  off();
  assert.equal(h.actifs(), 0);
});

test('onboundary prime sur l\'interpolation', () => {
  const { l, h, synth } = monter();
  l.ecouter();
  h.avancer(100);
  synth.courant.onboundary({ name: 'word', charIndex: 20 });
  const attendu = l.position();
  h.avancer(100);
  assert.equal(l.position(), attendu);
  assert.ok(attendu > 20 / 15 - 0.01);
});

test('pause puis reprise : cancel + speak à la position mémorisée, jamais resume()', () => {
  const { l, h, synth } = monter();
  l.ecouter();
  synth.finir(); // 2e phrase
  h.avancer(2000);
  synth.courant.onboundary({ name: 'word', charIndex: 14 });
  const texte2 = synth.dits.at(-1).texte;
  l.pause();
  assert.equal(l.etat, 'pause');
  assert.equal(synth.speaking, false);
  const posPause = l.position();
  assert.ok(posPause > 0);
  l.ecouter();
  assert.equal(l.etat, 'lecture');
  assert.equal(synth.dits.length, 3, 'immédiat : plus rien ne parlait');
  assert.equal(synth.dits.at(-1).texte, texte2.slice(texte2.lastIndexOf(' ', 13) + 1));
  assert.ok(Math.abs(l.position() - posPause) < 0.2);
});

test('événements tardifs des énoncés annulés ignorés', () => {
  const { l, h, synth } = monter();
  l.ecouter();
  const premier = synth.courant;
  l.pause(); // annule
  l.ecouter();
  const nb = synth.dits.length;
  synth.tard(); // onerror interrupted + onend de l'ancien énoncé
  premier.onend();
  assert.equal(synth.dits.length, nb, 'rien de plus n\'est dit');
  assert.equal(l.etat, 'lecture');
  assert.equal(synth.dits.at(-1).texte, 'Première phrase du podcast ici.');
});

test('saut en lecture : cancel, délai de 60 ms, reprise au caractère visé', () => {
  const { l, h, synth } = monter();
  l.ecouter();
  const avantCancel = synth.nbCancel;
  l.allerA(l.duree() * 0.8);
  assert.equal(synth.nbCancel, avantCancel + 1);
  assert.equal(synth.dits.length, 1, 'pas de speak avant le délai');
  h.avancer(30);
  assert.equal(synth.dits.length, 1);
  synth.tard(); // l'ancien énoncé annulé signale sa fin : ne doit pas avancer
  assert.equal(synth.dits.length, 1);
  h.avancer(40);
  assert.equal(synth.dits.length, 2);
  assert.match(TEXTE, new RegExp(synth.dits[1].texte.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.ok(l.position() >= l.duree() * 0.5);
  // deux sauts rapprochés : seul le dernier compte
  l.allerA(0);
  l.allerA(l.duree() * 0.3);
  h.avancer(100);
  assert.equal(synth.dits.length, 3);
});

test('saut en pause : la reprise part de la cible ; à l\'arrêt : point de départ d\'Écouter', () => {
  const { l, h, synth } = monter();
  l.ecouter();
  l.pause();
  const nbCancel = synth.nbCancel;
  l.allerA(l.duree() * 0.9);
  assert.equal(l.etat, 'pause');
  assert.equal(synth.nbCancel, nbCancel);
  assert.ok(Math.abs(l.position() - l.duree() * 0.9) < 2);
  l.ecouter();
  assert.ok(synth.dits.at(-1).texte.includes('dernière') || synth.dits.at(-1).texte.includes('phrase'));
  assert.equal(synth.dits.at(-1).texte.startsWith('Première'), false);
  l.arreter();
  assert.equal(l.position(), 0);
  l.allerA(l.duree() * 0.5);
  assert.equal(l.etat, 'arret');
  assert.equal(synth.dits.length, 2);
  l.ecouter();
  assert.equal(synth.dits.length, 3);
  assert.equal(synth.dits.at(-1).texte.startsWith('Première'), false);
});

test('vitesse : rate, mémorisation, reprise immédiate à la position, calibrage par vitesse', () => {
  const { l, h, synth, stock } = monter();
  l.ecouter();
  synth.finir();
  const avant = synth.dits.at(-1).texte;
  l.reglerVitesse(1.5);
  assert.equal(l.vitesse, 1.5);
  assert.equal(stock.get('monmatin-podcast-vitesse'), '1.5');
  h.avancer(60);
  assert.equal(synth.dits.at(-1).rate, 1.5);
  assert.equal(synth.dits.at(-1).texte, avant);
  // durée affichée à la vitesse choisie
  const d15 = l.duree();
  l.reglerVitesse(1);
  assert.ok(d15 < l.duree());
  l.pause();
  l.reglerVitesse(2);
  l.ecouter();
  assert.equal(synth.dits.at(-1).rate, 2);
  l.reglerVitesse(7); // inconnue → 1×
  assert.equal(l.vitesse, 1);
  // mémorisée à la création suivante
  stock.set('monmatin-podcast-vitesse', '2');
  assert.equal(creerLecteur({ stockage: { lire: (c) => stock.get(c), ecrire() {} } }).vitesse, 2);
});

test('calibrage : durée réelle plus courte → estimation corrigée, barre sans retour en arrière', () => {
  const { l, h, synth, stock } = monter();
  const dureeAvant = l.duree();
  l.abonnerProgres(() => {});
  l.ecouter();
  let derniere = 0;
  while (synth.courant) {
    // parole réelle deux fois plus rapide que l'estimation (30 caractères/s)
    for (let k = 0; k < 5; k++) {
      h.avancer((synth.courant.texte.length / 30) * 200);
      const p = l.position();
      assert.ok(p >= derniere - 1e-9, `recul ${derniere} → ${p}`);
      derniere = p;
    }
    synth.finir();
  }
  assert.ok(l.duree() < dureeAvant, 'estimation corrigée');
  assert.ok(stock.get('monmatin-podcast-cps'));
});

test('changer de bilan remet à 0 ; Arrêter remet à 0', () => {
  const { l, synth } = monter();
  l.ecouter();
  synth.finir();
  l.charger({ cle: 'autre', texte: 'Un autre texte. Et la suite.', audioUrl: null });
  assert.equal(l.etat, 'arret');
  assert.equal(l.position(), 0);
  assert.equal(l.cle, 'autre');
  l.ecouter();
  assert.equal(synth.dits.at(-1).texte, 'Un autre texte.');
  synth.finir();
  l.arreter();
  assert.equal(l.etat, 'arret');
  assert.equal(l.position(), 0);
  l.ecouter();
  assert.equal(synth.dits.at(-1).texte, 'Un autre texte.');
  // même bilan rechargé : on garde la lecture
  l.charger({ cle: 'autre', texte: 'Un autre texte. Et la suite.', audioUrl: null });
  assert.equal(l.etat, 'lecture');
});

test('erreur de synthèse : arrêt sans exception ; synthèse absente : avertissement', () => {
  const { l, synth } = monter();
  l.ecouter();
  synth.courant.onerror({ error: 'synthesis-failed' });
  assert.equal(l.etat, 'arret');
  const sans = monter({ synthese: () => null });
  sans.l.ecouter();
  assert.equal(sans.avertissements.length, 1);
  assert.equal(sans.l.etat, 'arret');
});

// ---------------------------------------------------------------- fichier audio
function fauxAudio() {
  const ecouteurs = {};
  const a = {
    attrs: {}, currentTime: 0, duration: NaN, playbackRate: 1, ended: false, paused: true,
    addEventListener: (n, f) => (ecouteurs[n] ||= []).push(f),
    emit: (n) => (ecouteurs[n] || []).forEach((f) => f()),
    setAttribute(k, v) { a.attrs[k] = v; },
    getAttribute: (k) => a.attrs[k] ?? null,
    play() { a.paused = false; a.emit('play'); return Promise.resolve(); },
    pause() { a.paused = true; a.emit('pause'); },
  };
  return a;
}

test('fichier audio : position, durée et vitesse via currentTime / playbackRate', () => {
  const audio = fauxAudio();
  const { l } = monter({ creerAudio: () => audio });
  l.charger({ cle: 'a', texte: '', audioUrl: '/audio/a.mp3' });
  const vus = [];
  l.abonnerProgres((p, d) => vus.push([p, d]));
  l.ecouter();
  assert.equal(audio.getAttribute('src'), '/audio/a.mp3');
  assert.equal(l.etat, 'lecture');
  audio.duration = 120;
  audio.emit('loadedmetadata');
  assert.equal(l.duree(), 120);
  l.allerA(30);
  assert.equal(audio.currentTime, 30);
  l.reglerVitesse(2);
  assert.equal(audio.playbackRate, 2);
  assert.equal(l.duree(), 60);
  assert.equal(l.position(), 15);
  l.allerA(1000);
  assert.equal(audio.currentTime, 120);
  l.pause();
  assert.equal(l.etat, 'pause');
  audio.ended = true;
  audio.emit('ended');
  assert.equal(l.etat, 'arret');
  assert.equal(audio.currentTime, 0);
  assert.ok(vus.length > 3);
});

test('fichier audio : preservesPitch, vitesse remise au démarrage, écran verrouillé (mediaSession)', () => {
  const audio = fauxAudio();
  const appels = [];
  const gestionnaires = {};
  const session = {
    metadonnees: (cle) => appels.push(['meta', cle]),
    actions: (g) => Object.assign(gestionnaires, g),
    etat: (e) => appels.push(['etat', e]),
    position: (p) => appels.push(['pos', p.duree, p.vitesse, p.position]),
  };
  const { l } = monter({ creerAudio: () => audio, session });
  l.charger({ cle: '2026-12-11', texte: 'x', audioUrl: '/audio/2026-12-11.mp3' });
  l.reglerVitesse(1.5);
  l.ecouter();
  assert.equal(audio.preservesPitch, true);
  assert.equal(audio.playbackRate, 1.5);
  assert.deepEqual(appels[0], ['meta', '2026-12-11']);
  assert.deepEqual(Object.keys(gestionnaires).sort(), ['pause', 'play', 'seekbackward', 'seekforward', 'seekto', 'stop']);
  audio.duration = 90;
  audio.emit('loadedmetadata');
  assert.deepEqual(appels.at(-1), ['pos', 90, 1.5, 0]);
  gestionnaires.seekto({ seekTime: 45 });
  assert.equal(audio.currentTime, 45);
  gestionnaires.seekbackward({});
  assert.equal(audio.currentTime, 45 - 10);
  gestionnaires.pause();
  assert.equal(l.etat, 'pause');
  assert.ok(appels.some((a) => a[0] === 'etat' && a[1] === 'paused'));
  gestionnaires.play();
  assert.equal(l.etat, 'lecture');
});

test('fichier audio : erreur de lecture → voix du téléphone avec un avertissement', () => {
  const audio = fauxAudio();
  audio.removeAttribute = (k) => { delete audio.attrs[k]; };
  const { l, synth, avertissements } = monter({ creerAudio: () => audio });
  l.charger({ cle: '2026-12-11', texte: TEXTE, audioUrl: '/audio/2026-12-11.mp3' });
  l.ecouter();
  assert.equal(l.etat, 'lecture');
  audio.emit('error');
  assert.equal(avertissements.length, 1);
  assert.match(avertissements[0], /voix du téléphone/);
  assert.equal(synth.dits.length, 1, 'la voix prend le relais');
  assert.equal(l.etat, 'lecture');
  audio.emit('pause'); // événement tardif du fichier : ignoré
  assert.equal(l.etat, 'lecture');
  l.pause();
  assert.equal(l.etat, 'pause');
});

test('fichier audio prêt pendant une lecture à la voix : pas d\'interruption, le fichier sert à la suivante', () => {
  const audio = fauxAudio();
  const { l, synth } = monter({ creerAudio: () => audio });
  l.ecouter(); // voix du téléphone (pas encore de fichier)
  assert.equal(l.etat, 'lecture');
  const annulations = synth.nbCancel;
  l.charger({ cle: '2026-12-11', texte: TEXTE, audioUrl: '/audio/2026-12-11.mp3' });
  assert.equal(l.etat, 'lecture', 'lecture en cours non interrompue');
  assert.equal(synth.nbCancel, annulations);
  assert.equal(audio.getAttribute('src'), null);
  l.arreter();
  l.ecouter();
  assert.equal(audio.getAttribute('src'), '/audio/2026-12-11.mp3', 'la lecture suivante utilise le fichier');
  assert.equal(l.etat, 'lecture');

  // À l'arrêt, la bascule est immédiate.
  const b = monter({ creerAudio: () => fauxAudio() });
  b.l.charger({ cle: '2026-12-11', texte: TEXTE, audioUrl: '/audio/x.mp3' });
  b.l.ecouter();
  assert.equal(b.synth.dits.length, 0);
});

test('musique de fond : active par défaut, la note passe à la voix seule à la même position', () => {
  const audio = fauxAudio();
  const { l, stock } = monter({ creerAudio: () => audio });
  l.charger({ cle: 'a', texte: '', audioUrl: '/audio/a.mp3', audioMusiqueUrl: '/audio/a.musique.mp3?v=1' });
  l.ecouter();
  assert.equal(l.musique, true);
  assert.equal(audio.getAttribute('src'), '/audio/a.musique.mp3?v=1');
  audio.currentTime = 42;
  l.reglerMusique(false);
  assert.equal(audio.getAttribute('src'), '/audio/a.mp3');
  assert.equal(audio.currentTime, 42);
  assert.equal(l.etat, 'lecture');
  assert.equal(stock.get('monmatin-podcast-musique'), '0');
  l.pause();
  l.reglerMusique(true);
  assert.equal(audio.getAttribute('src'), '/audio/a.musique.mp3?v=1');
  assert.equal(audio.currentTime, 42);
  assert.equal(audio.paused, true, 'en pause, changer de fichier ne relance pas la lecture');
});

test('musique de fond illisible : la voix seule prend le relais avant la voix du téléphone', () => {
  const audio = fauxAudio();
  const { l, synth } = monter({ creerAudio: () => audio });
  l.charger({ cle: 'a', texte: 'x', audioUrl: '/audio/a.mp3', audioMusiqueUrl: '/audio/a.musique.mp3' });
  l.ecouter();
  audio.emit('error');
  assert.equal(audio.getAttribute('src'), '/audio/a.mp3');
  assert.equal(synth.dits.length, 0);
});

test('fichier audio : fondu de 0,3 s à la pause et à la reprise', () => {
  const audio = Object.assign(fauxAudio(), { volume: 1 });
  const { l, h } = monter({ creerAudio: () => audio });
  l.charger({ cle: 'a', texte: '', audioUrl: '/audio/a.mp3' });
  l.ecouter();
  assert.equal(audio.volume, 1, 'premier départ sans fondu');

  l.pause();
  assert.equal(l.etat, 'pause', 'le bouton réagit tout de suite');
  h.avancer(150);
  assert.ok(audio.volume > 0.3 && audio.volume < 0.7 && !audio.paused, 'à mi-chemin, le son baisse encore');
  h.avancer(200);
  assert.equal(audio.paused, true);
  assert.equal(audio.volume, 1);

  l.ecouter();
  assert.equal(audio.paused, false);
  assert.equal(audio.volume, 0);
  h.avancer(150);
  assert.ok(audio.volume > 0.3 && audio.volume < 0.7);
  h.avancer(200);
  assert.equal(audio.volume, 1);

  l.pause(); // reprise avant la fin du fondu : jamais coupé
  h.avancer(100);
  l.basculer();
  assert.equal(l.etat, 'lecture');
  h.avancer(600);
  assert.equal(audio.paused, false);
  assert.equal(audio.volume, 1);

  l.pause(); // arrêt pendant le fondu
  l.arreter();
  assert.equal(audio.paused, true);
  assert.equal(audio.volume, 1);
  assert.equal(h.actifs(), 0, 'aucun minuteur oublié');
});

test('fichier audio : volume non réglable (iPhone) → pause immédiate', () => {
  const audio = Object.defineProperty(fauxAudio(), 'volume', { get: () => 1, set: () => {} });
  const { l } = monter({ creerAudio: () => audio });
  l.charger({ cle: 'a', texte: '', audioUrl: '/audio/a.mp3' });
  l.ecouter();
  l.pause();
  assert.equal(audio.paused, true);
  assert.equal(l.etat, 'pause');
});
