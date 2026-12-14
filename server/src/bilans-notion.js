// Bilans du matin lus dans Notion : la tâche planifiée Claude écrit « Mémoire des 7 derniers bilans »
// (du plus récent au plus ancien) et l'appli les affiche telles quelles.
//   - analyserBlocs  : analyse PURE des blocs de la page → entrées { date, podcast, sujets, annonces }
//   - versBilan      : entrée → bilan au format de l'appli (sans champs structurés inventés)
//   - importerBilansNotion : règles d'écriture en base (idempotent, jamais de perte de texte ni de lu_le)
//   - creerSynchroBilans   : recherche de la page, lecture Notion, planification de la synchro
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { JOURS, MOIS, estDate, iso, jourSemaine } from './dates.js';
import { ecrireParametre, lireParametre } from './db.js';
import { compterMots, ingererBilan, lireBilan } from './bilans.js';
import { idPage, texteRiche } from './notion.js';
import { normaliser, titrePage } from './notion-pages.js';
import { instantParis, partiesParis } from './bilan-quotidien.js';
import { estNomRubrique } from './bilan-rubriques.js';

const INTERVALLE_MS = 10 * 60_000;
const INTERVALLE_MATIN_MS = 2 * 60_000;
const VERIFICATION_MS = 30_000;
const RECHERCHE_VALIDE_MS = 60 * 60_000;
const MAX_ERREURS = 20;

