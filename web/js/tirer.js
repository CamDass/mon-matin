// « Tirer vers le bas pour actualiser » (tactile) : le contenu descend et dévoile l'emblème ; le soleil sort de
// l'horizon, on maintient le temps que les cinq rayons poussent, ça rebondit et se bloque, puis on relâche.
// Trois parties : la logique du geste (sans DOM, testée par server/test/tirer.test.js), le visuel, le branchement.

export const REGLAGES = {
  SEUIL: 96, // déplacement du contenu (px) pour entrer en maintien
  MARGE: 4, // hystérésis autour du seuil
  ELASTIQUE: 220, // asymptote de la résistance
  POSE: 100, // position d'attente pendant l'actualisation
  GLISSE: 8, // px de mouvement avant de juger la direction
  ANNULER: 40, // remontée du doigt qui annule une validation
  CHARGE: 650, // maintien (ms) : les rayons servent de jauge
  RETRAIT: 170,
  ATTENTE_MIN: 900,
  ATTENTE_MAX: 8000, // sans réponse au-delà : « Hors ligne »
  A_JOUR: 700,
  HORS_LIGNE: 1100,
};
const { SEUIL, MARGE, ELASTIQUE, POSE, GLISSE, ANNULER, CHARGE, RETRAIT, ATTENTE_MIN, ATTENTE_MAX, A_JOUR, HORS_LIGNE } = REGLAGES;

// ---------------------------------------------------------------- Courbes
const borne = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const sortie = (k) => 1 - (1 - k) ** 3;
const doux = (k) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2);
const pousse = (k) => 1 + 2.7 * (k - 1) ** 3 + 1.7 * (k - 1) ** 2; // léger dépassement
function bezier(x1, y1, x2, y2) {
  const f = (a, b, t) => 3 * a * (1 - t) ** 2 * t + 3 * b * (1 - t) * t * t + t ** 3;
  return (k) => {
    if (k <= 0) return 0;
    if (k >= 1) return 1;
    let bas = 0;
    let haut = 1;
    let t = k;
    for (let i = 0; i < 22; i++) {
      t = (bas + haut) / 2;
      if (f(x1, x2, t) < k) bas = t;
      else haut = t;
    }
    return f(y1, y2, t);
  };
}
const FEUILLE = bezier(0.32, 0.72, 0, 1);

// ---------------------------------------------------------------- Logique du geste
// Résistance élastique : 1:1 au départ, puis de plus en plus ferme.
const resister = (course) => (course <= 0 ? 0 : ELASTIQUE * (1 - Math.exp(-course / ELASTIQUE)));
const inverser = (y) => -ELASTIQUE * Math.log(1 - borne(y, 0, ELASTIQUE - 1) / ELASTIQUE);
const soleilLie = (y) => borne((y / SEUIL - 0.15) / 0.85);

/** Que faire d'un doigt qui a bougé de (dx, dy) depuis son contact ? 'attendre', 'tirer' ou 'laisser' (au navigateur). */
export function juger(dx, dy) {
  if (Math.hypot(dx, dy) <= GLISSE) return 'attendre';
  return dy > Math.abs(dx) ? 'tirer' : 'laisser';
}

/**
 * États : repos → tirage ⇄ maintien → arme → actu → ajour | horsligne → fin → repos (sinon : retour → repos).
 * L'horloge n'avance que par `avancer(ms)` ; `tac` est appelé à la validation puis au relâcher validé.
 */
