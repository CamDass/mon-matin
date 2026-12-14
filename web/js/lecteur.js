// Moteur du lecteur de podcast (fichier audio ou synthèse vocale), sans accès direct au navigateur :
// tout ce qui touche au DOM ou à l'API Web Speech est injecté (voir ui.js), ce qui le rend testable sous Node.
import {
  CPS_BASE, PAUSE_PARAGRAPHE, DELAI_REPRISE, VITESSES,
  decouper, echelle, secondesVersPosition, positionVersSecondes, replierDebutMot, calibrer, normaliserVitesse,
} from './lecture.js';

const CLE_VITESSE = 'monmatin-podcast-vitesse';
const CLE_CPS = 'monmatin-podcast-cps';
const CLE_MUSIQUE = 'monmatin-podcast-musique'; // '0' = coupée ; active par défaut
const DUREE_FONDU = 300; // ms : pause et reprise du fichier audio
const PAS_FONDU = 30;

/**
 * deps : synthese() → speechSynthesis | null ; creerEnonce(texte) → utterance ; creerAudio() → <audio> ;
 * stockage { lire(cle), ecrire(cle, valeur) } ; avertir(message) ; maintenant() ; delai(f, ms) / annulerDelai(id) ;
 * repeter(f, ms) / arreterRepetition(id) ;
 * session (facultatif, écran verrouillé) : { metadonnees(cle), actions({ play, pause, stop, seekto, seekbackward, seekforward }),
 * etat('playing'|'paused'|'none'), position({ duree, vitesse, position }) } (voir ui.js, navigator.mediaSession).
 */