const MOIS_N = new Map(MOIS.map((m, i) => [normaliser(m), i + 1]));
const RE_TITRE = new RegExp(`^bilans? (?:du |de |d )?(?:(${JOURS.join('|')}) )?(\\d{1,2})(?:er|e)? (${[...MOIS_N.keys()].join('|')})(?: (\\d{4}))?(?: |$)`);
const RE_PAGE_BILANS = /^(memoire des \d+ derniers bilans|bilans du matin)$/;
/** Vrai pour le titre d'une page de bilans (« Mémoire des N derniers bilans », « Bilans du matin »). */
export const estTitrePageBilans = (titre) => RE_PAGE_BILANS.test(normaliser(titre));
const RE_TITRE_SECTION = /^(bilan du |sujets? traites?|annonc|texte du podcast)/;
const RE_VIDE = /^\(?\s*(supprim|retir|aucun|vide|n\/a|neant|rien)/i;
const TYPES_IGNORES = new Set(['child_page', 'child_database', 'divider', 'table_of_contents', 'breadcrumb', 'unsupported']);

const RUBRIQUES = new Map([
  ['meteo', 'Météo'], ['monde', 'Monde'], ['france', 'France'], ['informatique', 'Informatique'],
  ['emploi du temps', 'Emploi du temps'], ['objectifs', 'Objectifs'], ['objectif', 'Objectifs'], ['fait du jour', 'Fait du jour'], ['mot du jour', 'Mot du jour'],
]);

// ------------------------------------------------------------------ Analyse des blocs

/** Blocs imbriqués → liste plate ordonnée : { genre: 'titre'|'texte', niveau?, type?, texte, profondeur? }. */
function aplatir(blocs, profondeur, sortie) {
  for (const b of blocs ?? []) {
    if (!b || b.archived || b.in_trash || TYPES_IGNORES.has(b.type)) continue;
    const contenu = b[b.type] ?? {};
    const brut = texteRiche(contenu.rich_text).replace(/\r\n?/g, '\n');
    const texte = brut.replace(/[ \t ]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
    const titreSection = b.type === 'toggle' && RE_TITRE_SECTION.test(normaliser(texte));
    if (/^heading_[123]$/.test(b.type) || titreSection) {
      const niveau = titreSection ? (/^bilan du /.test(normaliser(texte)) ? 2 : 3) : Number(b.type.slice(-1));
      sortie.push({ genre: 'titre', niveau, texte });
      aplatir(b.enfants, 0, sortie); // titre repliable : son contenu appartient à la section
    } else {
      sortie.push({ genre: 'texte', type: b.type, texte, brut, profondeur });
      aplatir(b.enfants, profondeur + 1, sortie);
    }
  }
  return sortie;
}

const nettoyerLigne = (t) => t.replace(/\*\*/g, '').replace(/^[-•*]\s+/, '').trim();

/** « Météo : 4 à 9 °C » → { rubrique: 'Météo', texte } ; sans libellé reconnaissable : rubrique null. */
function decouperSujet(t) {
  const m = /^([^:\n]{1,30}?)\s*:\s*([\s\S]*)$/.exec(t);
  if (m && !/\d/.test(m[1]) && m[1].trim().split(/\s+/).length <= 4) {
    const libelle = m[1].trim();
    const connu = RUBRIQUES.get(normaliser(libelle));
    return { rubrique: connu ?? libelle.charAt(0).toLocaleUpperCase('fr') + libelle.slice(1), texte: m[2].trim() };
  }
  return { rubrique: null, texte: t };
}

function sectionDe(norme) {
  if (/^sujets? traites?/.test(norme)) return 'sujets';
  if (/^annonc/.test(norme)) return 'annonces';
  if (/podcast/.test(norme)) return 'podcast';
  return 'autre';
}

/**
 * Blocs de la page → { entrees, erreurs }. Entrées dans l'ordre de la page (plus récente d'abord) :
 * { date, podcast: string|null, sujets: [{ rubrique, texte }], annonces: [string] }.
 * Tolérant : titres « Bilan du mercredi 9 décembre 2026 (il y a 2 jours) », « 1er », accents et casse libres,
 * titres repliables, éléments imbriqués, sous-pages ignorées. Une entrée dont le jour de la semaine ne
 * correspond pas à la date est ignorée avec une erreur.
 */
export function analyserBlocs(blocs) {
  const entrees = [];
  const erreurs = [];
  const dates = new Set();
  let entree = null;
  let niveauEntree = 0;
  let section = null;
  let niveauSection = 0;
  let dernier = null; // dernier sujet / dernière annonce, pour y rattacher les éléments imbriqués

  for (const e of aplatir(blocs, 0, [])) {
    if (e.genre === 'titre') {
      const norme = normaliser(e.texte);
      const m = RE_TITRE.exec(norme);
      // Titres Notion « Météo », « Monde »… sous « Texte du podcast envoyé » : balises de rubrique, pas la fin de la section.
      if (!m && section === 'podcast' && entree && !RE_TITRE_SECTION.test(norme) && (estNomRubrique(e.texte) || e.niveau > niveauSection)) {
        entree.podcast.push(`§§ ${e.texte}`);
        continue;
      }
      if (m) {
        entree = null; section = null; dernier = null;
        const [, jourNom, j, moisNom, annee] = m;
        if (!annee) { erreurs.push(`« ${e.texte} » : l'année manque, entrée ignorée`); continue; }
        const date = `${annee}-${String(MOIS_N.get(moisNom)).padStart(2, '0')}-${j.padStart(2, '0')}`;
        if (!estDate(date)) { erreurs.push(`« ${e.texte} » : date impossible, entrée ignorée`); continue; }
        if (jourNom && JOURS.indexOf(jourNom) !== jourSemaine(date)) {
          erreurs.push(`« ${e.texte} » : ${jourNom} ne tombe pas le ${date}, entrée ignorée`);
          continue;
        }
        if (dates.has(date)) { erreurs.push(`Le bilan du ${date} apparaît deux fois : la première entrée est gardée`); continue; }
        dates.add(date);
        entree = { date, podcast: [], sujets: [], annonces: [] };
        entrees.push(entree);
        niveauEntree = e.niveau;
      } else if (/^bilan du /.test(norme)) {
        erreurs.push(`« ${e.texte} » : titre de bilan illisible, entrée ignorée`);
        entree = null; section = null;
      } else if (entree && (e.niveau > niveauEntree || RE_TITRE_SECTION.test(norme))) {
        section = sectionDe(norme);
        niveauSection = e.niveau;
        dernier = null;
      } else {
        entree = null; section = null; dernier = null;
      }
      continue;
    }
    if (!entree || !section || !e.texte) continue;

    if (section === 'podcast') {
      // Le texte du podcast est gardé tel que Notion le donne (espaces, retours à la ligne, ponctuation, étoiles) :
      // seuls les blancs en début et fin de paragraphe sont retirés ; les blocs vides n'ajoutent rien.
      entree.podcast.push(e.brut.trim());
    } else if (section === 'sujets') {
      const t = nettoyerLigne(e.texte);
      if (!t) continue;
      const parse = e.profondeur > 0 ? { rubrique: null, texte: t } : decouperSujet(t);
      if (parse.rubrique === null && dernier) {
        dernier.texte = dernier.texte ? `${dernier.texte}\n${parse.texte}` : parse.texte;
      } else {
        dernier = { rubrique: parse.rubrique ?? 'Autre', texte: parse.texte };
        entree.sujets.push(dernier);
      }
    } else if (section === 'annonces') {
      const t = nettoyerLigne(e.texte);
      if (!t) continue;
      if (e.profondeur > 0 && entree.annonces.length) entree.annonces[entree.annonces.length - 1] += `\n${t}`;
      else entree.annonces.push(t);
    }
  }

  const sortie = entrees.map((x) => {
    const texte = x.podcast.join('\n\n').trim();
    return { date: x.date, podcast: texte && !(texte.length < 60 && RE_VIDE.test(normaliser(texte))) ? texte : null, sujets: x.sujets, annonces: x.annonces };
  });
  return { entrees: sortie, erreurs };
}

// ------------------------------------------------------------------ Conversion au format de l'appli

/** Horodatage ISO avec le décalage de Paris (été ou hiver), quel que soit le fuseau du processus. */
export function isoParis(instant) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23', timeZoneName: 'longOffset',
  }).formatToParts(instant).map((x) => [x.type, x.value]));
  const decalage = String(p.timeZoneName).replace('GMT', '') || '+00:00';
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${decalage.length === 3 ? `${decalage}:00` : decalage}`;
}

/** Première phrase du texte, coupée proprement à ~110 caractères. */
function courte(texte, max = 110) {
  const plat = texte.replace(/\s+/g, ' ').trim();
  const phrase = /^.*?[.!?](?=\s|$)/.exec(plat)?.[0] ?? plat;
  if (phrase.length <= max) return phrase.replace(/[\s,;:]+$/, '');
  const coupe = phrase.slice(0, max).replace(/\s+\S*$/, '').replace(/[\s,;:.]+$/, '');
  return `${coupe || phrase.slice(0, max)}…`;
}

function accrocheNotion(sujets) {
  const avecTexte = sujets.filter((s) => s.texte);
  const meteo = avecTexte.find((s) => s.rubrique === 'Météo');
  if (meteo) return courte(meteo.texte);
  const premier = avecTexte[0];
  return premier ? courte(`${premier.rubrique === 'Autre' ? '' : `${premier.rubrique} : `}${premier.texte}`) : 'Bilan lu dans Notion.';
}

function markdownNotion({ sujets, annonces }) {
  const blocs = sujets.map((s) => (s.rubrique === 'Autre' ? s.texte : `**${s.rubrique}** : ${s.texte}`));
  if (annonces.length) blocs.push(`**Annoncé pour la suite**\n${annonces.map((a) => `- ${a.replace(/\n/g, '\n  ')}`).join('\n')}`);
  return blocs.join('\n\n');
}

/**
 * Entrée analysée → bilan de l'appli. Aucun champ structuré inventé (ni météo chiffrée, ni rappels) :
 * le contenu lu dans Notion est gardé dans `notion` et résumé dans `bilan_rapide.markdown`.
 */
export function versBilan(entree, genereLe) {
  const bilan = {
    source: 'notion',
    date: entree.date,
    genere_le: genereLe,
    accroche: accrocheNotion(entree.sujets),
    bilan_rapide: { markdown: markdownNotion(entree), sources: [] },
    notion: { sujets: entree.sujets, annonces: entree.annonces },
    rappels: [],
    erreurs: [],
  };
  if (entree.podcast) bilan.podcast = { texte: entree.podcast, mots: compterMots(entree.podcast) };
  return bilan;
}

/** Empreinte du contenu, sans l'heure de génération ni la lecture. */
export function empreinte(bilan) {
  return crypto.createHash('sha1').update(JSON.stringify({ ...bilan, genere_le: undefined, lu_le: undefined })).digest('hex');
}

// ------------------------------------------------------------------ Règles d'écriture

const texteDe = (b) => (typeof b?.podcast?.texte === 'string' && b.podcast.texte.trim() ? b.podcast.texte : null);

/** 'creer' | 'identique' | 'remplacer' | 'conserver' pour un bilan Notion face à ce qui est stocké. */
export function decider(existant, nouveau) {
  if (!existant) return 'creer';
  if (existant.demo) return 'remplacer';
  if (existant.source === 'notion' && empreinte(existant) === empreinte(nouveau)) return 'identique';
  if (texteDe(nouveau)) return 'remplacer';
  // Sans texte : on ne perd jamais un texte déjà là (bilan de l'appli, ou texte que Notion a retiré depuis).
  return texteDe(existant) ? 'conserver' : 'remplacer';
}

function parser(ligne) {
  try { return JSON.parse(ligne.contenu); } catch { return null; }
}

/** Supprime les bilans de démonstration (base + archive JSON). → nombre supprimé. */
export function supprimerDemos(db, dossierDonnees) {
  let n = 0;
  for (const l of db.prepare('SELECT date, contenu FROM bilans').all()) {
    if (!parser(l)?.demo) continue;
    db.prepare('DELETE FROM bilans WHERE date = ?').run(l.date);
    try { fs.rmSync(path.join(dossierDonnees, 'bilans', `${l.date}.json`), { force: true }); } catch { /* archive absente */ }
    n++;
  }
  return n;
}

/**
 * Écrit les entrées Notion en base selon les règles (voir `decider`). Les dates futures sont ignorées.
 * `modifieLe` : dernière modification de la page (ISO), sert d'heure de génération à l'entrée la plus récente
 * si elle est du même jour. → { crees, remplaces, identiques, conserves, futures, demos_supprimes, nombre }
 */
export function importerBilansNotion({ db, dossierDonnees, entrees, modifieLe = null, maintenant = new Date(), nettoyerDemos = false }) {
  const aujourdhui = partiesParis(maintenant).date;
  const resume = { crees: 0, remplaces: 0, identiques: 0, conserves: 0, futures: 0, demos_supprimes: 0, nombre: 0 };
  const valides = entrees.filter((e) => e.date <= aujourdhui);
  resume.futures = entrees.length - valides.length;
  const recente = valides.map((e) => e.date).sort().pop();
  const modifie = modifieLe && !Number.isNaN(new Date(modifieLe).getTime()) ? new Date(modifieLe) : null;

  for (const entree of valides) {
    const duJour = entree.date === recente && modifie && partiesParis(modifie).date === entree.date;
    const bilan = versBilan(entree, duJour ? isoParis(modifie) : isoParis(instantParis(entree.date, '06:30')));
    const ligne = lireBilan(db, entree.date);
    const action = decider(ligne ? parser(ligne) ?? { illisible: true } : null, bilan);
    if (action === 'creer' || action === 'remplacer') {
      ingererBilan(db, dossierDonnees, bilan, maintenant); // garde lu_le (mise à jour sur la date)
      if (action === 'creer') resume.crees++; else resume.remplaces++;
    } else if (action === 'identique') resume.identiques++;
    else resume.conserves++;
  }
  resume.nombre = valides.length;
  if (nettoyerDemos && valides.length) resume.demos_supprimes = supprimerDemos(db, dossierDonnees);
  return resume;
}

// ------------------------------------------------------------------ Recherche de la page et synchro

/** Pages dont le titre est « Mémoire des N derniers bilans » ou « Bilans du matin », la plus récemment modifiée d'abord. */
export async function chercherPageBilans(client) {
  const vues = new Map();
  for (const requete of ['derniers bilans', 'Bilans du matin']) {
    const res = await client.appel('POST', '/search', { query: requete, filter: { property: 'object', value: 'page' }, page_size: 50 });
    for (const p of res?.results ?? []) if (!p.archived && !p.in_trash) vues.set(p.id, p);
  }
  return [...vues.values()]
    .filter((p) => RE_PAGE_BILANS.test(normaliser(titrePage(p))))
    .sort((a, b) => String(b.last_edited_time ?? '').localeCompare(String(a.last_edited_time ?? '')))
    .map((p) => ({ id: p.id, titre: titrePage(p), url: p.url ?? null, modifie: p.last_edited_time ?? null }));
}

const ETAT_VIDE = { derniere_synchro: null, ok: null, page: null, trouvee_le: null, erreurs: [], nombre: 0, resume: null, demo_nettoye: false };

export function creerSynchroBilans({ db, config, reglages, app }) {
  const interne = { enCours: null, dernierEssai: null, minuterie: null, arrete: false, detection: null };

  const lireEtat = () => ({ ...ETAT_VIDE, ...(lireParametre(db, 'bilan_notion', {}) ?? {}) });
  const ecrireEtat = (e) => { try { ecrireParametre(db, 'bilan_notion', e); } catch { /* base fermée (arrêt) */ } };

  /** État public (route de réglages) : sans secret. */
  function etat() {
    const e = lireEtat();
    const { demo_nettoye: _d, trouvee_le: _t, ...publique } = e;
    return { ...publique, en_cours: !!interne.enCours };
  }

  async function resoudrePage(client, e, maintenant) {
    const configuree = idPage(reglages.bilan().page_bilans);
    const lire = async (id) => {
      const p = await client.appel('GET', `/pages/${id}`);
      return { id: p.id ?? id, titre: titrePage(p), url: p.url ?? null, modifie: p.last_edited_time ?? null };
    };
    if (configuree) {
      try {
        return { ...(await lire(configuree)), auto: false, autres: 0 };
      } catch (err) {
        throw new Error(err.statut === 404
          ? "La page des bilans n'est pas partagée avec l'intégration Notion (••• → Connexions → ajouter l'intégration)."
          : err.message);
      }
    }
    const memo = e.page;
    if (memo?.id && e.trouvee_le && maintenant - new Date(e.trouvee_le) < RECHERCHE_VALIDE_MS) {
      try { return { ...(await lire(memo.id)), auto: true, autres: memo.autres ?? 0 }; } catch { /* page disparue : nouvelle recherche */ }
    }
    const trouvees = await chercherPageBilans(client);
    if (!trouvees.length) {
      throw new Error('Aucune page « Mémoire des 7 derniers bilans » ou « Bilans du matin » n\'est partagée avec l\'intégration Notion. Partage-la (••• → Connexions) ou colle son adresse dans les réglages.');
    }
    return { ...trouvees[0], auto: true, autres: trouvees.length - 1, nouvelle: true };
  }

  async function executer(maintenant) {
    interne.dernierEssai = maintenant;
    const e = lireEtat();
    const erreurs = [];
    const fin = (ok, extra = {}) => {
      const suivant = { ...e, derniere_synchro: iso(maintenant), ok, erreurs: erreurs.slice(0, MAX_ERREURS), ...extra };
      ecrireEtat(suivant);
      return { ok, erreurs: suivant.erreurs, nombre: suivant.nombre, page: suivant.page, resume: suivant.resume };
    };
    const jeton = reglages.notion().jeton;
    if (!jeton) {
      erreurs.push("Notion n'est pas connecté : ajoute le jeton dans la section Notion des réglages.");
      return fin(false);
    }
    try {
      const client = app.clientNotion(jeton);
      const page = await resoudrePage(client, e, maintenant);
      const blocs = await client.blocs(page.id, 3);
      const analyse = analyserBlocs(blocs);
      erreurs.push(...analyse.erreurs);
      const resume = importerBilansNotion({
        db, dossierDonnees: config.dossierDonnees, entrees: analyse.entrees, modifieLe: page.modifie, maintenant,
        nettoyerDemos: !e.demo_nettoye,
      });
      app.audio?.demander(maintenant).catch(() => {}); // audio du podcast (si SPEECH_KEY), sans attendre
      const pagePublique = { id: page.id, titre: page.titre, url: page.url, auto: page.auto, autres: page.autres ?? 0 };
      if (!analyse.entrees.length) erreurs.push('Aucun bilan reconnu dans la page (titres « Bilan du … » attendus).');
      return fin(true, {
        page: pagePublique, trouvee_le: page.nouvelle || !e.trouvee_le ? iso(maintenant) : e.trouvee_le,
        nombre: resume.nombre, resume, demo_nettoye: e.demo_nettoye || (resume.nombre > 0),
      });
    } catch (err) {
      // Une erreur Notion ne supprime rien : on garde tout ce qui est déjà en base.
      erreurs.push(err.message);
      return fin(false);
    }
  }

  /** Synchronise maintenant (une seule à la fois ; un appel pendant une synchro reçoit la même promesse). */
  function synchroniser(maintenant = new Date()) {
    if (interne.enCours) return interne.enCours;
    interne.enCours = executer(maintenant).finally(() => { interne.enCours = null; });
    return interne.enCours;
  }

  const aTexteAujourdhui = (date) => {
    const l = lireBilan(db, date);
    return !!l && !!texteDe(parser(l));
  };

  /** Faut-il synchroniser ? Toutes les 10 min ; toutes les 2 min de 6 h à 10 h tant que le bilan du jour n'a pas de texte. */
  function doitSynchroniser(maintenant = new Date()) {
    if (reglages.bilan().source !== 'notion' || interne.enCours || interne.arrete) return false;
    if (!interne.dernierEssai) return true;
    const { date, heure } = partiesParis(maintenant);
    const matin = heure >= '06:00' && heure < '10:00' && !aTexteAujourdhui(date);
    return maintenant - interne.dernierEssai >= (matin ? INTERVALLE_MATIN_MS : INTERVALLE_MS);
  }

  function verifier(maintenant = new Date()) {
    let doit = false;
    try { doit = doitSynchroniser(maintenant); } catch { /* base fermée */ }
    if (doit) synchroniser(maintenant).catch(() => {});
    return doit;
  }

  /**
   * Source automatique : tant que l'utilisateur n'a jamais choisi de source et que Notion est connecté, cherche la
   * page de bilans ; si au moins une entrée y est lisible, passe en source « notion » (enregistrée) et importe.
   * Sinon (page absente, illisible, erreur Notion) : reste en « appli », sans rien enregistrer (nouvel essai au
   * démarrage suivant ou à la connexion de Notion). Un choix explicite n'est jamais modifié. → 'notion' | 'appli' | 'choisie'
   */
  function detecterSource(maintenant = new Date()) {
    if (interne.detection) return interne.detection;
    if (!config.synchroNotion || interne.arrete) return Promise.resolve(reglages.sourceChoisie() ? 'choisie' : 'appli');
    const travail = async () => {
      try {
        if (reglages.sourceChoisie()) return 'choisie';
        const jeton = reglages.notion().jeton;
        if (!jeton) return 'appli';
        const client = app.clientNotion(jeton);
        const page = await resoudrePage(client, lireEtat(), maintenant);
        const analyse = analyserBlocs(await client.blocs(page.id, 3));
        if (!analyse.entrees.length) return 'appli';
        if (reglages.sourceChoisie()) return 'choisie'; // l'utilisateur a choisi pendant la recherche
        reglages.ecrireBilan({ source: 'notion' });
        await synchroniser(maintenant);
        return 'notion';
      } catch {
        return 'appli';
      }
    };
    const promesse = travail().finally(() => { if (interne.detection === promesse) interne.detection = null; });
    interne.detection = promesse;
    return promesse;
  }

  /** Détection en cours (promesse), ou null : le planificateur de bilans l'attend avant son rattrapage. */
  const detectionEnCours = () => interne.detection;

  function demarrer() {
    if (!config.synchroNotion) return;
    detecterSource().catch(() => {});
    verifier();
    interne.minuterie = setInterval(verifier, VERIFICATION_MS);
    interne.minuterie.unref();
  }

  function arreter() {
    interne.arrete = true;
    if (interne.minuterie) clearInterval(interne.minuterie);
    interne.minuterie = null;
  }

  /** Oublie la page trouvée (adresse changée dans les réglages). */
  function oublierPage() {
    ecrireEtat({ ...lireEtat(), page: null, trouvee_le: null });
  }

  return { synchroniser, verifier, doitSynchroniser, demarrer, arreter, etat, oublierPage, detecterSource, detectionEnCours };
}