export function creerTirage({ tac = () => {}, sobre = () => false } = {}) {
  let etat = 'repos';
  let depuis = 0; // date d'entrée dans l'état
  let horloge = 0;
  let y = 0;
  let charge = 0; // 0 → 1 : les rayons
  let onde = 0; // 0 → 1 : lumière et vaguelettes pendant l'attente
  let lever = 0; // 0 → 1 : le soleil
  let ecartSoleil = 0;
  let saut = 0; // écart à résorber après une annulation
  let yBloque = 0;
  let doigt = null; // { y0, y, bas }
  let trajetY = null;
  let trajetSoleil = null;
  let doitRepasser = false; // repasser sous le seuil avant de pouvoir déclencher de nouveau
  let resultat = null;
  let tValide = -1e9;
  let tActu = 0;

  const passer = (nouveau) => {
    if (etat !== nouveau) {
      etat = nouveau;
      depuis = horloge;
    }
  };
  const trajet = (de, a, duree, courbe, delai = 0) => ({ de, a, duree, courbe, debut: horloge + delai });
  const lire = (t) => {
    const k = borne((horloge - t.debut) / t.duree);
    return { v: t.de + (t.a - t.de) * t.courbe(k), fini: k >= 1 };
  };
  const libre = () => !doigt && (etat === 'repos' || etat === 'retour' || etat === 'fin');

  /** Début du tirage, ou rattrapage d'un retour en cours (sans saut). */
  function engager(py) {
    if (!libre()) return false;
    const reprise = etat !== 'repos';
    doitRepasser = etat === 'fin';
    if (!reprise) {
      y = 0;
      charge = 0;
    }
    doigt = { y: py, y0: py - inverser(y), bas: py };
    trajetY = trajetSoleil = null;
    saut = 0;
    ecartSoleil = reprise ? lever - soleilLie(y) : 0;
    passer('tirage');
    return true;
  }

  function deplacer(py) {
    if (!doigt) return;
    doigt.y = py;
    doigt.bas = Math.max(doigt.bas, py);
  }

  function desarmer() {
    // Repart sous le seuil, sans saut visible : l'écart se résorbe en quelques images.
    const course = Math.max(0, Math.min(inverser(yBloque), inverser(SEUIL)) - ANNULER);
    doigt.y0 = doigt.y - course;
    saut = yBloque - resister(course);
    passer('tirage');
  }

  function suivre(dt) {
    if (!doigt) return;
    if (etat === 'arme') {
      if (doigt.bas - doigt.y <= ANNULER) return; // bloqué : seule une vraie remontée compte
      desarmer();
    }
    saut *= Math.exp(-dt / 55);
    if (Math.abs(saut) < 0.3) saut = 0;
    const base = resister(doigt.y - doigt.y0);
    y = base + saut;
    if (base < SEUIL - MARGE) doitRepasser = false;
    const tendu = !doitRepasser && base >= (etat === 'maintien' ? SEUIL - MARGE : SEUIL);
    passer(tendu ? 'maintien' : 'tirage');
  }

  function valider() {
    passer('arme');
    yBloque = y;
    saut = 0;
    doigt.bas = doigt.y;
    tValide = horloge;
    tac();
  }

  function revenir() {
    passer('retour');
    saut = 0;
    trajetY = trajet(y, 0, sobre() ? 150 : 220, sortie);
  }

  /** Fin du geste. Renvoie true quand il faut actualiser. */
  function lacher() {
    if (!doigt) return false;
    suivre(0);
    doigt = null;
    if (etat !== 'arme') {
      revenir();
      return false;
    }
    tac();
    passer('actu');
    tActu = horloge;
    resultat = null;
    trajetY = trajet(y, POSE, sobre() ? 150 : 340, FEUILLE);
    return true;
  }

  /** Geste interrompu (second doigt, système, horizontal) : jamais d'actualisation. */
  function abandonner() {
    if (!doigt) return;
    doigt = null;
    revenir();
  }

  function terminer(reussi) {
    if (etat === 'actu') resultat = reussi ? 'ajour' : 'horsligne';
  }

  function avancer(dt) {
    horloge += dt;
    suivre(dt);
    if (trajetY) {
      const t = lire(trajetY);
      y = t.v;
      if (t.fini) trajetY = null;
    }

    if (etat === 'maintien') {
      charge = Math.min(1, charge + dt / CHARGE); // linéaire : c'est une jauge
      if (charge >= 1) valider();
    } else if (['tirage', 'retour', 'horsligne', 'fin'].includes(etat)) {
      charge = Math.max(0, charge - dt / RETRAIT);
    }

    const ecoule = horloge - depuis;
    if (etat === 'actu' && resultat && ecoule >= ATTENTE_MIN) {
      passer(resultat);
    } else if ((etat === 'ajour' && ecoule >= A_JOUR) || (etat === 'horsligne' && ecoule >= HORS_LIGNE)) {
      passer('fin'); // rayons repliés, soleil couché, puis remontée
      const s = sobre();
      trajetSoleil = trajet(1, 0, s ? 150 : 320, doux, s ? 0 : 80);
      trajetY = trajet(y, 0, s ? 150 : 450, FEUILLE, s ? 100 : 200);
    }

    onde += ((etat === 'actu' && !sobre() ? 1 : 0) - onde) * (1 - Math.exp(-dt / 110));
    if (onde < 0.004 && etat !== 'actu') onde = 0;
    ecartSoleil *= Math.exp(-dt / 70);
    if (Math.abs(ecartSoleil) < 0.004) ecartSoleil = 0;

    if ((etat === 'retour' || etat === 'fin') && !trajetY && charge === 0) {
      passer('repos');
      y = 0;
      ecartSoleil = 0;
      trajetSoleil = null;
      doitRepasser = false;
    }

    const debout = ['arme', 'actu', 'ajour', 'horsligne'].includes(etat);
    lever = trajetSoleil ? Math.min(lire(trajetSoleil).v, soleilLie(y)) : debout ? 1 : borne(soleilLie(y) + ecartSoleil);
  }

  return {
    get etat() { return etat; },
    get actif() { return !!doigt; },
    get libre() { return libre(); },
    engager, deplacer, lacher, abandonner, terminer, avancer,
    vue: () => ({ etat, y, charge, onde, lever, depuisActu: horloge - tActu, temps: horloge, depuisValidation: horloge - tValide }),
  };
}

