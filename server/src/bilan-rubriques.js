// Découpage d'un bilan lu dans Notion en rubriques lisibles, SANS réécrire le texte (module pur, calcul à la lecture).
//   decouperBilan({ texte, sujets, annonces, annee }) → { texteLu, rubriques, venir }
// Trois cas :
//   - balises   : lignes « §§ METEO » (rubrique) et « § Titre » (sujet), jamais lues à voix haute ;
//   - sans balise : la rubrique de chaque paragraphe est devinée d'après son début ;
//   - sans texte  : une rubrique par sujet, découpée en puces.
// Les paragraphes du texte ne sont jamais modifiés ni coupés (seule une amorce redondante peut être retirée de l'affichage).

/** Minuscules, sans accents, apostrophes droites, espaces simples. */
export const norm = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').replace(/œ/g, 'oe')
  .toLowerCase().replace(/[’‘]/g, "'").replace(/[  ]/g, ' ').replace(/\s+/g, ' ').trim();

const majuscule = (s) => (s ? s.charAt(0).toLocaleUpperCase('fr') + s.slice(1) : s);

const RUBRIQUES = [
  { id: 'meteo', titre: 'Météo', noms: ['meteo'] },
  { id: 'journee', titre: 'Ma journée', noms: ['journee', 'ma journee', 'ta journee', 'emploi du temps', 'planning', 'agenda'] },
  { id: 'objectifs', titre: 'Objectifs', noms: ['objectifs', 'objectif'] },
  { id: 'monde', titre: 'Monde', noms: ['monde'] },
  { id: 'france', titre: 'France', noms: ['france'] },
  { id: 'informatique', titre: 'Informatique', noms: ['informatique', 'tech', 'numerique'] },
  { id: 'courrier', titre: 'Courrier', noms: ['courrier', 'courrier du jour', 'mails', 'mail', 'gmail'] },
  { id: 'fait', titre: 'Fait du jour', noms: ['fait', 'fait du jour', 'le fait du jour'] },
  { id: 'mot', titre: 'Mot du jour', noms: ['mot', 'mot du jour'] },
  { id: 'pensee', titre: 'Pensée', noms: ['pensee', 'pensee du jour', 'citation'] },
];
const PAR_NOM = new Map(RUBRIQUES.flatMap((r) => r.noms.map((n) => [n, r])));
/** Ordre d'affichage ; les rubriques inconnues se placent avant le mot du jour. */
const ORDRE_AFFICHAGE = ['meteo', 'journee', 'objectifs', 'monde', 'france', 'informatique', 'courrier'];
const rangAffichage = (id) => {
  if (id === 'ouverture') return -1;
  const i = ORDRE_AFFICHAGE.indexOf(id);
  if (i >= 0) return i;
  if (id === 'fait') return 19;
  if (id === 'mot') return 20;
  if (id === 'pensee') return 21;
  return 10;
};
/** Ordre habituel dans le podcast, pour les repères faibles. */
const ORDRE_PODCAST = ['meteo', 'monde', 'france', 'informatique', 'journee', 'objectifs', 'courrier', 'fait', 'mot', 'pensee'];

/** Le texte est-il un nom de rubrique connu (« Météo », « Mot du jour »…) ? Sert aux titres Notion. */
export function estNomRubrique(texte) {
  return PAR_NOM.has(norm(texte).replace(/[\s:.]+$/, ''));
}

function rubriqueDepuisNom(nom) {
  const n = norm(nom).replace(/[\s:.]+$/, '');
  const connue = PAR_NOM.get(n);
  if (connue) return { id: connue.id, titre: connue.titre };
  return { id: `x-${n.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'autre'}`, titre: majuscule(nom.trim().replace(/[\s:.]+$/, '')) };
}

// ------------------------------------------------------------------ Construction

