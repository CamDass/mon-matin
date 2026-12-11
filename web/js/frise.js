// Frise du jour : calcul pur (aucun DOM), tout en minutes depuis minuit.
// Fenêtre glissante : le curseur reste visible et on voit ce qui arrive.
// Seuls cours, travail et événements ('evt') sont dessinés ; tout le reste est un « gap » continu.

const MIN_FENETRE = 6 * 60;
const MAX_FENETRE = 12 * 60;
const MAX_FENETRE_SOIR = 18 * 60;
const MINUIT = 1440;
const POS_CURSEUR = 0.75;
const POS_CURSEUR_VIDE = 0.25;
const PASSE_PISTE = 6 * 60;
const FUTUR_PISTE = 36 * 60;
const DUREE_EVT_DEFAUT = 60;

const borner = (x, a, b) => Math.min(b, Math.max(a, x));
const estEvt = (type) => type === 'evt' || type === 'evenement';

// Occupations valides (fin > début), triées. Un événement sans fin dure 60 min.
function nettoyer(occupations) {
  return occupations
    .map((p) => {
      const evt = estEvt(p.type);
      const fin = Number.isFinite(p.fin) ? p.fin : evt && Number.isFinite(p.debut) ? p.debut + DUREE_EVT_DEFAUT : NaN;
      return { ...p, type: evt ? 'evt' : p.type, fin };
    })
    .filter((p) => Number.isFinite(p.debut) && Number.isFinite(p.fin) && p.fin > p.debut)
    .sort((x, y) => x.debut - y.debut);
}

// Fenêtre de base, puis glissement quand le curseur dépasse 75 % de la fenêtre (calée sur minuit).
function fenetreGlissante(occ, maintenant) {
  const jourDebut = occ[0].debut;
  const jourFin = Math.max(...occ.map((p) => p.fin));
  const L = borner(jourFin - jourDebut, MIN_FENETRE, MAX_FENETRE);
  let debut = jourDebut;
  if (maintenant != null && maintenant > jourDebut + POS_CURSEUR * L) debut = maintenant - POS_CURSEUR * L;
  let fin = debut + L;
  if (fin > MINUIT) {
    fin = MINUIT;
    debut = fin - L;
  }
  return { debut, fin, L };
}

// Fenêtre initiale de la piste : le curseur est toujours dans la fenêtre, qui peut dépasser minuit.
function fenetrePiste(occ, brut, maintenant) {
  if (maintenant == null) return fenetreGlissante(occ, null);
  if (occ.some((p) => p.fin > maintenant)) {
    const jourDebut = occ[0].debut;
    const jourFin = Math.max(...occ.map((p) => p.fin));
    const L = borner(jourFin - jourDebut, MIN_FENETRE, MAX_FENETRE);
    let debut = jourDebut;
    if (maintenant > jourDebut + POS_CURSEUR * L) debut = maintenant - POS_CURSEUR * L;
    else if (maintenant < jourDebut) debut = maintenant - (jourDebut - maintenant <= L / 2 ? POS_CURSEUR_VIDE : 0.08) * L;
    debut = Math.max(0, debut);
    return { debut, fin: debut + L, L };
  }
  // Plus rien aujourd'hui (ou jour vide) : on regarde devant, jusqu'au prochain bloc si possible.
  const suivants = brut.filter((p) => p.a > maintenant).map((p) => p.a);
  const L = suivants.length ? borner((Math.min(...suivants) - maintenant) / 0.6, MAX_FENETRE, MAX_FENETRE_SOIR) : MAX_FENETRE;
  const debut = Math.max(0, maintenant - POS_CURSEUR_VIDE * L);
  return { debut, fin: debut + L, L };
}