export function creerLecteur(deps = {}) {
  const synthese = deps.synthese || (() => null);
  const creerEnonce = deps.creerEnonce;
  const creerAudio = deps.creerAudio;
  const stockage = deps.stockage || { lire: () => null, ecrire() {} };
  const avertir = deps.avertir || (() => {});
  const session = deps.session || null;
  const surSession = (f) => { try { f(session); } catch { /* API absente ou refusée */ } };
  const maintenant = deps.maintenant || (() => Date.now());
  const delai = deps.delai || ((f, ms) => setTimeout(f, ms));
  const annulerDelai = deps.annulerDelai || ((id) => clearTimeout(id));
  const repeter = deps.repeter || ((f, ms) => setInterval(f, ms));
  const arreterRepetition = deps.arreterRepetition || ((id) => clearInterval(id));
  const lire = (cle) => { try { return stockage.lire(cle); } catch { return null; } };
  const ecrire = (cle, v) => { try { stockage.ecrire(cle, v); } catch { /* stockage indisponible */ } };

  // { cle, texte, audioUrl, audioMusiqueUrl?, audioEchec?, musiqueEchec?, audioEnAttente? } : audioEnAttente = fichier prêt
  // pendant une lecture à la voix ; audioMusiqueUrl = le même podcast avec la musique de fond (un peu plus long).
  let source = null;
  let audio = null;
  let etat = 'arret'; // 'arret' | 'lecture' | 'pause'
  let vitesse = normaliserVitesse(lire(CLE_VITESSE));
  let musique = lire(CLE_MUSIQUE) !== '0';
  let cleChargee = null; // bilan dont l'élément audio porte le fichier
  let replacer = null; // position à remettre une fois le nouveau fichier chargé
  const cps = Object.fromEntries(VITESSES.map((v) => [v, CPS_BASE * v]));
  try {
    const sauve = JSON.parse(lire(CLE_CPS) || '{}');
    for (const v of VITESSES) if (Number.isFinite(sauve[v]) && sauve[v] > 4 && sauve[v] < 90) cps[v] = sauve[v];
  } catch { /* calibrage non mémorisé */ }

  // Synthèse vocale
  let plan = null; // { texte, morceaux }
  let cacheEch = null;
  let cible = { i: 0, offset: 0 }; // point de départ (arrêt) ou de reprise (pause)
  let jeton = 0; // invalide tout ce qui est planifié ou en cours
  let enonce = null; // référence à l'énoncé en cours (sinon il peut être ramassé avant la fin)
  let cur = null; // { i, base, t0, bc, u } : morceau en cours, caractère de départ, repère de temps, limite connue
  let posAff = null; // dernière position affichée (la barre ne recule pas pendant une lecture)
  let fini = false;
  let idDelai = null;
  let idMinuteur = null;

  const abonnes = new Set();
  const abonnesProgres = new Set();

  const modeAudio = () => !!source?.audioUrl && !source.audioEchec;

  function morceaux() {
    const t = String(source?.texte ?? '');
    if (!plan || plan.texte !== t) {
      plan = { texte: t, morceaux: decouper(t) };
      cacheEch = null;
    }
    return plan.morceaux;
  }
  function ech() {
    const m = morceaux();
    if (!cacheEch || cacheEch.v !== vitesse || cacheEch.c !== cps[vitesse]) {
      cacheEch = { v: vitesse, c: cps[vitesse], e: echelle(m, { cps: cps[vitesse], pause: PAUSE_PARAGRAPHE / vitesse }) };
    }
    return cacheEch.e;
  }

  // ---------------------------------------------------------------- progression
  function charCourant() {
    const m = morceaux()[cur?.i];
    if (!m) return null;
    const c = cur.bc !== null ? cur.bc : cur.base + Math.max(0, (maintenant() - cur.t0) / 1000) * cps[vitesse];
    return Math.min(c, m.longueur); // bornée à la fin du morceau en cours
  }
  function position() {
    if (modeAudio()) return audio ? (Number.isFinite(audio.currentTime) ? audio.currentTime : 0) / vitesse : 0;
    const m = morceaux();
    if (!m.length) return 0;
    const e = ech();
    if (fini) return e.total;
    if (etat === 'lecture' && cur) {
      const c = charCourant();
      if (c !== null) {
        let s = positionVersSecondes(e, m, cur.i, c);
        if (posAff !== null && s < posAff) s = posAff;
        else posAff = s;
        return Math.min(s, e.total);
      }
    }
    return positionVersSecondes(e, m, cible.i, cible.offset);
  }
  function duree() {
    if (modeAudio()) return audio && Number.isFinite(audio.duration) ? audio.duration / vitesse : 0;
    return source ? ech().total : 0;
  }
  function estimerDuree(texte) {
    return echelle(decouper(String(texte ?? '')), { cps: cps[vitesse], pause: PAUSE_PARAGRAPHE / vitesse }).total;
  }
  function notifier() {
    if (!abonnesProgres.size) return;
    const p = position();
    const d = duree();
    for (const f of abonnesProgres) f(p, d);
  }
  function majMinuteur() {
    const voulu = etat === 'lecture' && !modeAudio() && abonnesProgres.size > 0;
    if (voulu && idMinuteur === null) idMinuteur = repeter(notifier, 250);
    else if (!voulu && idMinuteur !== null) {
      arreterRepetition(idMinuteur);
      idMinuteur = null;
    }
  }
  function definir(e) {
    etat = e;
    if (e === 'arret') appliquerEnAttente(); // le fichier audio arrivé pendant une lecture à la voix sert dès la lecture suivante
    if (modeAudio()) surSession((s) => s.etat(e === 'lecture' ? 'playing' : e === 'pause' ? 'paused' : 'none'));
    for (const f of abonnes) f(etat, source?.cle);
    majMinuteur();
    notifier();
  }

  // ---------------------------------------------------------------- synthèse vocale
  function positionCourante() {
    const m = morceaux();
    if (!cur || !m[cur.i]) return null;
    const c = charCourant();
    const mc = m[cur.i];
    const offset = replierDebutMot(mc.texte, c);
    return offset >= mc.longueur && cur.i < m.length - 1 ? { i: cur.i + 1, offset: 0 } : { i: cur.i, offset };
  }
  function oublierEnCours() {
    jeton++;
    if (idDelai !== null) {
      annulerDelai(idDelai);
      idDelai = null;
    }
    enonce = null;
    cur = null;
    posAff = null;
    fini = false;
  }
  function annulerParole() {
    try { synthese()?.cancel(); } catch { /* rien à annuler */ }
  }

  // Lance (ou relance) la parole au morceau i, caractère off.
  function demarrer(i, off) {
    const syn = synthese();
    if (!syn) return;
    const j = ++jeton;
    if (idDelai !== null) {
      annulerDelai(idDelai);
      idDelai = null;
    }
    fini = false;
    posAff = null;
    enonce = null;
    cur = { i, base: off, t0: maintenant(), bc: null, u: null };
    if (etat !== 'lecture') definir('lecture');
    // cancel() puis speak() immédiat échoue parfois : petit délai. Sans rien en cours (premier « Écouter »),
    // on parle tout de suite pour rester dans le geste de l'utilisateur.
    if (syn.speaking || syn.pending) {
      annulerParole();
      idDelai = delai(() => {
        idDelai = null;
        if (j === jeton && etat === 'lecture') parler(j, i, off);
      }, DELAI_REPRISE);
    } else {
      parler(j, i, off);
    }
  }

  function parler(j, i, off) {
    if (j !== jeton || etat !== 'lecture') return;
    const m = morceaux();
    if (i >= m.length) return terminer(j);
    const brut = m[i].texte.slice(off);
    const txt = brut.trim();
    if (!txt) return parler(j, i + 1, 0);
    const base = off + (brut.length - brut.trimStart().length);
    const u = creerEnonce(txt);
    u.rate = vitesse;
    const courant = { i, base, t0: maintenant(), bc: null, u };
    cur = courant;
    const valide = () => j === jeton && enonce === u && cur === courant;
    u.onstart = () => {
      if (valide()) courant.t0 = maintenant();
    };
    u.onboundary = (e) => {
      if (!valide()) return;
      if (e && e.name && e.name !== 'word') return;
      if (e && Number.isFinite(e.charIndex)) courant.bc = base + e.charIndex;
    };
    u.onend = () => {
      if (!valide()) return;
      const reel = (maintenant() - courant.t0) / 1000;
      const nouveau = calibrer(cps[vitesse], txt.length, reel);
      if (nouveau !== cps[vitesse]) {
        cps[vitesse] = nouveau;
        ecrire(CLE_CPS, JSON.stringify(cps));
      }
      parler(j, i + 1, 0);
    };
    u.onerror = (e) => {
      if (!valide()) return;
      if (e && (e.error === 'interrupted' || e.error === 'canceled')) return;
      cible = positionCourante() || cible;
      oublierEnCours();
      definir('arret');
    };
    enonce = u;
    try {
      synthese().speak(u);
    } catch {
      cible = positionCourante() || cible;
      oublierEnCours();
      definir('arret');
    }
  }

  // Fin du texte : la barre atteint la fin, puis revient à 0.
  function terminer(j) {
    if (j !== jeton) return;
    fini = true;
    notifier();
    oublierEnCours();
    cible = { i: 0, offset: 0 };
    definir('arret');
  }

  // ---------------------------------------------------------------- fichier audio
  // Fondu par le volume de l'élément. Sur iPhone, le volume n'est pas réglable par une page web : pas de fondu.
  let volumeReglable = false;
  let idFondu = null;
  let enSortie = false; // en pause pour l'utilisateur, mais le son finit de baisser

  function testerVolume(a) {
    const avant = a.volume;
    if (typeof avant !== 'number') return false;
    a.volume = 0.5;
    const reglable = a.volume === 0.5;
    a.volume = avant;
    return reglable;
  }
  function arreterFondu() {
    if (idFondu !== null) arreterRepetition(idFondu);
    idFondu = null;
    enSortie = false;
  }
  function fondre(but, fin) {
    arreterFondu();
    const depart = audio.volume;
    const t0 = maintenant();
    idFondu = repeter(() => {
      const p = Math.min(1, (maintenant() - t0) / DUREE_FONDU);
      audio.volume = depart + (but - depart) * p;
      if (p < 1) return;
      arreterFondu();
      fin?.();
    }, PAS_FONDU);
  }
  // Volume plein pour la suite : appelé une fois le son coupé.
  function retablirVolume() {
    arreterFondu();
    if (volumeReglable) audio.volume = 1;
  }

  function appliquerEnAttente() {
    if (!source || source.audioEnAttente === undefined) return;
    source.audioUrl = source.audioEnAttente;
    source.audioEnAttente = undefined;
    source.audioEchec = false;
  }

  function majSession() {
    if (!modeAudio() || !audio || !Number.isFinite(audio.duration) || !(audio.duration > 0)) return;
    surSession((s) => s.position({ duree: audio.duration, vitesse, position: Math.min(audio.currentTime || 0, audio.duration) }));
  }

  const urlVoulue = () => (musique && source?.audioMusiqueUrl && !source.musiqueEchec ? source.audioMusiqueUrl : source?.audioUrl);

  // Pose le bon fichier (avec ou sans musique). Pour le même bilan, la position est gardée.
  function poserSource() {
    const url = urlVoulue();
    if (!audio || !url || audio.getAttribute('src') === url) return false;
    const position = cleChargee === source.cle ? (replacer ?? audio.currentTime ?? 0) : 0;
    cleChargee = source.cle;
    audio.setAttribute('src', url);
    replacer = position > 0 ? position : null;
    try { audio.currentTime = position; } catch { /* pas encore de métadonnées */ }
    return true;
  }
  function changerDeFichier(enLecture) {
    if (poserSource() && enLecture) Promise.resolve(audio.play()).catch(() => {});
  }
  function reglerMusique(active) {
    musique = !!active;
    ecrire(CLE_MUSIQUE, musique ? '1' : '0');
    if (modeAudio()) changerDeFichier(etat === 'lecture');
    notifier();
  }

  // Lecture du fichier impossible (réseau, format) : on bascule sur la voix du téléphone, à peu près au même endroit.
  function surErreurAudio(voulue = false) {
    if (!source?.audioUrl || source.audioEchec) return;
    if (source.audioMusiqueUrl && audio?.getAttribute('src') === source.audioMusiqueUrl) {
      source.musiqueEchec = true; // la version avec musique ne se lit pas : la voix seule d'abord
      changerDeFichier(voulue || etat === 'lecture');
      return;
    }
    const reprise = audio && Number.isFinite(audio.currentTime) ? audio.currentTime / vitesse : 0;
    const enLecture = voulue || etat === 'lecture';
    source.audioEchec = true;
    try {
      retablirVolume();
      audio?.pause();
      audio?.removeAttribute('src');
      audio?.load?.();
    } catch { /* élément déjà vide */ }
    surSession((s) => s.etat('none'));
    avertir('Le fichier audio ne se lit pas : lecture avec la voix du téléphone.');
    const m = morceaux();
    if (enLecture && synthese() && m.length) {
      const p = reprise > 1 ? secondesVersPosition(ech(), m, reprise) : { i: 0, offset: 0 };
      cible = p;
      demarrer(p.i, p.offset);
    } else {
      cible = { i: 0, offset: 0 };
      if (etat !== 'arret') definir('arret');
      else notifier();
    }
  }

  function elementAudio() {
    if (!audio) {
      audio = creerAudio();
      volumeReglable = testerVolume(audio);
      audio.playbackRate = vitesse;
      audio.defaultPlaybackRate = vitesse;
      try { audio.preservesPitch = true; audio.webkitPreservesPitch = true; } catch { /* propriété absente */ }
      audio.addEventListener('play', () => {
        if (!modeAudio()) return;
        audio.playbackRate = vitesse; // iOS remet parfois la vitesse à 1 au démarrage
        definir('lecture');
      });
      audio.addEventListener('pause', () => {
        retablirVolume();
        if (modeAudio() && etat !== 'arret' && !audio.ended) definir('pause');
      });
      audio.addEventListener('error', () => surErreurAudio());
      surSession((s) => s.actions({
        play: () => ecouter(),
        pause: () => pause(),
        stop: () => arreter(),
        seekto: (d) => { if (Number.isFinite(d?.seekTime)) allerA(d.seekTime / vitesse); },
        seekbackward: (d) => allerA(Math.max(0, position() - (d?.seekOffset || 10) / vitesse)),
        seekforward: (d) => allerA(Math.min(duree(), position() + (d?.seekOffset || 10) / vitesse)),
      }));
      audio.addEventListener('ended', () => {
        if (!modeAudio()) return;
        notifier();
        try { audio.currentTime = 0; } catch { /* pas de position */ }
        definir('arret');
      });
      audio.addEventListener('loadedmetadata', () => {
        audio.playbackRate = vitesse;
        if (replacer !== null) {
          const p = replacer;
          replacer = null;
          if (Math.abs((audio.currentTime || 0) - p) > 1) audio.currentTime = p;
        }
        notifier();
        majSession();
      });
      for (const nom of ['timeupdate', 'durationchange', 'seeked', 'ratechange']) {
        audio.addEventListener(nom, () => {
          if (!modeAudio()) return;
          notifier();
          majSession();
        });
      }
    }
    poserSource();
    return audio;
  }

  // ---------------------------------------------------------------- commandes
  function arreter() {
    oublierEnCours();
    cible = { i: 0, offset: 0 };
    replacer = null;
    if (audio) {
      retablirVolume();
      audio.pause();
      try { audio.currentTime = 0; } catch { /* pas de position */ }
    }
    annulerParole();
    if (etat !== 'arret') definir('arret');
    else notifier();
    appliquerEnAttente();
  }
  function majMusique(s) {
    const url = s.audioMusiqueUrl ?? null;
    if ((source.audioMusiqueUrl ?? null) !== url) source.musiqueEchec = false;
    source.audioMusiqueUrl = url;
  }
  function charger(s) {
    if (source && source.cle === s.cle && source.audioUrl === s.audioUrl) {
      source.texte = s.texte;
      majMusique(s);
      return;
    }
    if (source && source.cle === s.cle && etat !== 'arret') {
      // Le fichier audio vient d'être prêt (ou a changé) pendant une lecture : on ne l'interrompt pas, le fichier servira à la suivante.
      source.texte = s.texte;
      source.audioEnAttente = s.audioUrl ?? null;
      majMusique(s);
      return;
    }
    arreter();
    source = s;
    plan = null;
    cacheEch = null;
    cible = { i: 0, offset: 0 };
    notifier();
  }
  function ecouter() {
    if (!source) return;
    if (modeAudio()) {
      const a = elementAudio();
      a.playbackRate = vitesse;
      surSession((s) => s.metadonnees(source.cle));
      if (enSortie) { // reprise avant la fin du fondu : le son n'a pas été coupé
        definir('lecture');
        fondre(1);
        return;
      }
      const reprise = volumeReglable && etat === 'pause';
      if (reprise) a.volume = 0;
      // play() est appelé tout de suite : sur iOS il doit partir du geste de l'utilisateur.
      const url = a.getAttribute('src');
      Promise.resolve(a.play()).catch((e) => {
        if (a.getAttribute('src') !== url) return; // le fichier a déjà été remplacé (voix seule)
        if (e?.name === 'AbortError') return; // interrompu par une pause ou un changement de source
        if (e?.name === 'NotAllowedError') return avertir('Lecture refusée par le navigateur : touche « Écouter » de nouveau.');
        surErreurAudio(true);
      });
      if (reprise) fondre(1);
      return;
    }
    if (!synthese()) return avertir("La lecture à voix haute n'est pas disponible sur cet appareil.");
    if (etat === 'lecture') return;
    if (!morceaux().length) return;
    demarrer(cible.i, cible.offset); // pause comprise : on repart de la position mémorisée, jamais resume()
  }
  function pause() {
    if (modeAudio()) {
      if (!audio) return;
      if (etat !== 'lecture' || !volumeReglable) return audio.pause();
      definir('pause'); // le bouton réagit tout de suite
      fondre(0, () => audio.pause());
      enSortie = true;
      return;
    }
    if (etat !== 'lecture') return;
    cible = positionCourante() || cible;
    oublierEnCours();
    annulerParole();
    definir('pause');
  }
  function allerA(secondes) {
    if (!source) return;
    const s = Number(secondes);
    if (!Number.isFinite(s)) return;
    if (modeAudio()) {
      const a = elementAudio();
      replacer = null;
      let cibleAudio = Math.max(0, s * vitesse);
      if (Number.isFinite(a.duration)) cibleAudio = Math.min(cibleAudio, a.duration);
      try { a.currentTime = cibleAudio; } catch { /* pas encore de métadonnées */ }
      notifier();
      return;
    }
    const m = morceaux();
    if (!m.length) return;
    const p = secondesVersPosition(ech(), m, s);
    posAff = null;
    fini = false;
    if (etat === 'lecture') demarrer(p.i, p.offset);
    else {
      cible = p; // en pause : « Reprendre » repart d'ici ; à l'arrêt : point de départ d'« Écouter »
      notifier();
    }
  }
  function reglerVitesse(v) {
    const nv = normaliserVitesse(v);
    if (nv === vitesse) return;
    const reprise = !modeAudio() && etat === 'lecture' ? positionCourante() : null;
    vitesse = nv;
    ecrire(CLE_VITESSE, String(nv));
    if (audio) {
      audio.playbackRate = nv;
      audio.defaultPlaybackRate = nv;
    }
    if (reprise) demarrer(reprise.i, reprise.offset); // reprend tout de suite à la position actuelle
    else posAff = null;
    notifier();
  }

  return {
    charger,
    ecouter,
    pause,
    arreter,
    basculer: () => (etat === 'lecture' ? pause() : ecouter()),
    allerA,
    position,
    duree,
    estimerDuree,
    reglerVitesse,
    reglerMusique,
    get musique() {
      return musique;
    },
    get vitesse() {
      return vitesse;
    },
    get etat() {
      return etat;
    },
    get cle() {
      return source?.cle;
    },
    abonner(f) {
      abonnes.add(f);
      return () => abonnes.delete(f);
    },
    abonnerProgres(f) {
      abonnesProgres.add(f);
      majMinuteur();
      return () => {
        abonnesProgres.delete(f);
        majMinuteur();
      };
    },
  };
}