function constructeur() {
  const rubriques = new Map();
  const rubrique = (r) => {
    if (!rubriques.has(r.id)) rubriques.set(r.id, { id: r.id, titre: r.titre, blocs: [] });
    return rubriques.get(r.id);
  };
  return {
    rubriques,
    /** Nouveau sujet (sauf si c'est le même titre que le précédent). */
    ouvrir(r, titre) {
      const ru = rubrique(r);
      const dernier = ru.blocs.at(-1);
      if (titre && dernier && dernier.titre === titre) return;
      if (dernier && !dernier.paragraphes.length && !dernier.titre) { dernier.titre = titre || null; return; }
      ru.blocs.push({ titre: titre || null, paragraphes: [] });
    },
    /** Ajoute un paragraphe ; un titre différent du précédent ouvre un nouveau sujet. */
    ajouter(r, para, titre = null) {
      const ru = rubrique(r);
      if (titre) this.ouvrir(r, titre);
      if (!ru.blocs.length) ru.blocs.push({ titre: null, paragraphes: [] });
      ru.blocs.at(-1).paragraphes.push(para);
    },
    liste() {
      const sortie = [];
      for (const ru of rubriques.values()) {
        const blocs = ru.blocs.filter((b) => b.paragraphes.length);
        if (blocs.length) sortie.push({ ...ru, blocs });
      }
      return sortie.map((r, i) => ({ r, i })).sort((a, b) => rangAffichage(a.r.id) - rangAffichage(b.r.id) || a.i - b.i).map((x) => x.r);
    },
  };
}

// ------------------------------------------------------------------ Titres de sujets

const MOTS_VIDES = new Set(['les', 'des', 'une', 'aux', 'pour', 'dans', 'sur', 'avec', 'sans', 'par', 'est', 'que', 'qui']);
const LIBELLES_IGNORES = new Set(['rappel', 'theme', 'note', 'doute', 'contexte', 'vigilances', 'conseil', 'sources', 'source', 'citation',
  'philosophie', 'derniere', 'dernier', 'exemple', 'resultat', 'suite', 'attention', 'statut']);