// Découpe sur [debut, fin] : chaque minute appartient à un seul bloc ou au « gap » (temps sans rien, continu).
// Un événement passe au-dessus d'un cours/travail (qui reprend après) ; sinon le premier commencé garde la place.
// brut : [{ type, a, b, titre, lieu }] ; reel_a / reel_b : bornes avant découpe (pour l'affichage).
function decouper(brut, debut, fin) {
  const blocs = brut.map((p) => ({ ...p, reel_a: p.a, reel_b: p.b })).filter((p) => p.b > debut && p.a < fin);
  const bornes = new Set([debut, fin]);
  for (const p of blocs) {
    if (p.a > debut && p.a < fin) bornes.add(p.a);
    if (p.b > debut && p.b < fin) bornes.add(p.b);
  }
  const points = [...bornes].sort((x, y) => x - y);
  const rang = (p) => (p.type === 'evt' ? 0 : 1);

  // Bornes réelles d'un trou : entre les vrais blocs qui l'entourent, sinon le bord arrondi.
  const trou = (a, b) => {
    const avant = brut.filter((p) => p.b <= a).map((p) => p.b);
    const apres = brut.filter((p) => p.a >= b).map((p) => p.a);
    return { reel_a: avant.length ? Math.max(...avant) : Math.round(a), reel_b: apres.length ? Math.min(...apres) : Math.round(b) };
  };

  const tranches = [];
  for (let i = 0; i < points.length - 1; i++) {
    const x = points[i];
    const y = points[i + 1];
    const actif = blocs.filter((p) => p.a <= x && p.b >= y).sort((p, q) => rang(p) - rang(q) || p.a - q.a)[0] || null;
    const dernier = tranches.at(-1);
    if (dernier && dernier.src === actif) dernier.b = y;
    else tranches.push({ src: actif, a: x, b: y });
  }
  return tranches.map(({ src, a, b }) => src
    ? { type: src.type, duree: b - a, a, b, reel_a: src.reel_a, reel_b: src.reel_b, titre: src.titre ?? null, lieu: src.lieu ?? null }
    : { type: 'gap', duree: b - a, a, b, ...trou(a, b), titre: null, lieu: null });
}

const enBlocs = (occ, decalage = 0) => occ.map((p) => ({
  type: p.type, a: p.debut + decalage, b: p.fin + decalage, titre: p.titre || null, lieu: p.lieu || null,
}));

// occupations : [{ type, debut, fin, titre?, lieu? }] ; maintenant : minutes ou null.
// Retourne { debut, fin, segments:[{type, duree, a, b, reel_a, reel_b, titre, lieu}], curseur: pct|null, milieu: minutes|null }, ou null sans engagement.
export function calculerFrise({ occupations = [], maintenant = null }) {
  const occ = nettoyer(occupations);
  if (!occ.length) return null;
  const { debut, fin, L } = fenetreGlissante(occ, maintenant);
  const segments = decouper(enBlocs(occ), debut, fin);

  const pos = (m) => ((m - debut) / L) * 100;
  const curseur = maintenant != null && maintenant >= debut && maintenant <= fin ? pos(maintenant) : null;
  const prochain = occ.find((p) => p.debut > (maintenant ?? -1) && p.debut > debut && p.debut < fin);
  const milieu = prochain && pos(prochain.debut) > 18 && pos(prochain.debut) < 82 ? prochain.debut : null;

  return { debut, fin, segments, curseur, milieu };
}

// Piste défilante : de maintenant − 6 h à maintenant + 36 h (bornée à 00:00 aujourd'hui),
// en minutes absolues (demain = +1440, après-demain = +2880). La fenêtre visible (initiale) contient toujours le curseur
// et, s'il ne reste rien aujourd'hui, montre ce qui vient (elle peut dépasser minuit).
// jours : [{ occupations }, …] (aujourd'hui, demain, après-demain…).
// Retourne { debut, fin, fenetre:{debut,fin}, segments, curseur: pct de la piste|null, graduations:[minutes], minuits:[minutes] }.
// Null seulement si maintenant est inconnu et qu'aujourd'hui est vide.
export function calculerPiste({ jours = [], maintenant = null }) {
  const occ = nettoyer(jours[0]?.occupations || []);
  if (maintenant == null && !occ.length) return null;
  const brut = jours.flatMap((j, i) => enBlocs(nettoyer(j?.occupations || []), i * MINUIT));
  const fen = fenetrePiste(occ, brut, maintenant);
  const fenetre = { debut: fen.debut, fin: fen.fin };

  // La piste contient toujours la fenêtre visible.
  let debut = fenetre.debut;
  let fin = fenetre.fin;
  if (maintenant != null) {
    debut = Math.min(debut, Math.max(0, maintenant - PASSE_PISTE));
    fin = Math.max(fin, maintenant + FUTUR_PISTE);
  }

  const segments = decouper(brut, debut, fin);

  const pas = fen.L <= MIN_FENETRE ? 60 : 120;
  const graduations = [];
  for (let m = Math.ceil(debut / pas) * pas; m <= fin; m += pas) graduations.push(m);

  const curseur = maintenant != null && maintenant >= debut && maintenant <= fin ? ((maintenant - debut) / (fin - debut)) * 100 : null;
  const minuits = [];
  for (let m = MINUIT; m < fin; m += MINUIT) if (m > debut) minuits.push(m);
  return { debut, fin, fenetre, segments, curseur, graduations, minuits };
}