// ---------------------------------------------------------------- Visuel
const SVG = 'http://www.w3.org/2000/svg';
const LIBELLES = { tirage: 'Tire encore', maintien: 'Maintiens…', arme: 'Lâche pour actualiser', actu: 'Actualisation…', ajour: 'À jour', horsligne: 'Hors ligne' };
// Rayons de gauche à droite : tracé, puis le pied d'où ils poussent.
const RAYONS = [
  ['M9.3 21.5 4.9 19', '9.3px 21.5px'],
  ['M15.5 15.3 13 10.9', '15.5px 15.3px'],
  ['M24 13V8', '24px 13px'],
  ['M32.5 15.3l2.5-4.4', '32.5px 15.3px'],
  ['M38.7 21.5l4.4-2.5', '38.7px 21.5px'],
];
const BLOCS = '.carte, .acc-blk, .acc-list'; // ce que la vague de lumière parcourt

function creer(ns, nom, attrs = {}, ...enfants) {
  const el = ns ? document.createElementNS(ns, nom) : document.createElement(nom);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...enfants);
  return el;
}

function creerEmbleme() {
  const trait = (d, couleur, extra = {}) => creer(SVG, 'path', { d, stroke: couleur, ...extra });
  const soleil = creer(SVG, 'path', { d: 'M10 30a14 14 0 0 1 28 0z', fill: '#f6b74a' });
  const eclats = RAYONS.map(([d]) => trait(d, '#fff5da', { opacity: 0 }));
  const rayons = RAYONS.map(([d, pied], i) => creer(SVG, 'g', { style: `transform-origin: ${pied}` }, trait(d, '#f6b74a'), eclats[i]));
  const barres = ['M8 35.5h32', 'M15 41h18'].map((d) => trait(d, '#f6f4ef', { class: 'tirer-barre' }));
  const logo = creer(SVG, 'svg', { class: 'tirer-logo', viewBox: '0 0 48 48', width: 72, height: 72 },
    creer(SVG, 'clipPath', { id: 'tirer-horizon' }, creer(SVG, 'rect', { width: 48, height: 30 })),
    creer(SVG, 'g', { 'clip-path': 'url(#tirer-horizon)' }, soleil),
    creer(SVG, 'g', { fill: 'none', 'stroke-width': 2.4, 'stroke-linecap': 'round' }, ...rayons, ...barres));
  return { logo, soleil, rayons, eclats, barres };
}