const mots = (s) => norm(s).split(/[^a-z']+/).flatMap((m) => m.split("'")).filter((m) => m.length >= 3 && !MOTS_VIDES.has(m));

/** Segments d'un texte coupé sur « ; » (et retours à la ligne), hors parenthèses et guillemets. */
export function segments(texte) {
  const sortie = [];
  let courant = '';
  let parentheses = 0;
  let francais = 0;
  let droit = false;
  for (const c of String(texte)) {
    if (c === '(') parentheses++;
    else if (c === ')') parentheses = Math.max(0, parentheses - 1);
    else if (c === '«') francais++;
    else if (c === '»') francais = Math.max(0, francais - 1);
    else if (c === '"') droit = !droit;
    const dehors = !parentheses && !francais && !droit;
    if ((c === ';' || c === '\n') && dehors) {
      if (courant.trim()) sortie.push(courant.trim());
      courant = '';
    } else courant += c;
  }
  if (courant.trim()) sortie.push(courant.trim());
  return sortie;
}

/** « Ukraine : rencontre… » → { libelle: 'Ukraine', suite: 'rencontre…' } ; sinon null. */
function libelleDe(segment) {
  const m = /^([^:,;()«»"\n]{2,40}?)\s*:\s+([\s\S]+)$/.exec(segment);
  if (!m) return null;
  const libelle = m[1].trim();
  if (libelle.split(/\s+/).length > 4 || LIBELLES_IGNORES.has(norm(libelle))) return null;
  return { libelle, suite: m[2].trim() };
}

/** Libellés (avec leurs mots significatifs) des sujets d'une rubrique. */
function libellesPar(sujets) {
  const par = new Map();
  for (const s of Array.isArray(sujets) ? sujets : []) {
    if (!s || typeof s.texte !== 'string') continue;
    const id = rubriqueDepuisNom(String(s.rubrique ?? '')).id;
    for (const seg of segments(s.texte)) {
      const l = libelleDe(seg);
      if (!l) continue;
      const m = mots(l.libelle).filter((x) => /^[a-z]+$/.test(x));
      if (!m.length) continue;
      if (!par.has(id)) par.set(id, []);
      par.get(id).push({ libelle: majuscule(l.libelle), mots: m });
    }
  }
  return par;
}

/** Titre du sujet d'un paragraphe : le libellé dont les mots apparaissent le plus tôt dans ses ~120 premiers caractères. */
function titreSujet(para, libelles) {
  if (!libelles?.length) return null;
  const debut = ` ${norm(para.slice(0, 120)).replace(/[^a-z0-9]+/g, ' ')} `;
  let meilleur = null;
  for (const l of libelles) {
    const positions = l.mots.map((m) => debut.indexOf(` ${m} `));
    if (positions.some((p) => p < 0)) continue;
    const pos = Math.min(...positions);
    if (!meilleur || pos < meilleur.pos) meilleur = { pos, libelle: l.libelle };
  }
  return meilleur?.libelle ?? null;
}

// ------------------------------------------------------------------ Repères sans balise

const RE_DEGRES = /degre|ciel|couvert|pluie|soleil|temperature|nuage|brouillard|eclaircie|neige|gel\b|averse/;
const FORTS = [
  ['meteo', /^(la meteo|pour la meteo|cote meteo)\b/],
  ['monde', /^(dans le monde|cote monde|a l'international|cote international|sur la scene internationale)\b/],
  ['france', /^(en france|cote france)\b/],
  ['informatique', /^(en informatique|cote tech|en tech|cote informatique|cote numerique)\b/],
  ['journee', /^(ta|ma) journee\b/],
  ['objectifs', /^(cote )?objectifs?\b/],
  ['fait', /^(le )?fait du jour\b/],
  ['mot', /^(le )?mot du jour\b/],
  ['pensee', /^(une pensee|une citation|pour finir|cote pensee)\b/],
];

/** Rubrique devinée d'après le début d'un paragraphe. `courant` : rubrique en cours (null au début). */
function detecter(para, courant) {
  const n = norm(para.slice(0, 200));
  for (const [id, re] of FORTS) if (re.test(n)) return id;
  const rang = (id) => (id ? ORDRE_PODCAST.indexOf(id) : -1);
  // Repères faibles : seulement dans le bon ordre, pour ne jamais revenir en arrière par erreur.
  if (!courant && !/^en (france|informatique|tech)\b/.test(n) && /^(a|au|aux|en|sur|dans) [a-z' -]{2,25},/.test(n) && RE_DEGRES.test(n.slice(0, 160))) return 'meteo';
  if (rang(courant) < rang('journee') && /^aujourd'?hui\b/.test(n) && /\b(cours|travail|repos)\b/.test(n.slice(0, 100))) return 'journee';
  return null;
}

const AMORCES = {
  meteo: /^(la meteo|pour la meteo|cote meteo)$/,
  monde: /^(dans le monde|cote monde|a l'international|cote international)(, \w+ (points?|sujets?|infos?|nouvelles?))?$/,
  france: /^(en france|cote france)(, \w+ (points?|sujets?|infos?|nouvelles?))?$/,
  informatique: /^(en informatique|cote tech|en tech|cote informatique)(, \w+ (points?|sujets?|infos?|nouvelles?))?$/,
  journee: /^(ta|ma) journee$/,
  objectifs: /^(cote )?objectifs?$/,
  fait: /^(le )?fait du jour$/,
  mot: /^(le )?mot du jour$/,
};

/** Retire l'amorce redondante (phrase seule identique au titre de la rubrique). null = rien ne reste. Prudent : au doute, ne retire rien. */
function sansAmorce(para, id) {
  const re = AMORCES[id];
  if (!re) return para;
  const entier = norm(para).replace(/[\s.:!]+$/, '');
  if (re.test(entier)) return null;
  const m = /^([^.:!?\n]{1,60})([.:])\s+(?=\S)/.exec(para);
  if (!m || !re.test(norm(m[1]))) return para;
  return majuscule(para.slice(m[0].length));
}

// ------------------------------------------------------------------ Annonces

const MOIS = 'janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre';
const JOURS = 'lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche';
const RE_QUAND = new RegExp(`^(?:(?:${JOURS})\\b|\\d{1,2}(?:er)?\\b|(?:${MOIS})\\b|dans les prochains jours\\b|prochainement\\b|cette semaine\\b|semaine prochaine\\b)`);

/** « Samedi 12 décembre 2026 : travail » → { quand: 'Samedi 12 décembre', texte: 'travail' } (année en cours omise). */
export function decouperAnnonce(annonce, annee) {
  const t = String(annonce ?? '').trim();
  const i = t.indexOf(':');
  if (i > 0 && i <= 45) {
    const gauche = t.slice(0, i).trim();
    const n = norm(gauche);
    if (RE_QUAND.test(n) && (new RegExp(`\\b(?:${MOIS})\\b|prochains jours|prochainement|semaine|^(?:${JOURS})\\b`).test(n))) {
      const quand = annee ? gauche.replace(new RegExp(`\\s+${annee}$`), '') : gauche;
      return { quand, texte: t.slice(i + 1).trim() };
    }
  }
  return { quand: '', texte: t };
}

// ------------------------------------------------------------------ Texte ancien : puces

const RE_SANS_INTERET = /rien de nouveau verifie|aucune capture demandee|section vacances vide|rien a supprimer|non mentionne|page non trouvee|ignoree$|aucun changement/;

function rubriquesDepuisSujets(sujets) {
  const c = constructeur();
  const parRubrique = new Map();
  for (const s of Array.isArray(sujets) ? sujets : []) {
    if (!s || typeof s.texte !== 'string' || !s.texte.trim()) continue;
    const r = rubriqueDepuisNom(String(s.rubrique ?? 'Autre'));
    const ref = r.id === 'x-autre' ? { id: 'autres', titre: 'Autres' } : r;
    if (!parRubrique.has(ref.id)) parRubrique.set(ref.id, { ref, puces: [] });
    parRubrique.get(ref.id).puces.push(...segments(s.texte));
  }
  for (const { ref, puces } of parRubrique.values()) {
    const sansInteret = (p) => {
      const n = norm(libelleDe(p)?.suite ?? p);
      return n.length <= 45 && RE_SANS_INTERET.test(n);
    };
    const utiles = puces.filter((p) => !sansInteret(p));
    for (const p of utiles.length ? utiles : puces) {
      const l = libelleDe(p);
      if (l) c.ouvrir(ref, majuscule(l.libelle)), c.ajouter(ref, l.suite);
      else {
        // Puces sans libellé consécutives : un même bloc.
        const ru = c.rubriques.get(ref.id);
        if (!ru?.blocs.length || ru.blocs.at(-1).titre) c.ouvrir(ref, null);
        c.ajouter(ref, p);
      }
    }
  }
  return c.liste().map((r) => ({ ...r, puces: true }));
}

// ------------------------------------------------------------------ Découpage principal

const RE_BALISE_RUBRIQUE = /^\s*§§\s*(.+?)\s*$/;
const RE_BALISE_SUJET = /^\s*§(?!§)\s*(.+?)\s*$/;
const estBalise = (ligne) => RE_BALISE_RUBRIQUE.test(ligne) || RE_BALISE_SUJET.test(ligne);

/** Texte sans balises : une balise devient une séparation de paragraphe. */
function retirerBalises(texte) {
  return texte.split('\n').map((l) => (estBalise(l) ? '' : l)).join('\n').replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n').trim();
}

function ouverture(paragraphes, c) {
  const mots = paragraphes.join(' ').split(/\s+/).filter(Boolean).length;
  if (mots > 14) for (const p of paragraphes) c.ajouter({ id: 'ouverture', titre: 'Ouverture' }, p);
}

function decouperAvecBalises(texte, c) {
  let rub = null;
  let tampon = [];
  const debut = [];
  const vider = () => {
    if (!tampon.length) return;
    const p = tampon.join('\n').trim();
    tampon = [];
    if (!p) return;
    if (!rub) { debut.push(p); return; }
    // Même nettoyage d'affichage qu'en mode sans balise, pour le 1er paragraphe de la rubrique (texteLu reste intact).
    const dejaLu = c.rubriques.get(rub.id)?.blocs.some((b) => b.paragraphes.length);
    const affiche = dejaLu ? p : sansAmorce(p, rub.id);
    if (affiche) c.ajouter(rub, affiche);
  };
  for (const ligne of texte.split('\n')) {
    const r = RE_BALISE_RUBRIQUE.exec(ligne);
    const s = r ? null : RE_BALISE_SUJET.exec(ligne);
    if (r) { vider(); rub = rubriqueDepuisNom(r[1]); c.ouvrir(rub, null); }
    else if (s) { vider(); rub ||= { id: 'autres', titre: 'Autres' }; c.ouvrir(rub, s[1]); }
    else if (!ligne.trim()) vider();
    else tampon.push(ligne);
  }
  vider();
  ouverture(debut, c);
}

function decouperSansBalise(paragraphes, sujets, c) {
  const libelles = libellesPar(sujets);
  const debut = [];
  const reconnues = new Set();
  let courant = null;
  for (const p of paragraphes) {
    const id = detecter(p, courant);
    if (id) courant = id;
    if (!courant) { debut.push(p); continue; }
    reconnues.add(courant);
    const ref = RUBRIQUES.find((r) => r.id === courant);
    const affiche = id ? sansAmorce(p, id) : p;
    const titrable = courant === 'monde' || courant === 'france' || courant === 'informatique';
    if (affiche) c.ajouter(ref, affiche, titrable ? titreSujet(affiche, libelles.get(courant)) : null);
  }
  if (reconnues.size < 3) return false;
  ouverture(debut, c);
  return true;
}

/**
 * Découpe un bilan Notion. `texte` : texte du podcast (peut être vide) ; `sujets` : [{ rubrique, texte }] ;
 * `annonces` : [string] ; `annee` : année courante (omise à l'affichage des dates).
 * → { texteLu, rubriques: [{ id, titre, blocs: [{ titre|null, paragraphes }], puces? }], venir: [{ quand, texte }] }
 */
export function decouperBilan({ texte, sujets, annonces, annee } = {}) {
  const brut = typeof texte === 'string' ? texte.replace(/\r\n?/g, '\n') : '';
  const venir = (Array.isArray(annonces) ? annonces : []).filter((a) => typeof a === 'string' && a.trim())
    .map((a) => decouperAnnonce(a, annee ?? new Date().getFullYear()));

  if (!brut.trim()) return { texteLu: '', rubriques: rubriquesDepuisSujets(sujets), venir };

  const texteLu = retirerBalises(brut);
  const c = constructeur();
  if (brut.split('\n').some(estBalise)) {
    decouperAvecBalises(brut, c);
    const rubriques = c.liste();
    if (rubriques.length) return { texteLu, rubriques, venir };
  }
  const paragraphes = texteLu.split(/\n[ \t]*\n/).map((p) => p.trim()).filter(Boolean);
  const c2 = constructeur();
  if (!brut.split('\n').some(estBalise) && decouperSansBalise(paragraphes, sujets, c2)) {
    return { texteLu, rubriques: c2.liste(), venir };
  }
  const unique = paragraphes.length ? [{ id: 'bilan', titre: 'Le bilan', blocs: [{ titre: null, paragraphes }] }] : [];
  return { texteLu, rubriques: unique, venir };
}

/** Accroche : 1re (ou 2 premières) phrase(s) de la rubrique météo, 110 caractères au plus ; null s'il n'y en a pas. */
export function accrocheMeteo(rubriques, max = 110) {
  const meteo = (rubriques ?? []).find((r) => r.id === 'meteo');
  const plat = meteo?.blocs.flatMap((b) => b.paragraphes).join(' ').replace(/\s+/g, ' ').trim();
  if (!plat) return null;
  const phrases = plat.match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g)?.map((p) => p.trim()).filter(Boolean) ?? [plat];
  let sortie = phrases[0];
  if (sortie.length > max) {
    const coupe = sortie.slice(0, max).replace(/\s+\S*$/, '').replace(/[\s,;:.]+$/, '');
    return `${coupe || sortie.slice(0, max)}…`;
  }
  if (phrases[1] && `${sortie} ${phrases[1]}`.length <= max) sortie = `${sortie} ${phrases[1]}`;
  return sortie;
}

// « 4 à 9 °C », « de -2 à 5 degrés », « entre 4 et 9 °C » : l'unité est exigée (« de 8 à 10 h » n'est pas une température).
const NOMBRE = String.raw`((?:(?<!au )moins |[-−])?\d{1,2}(?:[.,]\d)?)`;
const UNITE = String.raw`(?:°\s?C?|degrés?(?![\p{L}]))`;
const FOURCHETTE = new RegExp(String.raw`(?<![\p{L}\d.,])${NOMBRE}(?:\s?${UNITE})?\s+(?:à|et)\s+${NOMBRE}\s?${UNITE}(?!\s+de (?:plus|moins))`, 'iu');

/** Températures du jour écrites dans la rubrique Météo : { min_c, max_c } ou null (rien n'est deviné). */
export function fourchetteMeteo(rubriques) {
  const blocs = rubriques?.find((r) => r.id === 'meteo')?.blocs ?? [];
  const phrases = blocs.flatMap((b) => b.paragraphes).join(' ').split(/(?<=[.!?…])\s+/);
  const valeur = (t) => Math.round(Number(t.replace(/^(?:moins |−)/i, '-').replace(',', '.'))) || 0;
  for (const phrase of phrases) {
    if (/\bdemain\b/i.test(phrase)) continue;
    const m = FOURCHETTE.exec(phrase);
    if (!m) continue;
    const [min_c, max_c] = [valeur(m[1]), valeur(m[2])];
    return min_c <= max_c && min_c >= -60 && max_c <= 60 ? { min_c, max_c } : null;
  }
  return null;
}