/** montrer(vue, sobre) pendant le geste, ranger() au repos (rend `.appli` intacte), vague() quand tout est à jour. */
function creerIndicateur() {
  const appli = document.querySelector('.appli');
  const { logo, soleil, rayons, eclats, barres } = creerEmbleme();
  const faces = [creer(null, 'span'), creer(null, 'span')];
  const bloc = creer(null, 'div', { class: 'tirer-bloc' }, logo, creer(null, 'div', { class: 'tirer-libelle' }, ...faces));
  const zone = creer(null, 'div', { class: 'tirer', 'aria-hidden': 'true' }, bloc);
  const annonce = creer(null, 'p', { class: 'sr', role: 'status' });
  zone.hidden = true;
  document.body.append(zone, annonce);
  let texte = '';
  let face = 0;

  function ecrire(voulu) {
    if (voulu === texte) return;
    texte = annonce.textContent = voulu;
    face ^= 1;
    faces[face].textContent = voulu;
    faces[face].classList.add('vu');
    faces[face ^ 1].classList.remove('vu');
  }

  function montrer(v, sobre) {
    zone.hidden = false;
    appli.classList.add('tirer-dessous');
    const tv = v.depuisValidation;

    // Le contenu (avec un « cran » au verrouillage) et l'emblème, centré dans l'espace ouvert.
    const cran = !sobre && v.etat === 'arme' && tv < 300 ? 8 * Math.exp(-tv / 75) * Math.sin(tv / 28) : 0;
    appli.style.transform = v.y + cran > 0.05 ? `translate3d(0, ${(v.y + cran).toFixed(2)}px, 0)` : '';
    bloc.style.transform = `translate3d(0, ${((v.y - SEUIL) / 2).toFixed(2)}px, 0)`;
    bloc.style.opacity = borne((v.y - 4) / 28).toFixed(3);
    soleil.style.transform = `translate(0px, ${((1 - v.lever) * 14.6).toFixed(2)}px)`;

    // Barres : étirement depuis le centre, puis ondulation.
    const w = (v.temps * Math.PI * 2) / 1100;
    barres.forEach((barre, i) => {
      const k = borne((v.y / SEUIL - i * 0.06) / 0.24);
      const phase = w - i * 1.9;
      const echelle = k * (1 + v.onde * 0.08 * Math.sin(phase + 1.3));
      barre.style.transform = `translate(0px, ${(v.onde * 0.8 * Math.sin(phase)).toFixed(3)}px) scaleX(${echelle.toFixed(3)})`;
      barre.style.opacity = borne(k * 3).toFixed(3);
    });

    // Rayons : un par un (jauge), puis une lumière qui les parcourt.
    const passage = ((v.depuisActu % 950) / 950) * 7.4 - 1.7;
    rayons.forEach((rayon, i) => {
      const k = borne(v.charge * 5 - i);
      const lum = borne(1 - Math.abs(passage - i) / 1.5);
      const taille = sobre ? (k > 0 ? 1 : 0) : Math.max(0, pousse(k)) * (1 + 0.12 * v.onde * lum);
      rayon.style.transform = `scale(${taille.toFixed(3)})`;
      rayon.style.opacity = (sobre ? k : borne(k * 3) * (1 - 0.62 * v.onde * (1 - lum))).toFixed(3);
      eclats[i].style.opacity = (v.onde * lum).toFixed(3);
    });

    // Rebond à ressort, une fois, à la validation.
    const rebond = !sobre && tv < 480 ? 0.27 * Math.exp(-tv / 110) * Math.sin((tv * Math.PI * 2) / 300) : 0;
    logo.style.transform = rebond ? `translate3d(0, ${(-rebond * 14).toFixed(2)}px, 0) scale(${(1 + rebond).toFixed(4)})` : '';

    if (LIBELLES[v.etat]) ecrire(LIBELLES[v.etat]);
    zone.classList.toggle('fort', v.etat === 'arme' || v.etat === 'ajour');
    zone.classList.toggle('hors', v.etat === 'horsligne');
  }

  function ranger() {
    zone.hidden = true;
    appli.style.transform = '';
    appli.classList.remove('tirer-dessous');
    texte = annonce.textContent = '';
    for (const f of faces) f.classList.remove('vu');
  }

  function vague() {
    const visibles = [...document.querySelectorAll(`#contenu :is(${BLOCS})`)].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.bottom > 0 && r.top < window.innerHeight && !el.parentElement.closest(BLOCS);
    });
    visibles.forEach((el, i) => {
      el.style.setProperty('--retard', `${i * 45}ms`);
      el.classList.add('tirer-vague');
      setTimeout(() => {
        el.classList.remove('tirer-vague');
        el.style.removeProperty('--retard');
      }, 750 + i * 45);
    });
  }

  return { montrer, ranger, vague };
}

// ---------------------------------------------------------------- Branchement
function vibrer() {
  if (navigator.vibrate) {
    navigator.vibrate(15);
    return;
  }
  // iPhone : pas de navigator.vibrate ; basculer un interrupteur caché donne un retour haptique.
  const label = creer(null, 'label', { 'aria-hidden': 'true' }, creer(null, 'input', { type: 'checkbox', switch: '' }));
  label.hidden = true;
  document.head.append(label);
  label.click();
  label.remove();
}

// Ni dans une saisie ou une fenêtre, ni dans une zone déjà défilée.
function departLibre(cible) {
  if (!(cible instanceof Element) || cible.closest('dialog, input, textarea, select')) return false;
  for (let el = cible; el; el = el.parentElement) if (el.scrollTop > 0) return false;
  return true;
}

/** `actualiser` renvoie une promesse, rejetée en cas d'échec ; `autorise` dit si la page accepte le geste. */
export function installerTirer({ actualiser, autorise }) {
  const indicateur = creerIndicateur();
  const reduit = window.matchMedia('(prefers-reduced-motion: reduce)');
  const tirage = creerTirage({ tac: vibrer, sobre: () => reduit.matches });
  let geste = null; // le doigt suivi : { id, cible, x, y, tire }
  let image = 0;
  let avant = null;
  let etatPeint = 'repos';

  function trame(ts) {
    image = 0;
    tirage.avancer(avant === null ? 16 : borne(ts - avant, 0, 50));
    avant = ts;
    const vue = tirage.vue();
    if (vue.etat === 'repos') indicateur.ranger();
    else indicateur.montrer(vue, reduit.matches);
    if (vue.etat === 'ajour' && etatPeint !== 'ajour') indicateur.vague();
    etatPeint = vue.etat;
    if (vue.etat === 'repos') avant = null;
    else demander();
  }
  function demander() {
    image ||= requestAnimationFrame(trame);
  }

  // Oublie le doigt, sans rien décider.
  function oublier() {
    if (!geste) return;
    geste.cible.removeEventListener('touchmove', surCible);
    geste.cible.removeEventListener('touchend', finir);
    geste.cible.removeEventListener('touchcancel', abandonner);
    geste = null;
  }
  function abandonner() {
    oublier();
    if (!tirage.actif) return;
    tirage.abandonner();
    demander();
  }

  function commencer(e) {
    if (geste) abandonner(); // second doigt
    if (!tirage.libre || e.touches.length !== 1 || window.scrollY > 0 || !autorise() || !departLibre(e.target)) return;
    const t = e.touches[0];
    geste = { id: t.identifier, cible: e.target, x: t.clientX, y: t.clientY, tire: false };
    // Si la page se redessine pendant le geste, la cible quitte le document et ses événements n'y remontent
    // plus : la suite s'écoute donc aussi sur elle.
    geste.cible.addEventListener('touchmove', surCible, { passive: false });
    geste.cible.addEventListener('touchend', finir);
    geste.cible.addEventListener('touchcancel', abandonner);
    // Contenu encore en train de remonter : le doigt le rattrape dès le contact.
    if (tirage.etat !== 'repos') {
      tirage.engager(t.clientY);
      demander();
    }
  }

  function bouger(e) {
    if (!geste) return;
    const t = [...e.touches].find((x) => x.identifier === geste.id);
    if (e.touches.length !== 1 || !t) return abandonner();
    if (!geste.tire) {
      const dx = t.clientX - geste.x;
      const dy = t.clientY - geste.y;
      const avis = juger(dx, dy);
      if (avis === 'attendre') {
        // Franchement vers le bas : réservé tout de suite, avant que le navigateur ne défile.
        if ((tirage.actif || dy > 2 * Math.abs(dx)) && e.cancelable) e.preventDefault();
        tirage.deplacer(t.clientY);
        return;
      }
      // Pas surtout vers le bas (frise, défilement) : on laisse faire le navigateur.
      if (avis === 'laisser' || window.scrollY > 0 || !e.cancelable) return abandonner();
      geste.tire = true;
      if (!tirage.actif) tirage.engager(t.clientY);
    }
    if (e.cancelable) e.preventDefault();
    tirage.deplacer(t.clientY);
    demander();
  }
  function surCible(e) {
    if (!e.target.isConnected) bouger(e); // sinon l'écouteur du document s'en charge
  }

  async function lancer() {
    let reussi = true;
    let minuteur;
    const tropLong = new Promise((_, refus) => {
      minuteur = setTimeout(refus, ATTENTE_MAX);
    });
    try {
      await Promise.race([actualiser(), tropLong]);
    } catch {
      reussi = false;
    } finally {
      clearTimeout(minuteur);
    }
    // Le bandeau hors ligne suit chaque lecture (api.js) : s'il est là, rien n'est « à jour ».
    tirage.terminer(reussi && document.getElementById('hors-ligne')?.hidden !== false);
    demander();
  }

  function finir(e) {
    if (!geste || ![...e.changedTouches].some((t) => t.identifier === geste.id)) return;
    oublier();
    if (tirage.lacher()) lancer();
    demander();
  }

  document.addEventListener('touchstart', commencer, { passive: true });
  document.addEventListener('touchmove', bouger, { passive: false });
  document.addEventListener('visibilitychange', () => document.hidden && abandonner());
}
