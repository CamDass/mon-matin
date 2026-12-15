// Météo du jour écrite dans Notion : chaque matin, le serveur lit OpenWeather (offre gratuite) pour la ville réglée
// et remplit la page « Météo du jour », que la tâche planifiée du bilan lit.
//   - codePays / nomPays : « France » ou « FR » (noms français d'Intl.DisplayNames)
//   - lireMeteo          : géocodage, prévisions 3 h et instant présent (PAS One Call)
//   - composerLignes     : PURE, réponses OpenWeather → paragraphes de la page
//   - resumeAccueil      : PURE, réponses OpenWeather → ligne météo de l'accueil (ville, température, texte court)
//   - creerMeteo         : page Notion, écriture, planification quotidienne ; relevé en direct pour l'accueil
// La clé (OPENWEATHER_API_KEY) est dans l'URL « appid= » : aucune URL ni message d'erreur d'origine n'est recopié.
import { JOURS, MOIS, ajouterJours, iso, jourSemaine } from './dates.js';
import { ecrireParametre, lireParametre } from './db.js';
import { normaliser, titrePage } from './notion-pages.js';
import { chercherPageBilans, estTitrePageBilans } from './bilans-notion.js';
import { instantParis, partiesParis } from './bilan-quotidien.js';
import { ErreurHttp } from './router.js';

export const TITRE_PAGE = 'Météo du jour';
export const MAX_ESSAIS = 6;
const DELAI_ESSAI_MS = 10 * 60_000;
const VERIFICATION_MS = 30_000;
const DELAI_HTTP_MS = 15_000;
const BASE = 'https://api.openweathermap.org';
const SEUIL_PROBABILITE = 0.3;
const RELEVE_ACCUEIL_MS = 60 * 60_000; // relevé en arrière-plan : toutes les heures
const CACHE_ACCUEIL_MS = 60_000; // ouverture de la page : nouveau relevé si le dernier a plus d'1 minute
const PEREMPTION_ACCUEIL_MS = 3 * 60 * 60_000; // en cas de panne, on garde l'ancien relevé 3 h au plus
const PROFONDEUR_CONTROLE = 4;

const AIDE_PAGE = `Crée dans Notion une page « ${TITRE_PAGE} », connecte-la à l'intégration (••• → Connexions), ou colle son adresse dans les réglages.`;

// ------------------------------------------------------------------ Pays

const NOMS_REGIONS = new Intl.DisplayNames(['fr'], { type: 'region', fallback: 'none' });
const LETTRES = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Vrai pour un code de pays actuel (les codes retirés, comme DD, sont renvoyés vers un autre par Intl). */
const codeActuel = (code) => !!NOMS_REGIONS.of(code) && new Intl.Locale(`und-${code}`).region === code && code !== 'ZZ';

let parNom = null;

/** Nom français ou code ISO à 2 lettres → code, ou null. */
export function codePays(valeur) {
  const texte = String(valeur ?? '').trim();
  if (/^[a-z]{2}$/i.test(texte)) {
    const code = texte.toUpperCase() === 'UK' ? 'GB' : texte.toUpperCase();
    return codeActuel(code) ? code : null;
  }
  if (!parNom) {
    parNom = new Map();
    for (const a of LETTRES) {
      for (const b of LETTRES) if (codeActuel(a + b)) parNom.set(normaliser(NOMS_REGIONS.of(a + b)), a + b);
    }
  }
  return parNom.get(normaliser(texte)) ?? null;
}

export const nomPays = (code) => (code ? NOMS_REGIONS.of(code) ?? code : null);

// ------------------------------------------------------------------ OpenWeather

async function appelOpenWeather(lire, cle, chemin, parametres) {
  let rep;
  try {
    rep = await lire(`${BASE}${chemin}?${new URLSearchParams({ ...parametres, appid: cle })}`, { signal: AbortSignal.timeout(DELAI_HTTP_MS) });
  } catch {
    throw new Error('OpenWeather est injoignable (réseau ou délai dépassé).');
  }
  if (rep.status === 401) throw new Error('OpenWeather a refusé la clé (401) : vérifie OPENWEATHER_API_KEY (une clé neuve peut mettre quelques heures à s’activer).');
  if (rep.status === 429) throw new Error('OpenWeather : trop de demandes (429), le quota gratuit est atteint.');
  if (!rep.ok) throw new Error(`OpenWeather a répondu HTTP ${rep.status}.`);
  try {
    return await rep.json();
  } catch {
    throw new Error('OpenWeather a renvoyé une réponse illisible.');
  }
}

/**
 * → { lieu, instant, previsions, decalage } (decalage : secondes entre l'heure de la ville et UTC).
 * `coordonnees` ({ lat, lon }) évite le géocodage quand la position est déjà connue ; `ville` sert alors de nom.
 */
export async function lireMeteo({ cle, ville, pays, coordonnees: connues, fetch: lire = globalThis.fetch }) {
  const appel = (chemin, p) => appelOpenWeather(lire, cle, chemin, p);
  let lieu;
  if (connues) {
    lieu = { name: ville, lat: connues.lat, lon: connues.lon };
  } else {
    const lieux = await appel('/geo/1.0/direct', { q: `${ville},${pays}`, limit: '1' });
    lieu = Array.isArray(lieux) ? lieux[0] : null;
    if (!lieu || !Number.isFinite(lieu.lat) || !Number.isFinite(lieu.lon) || (lieu.country && lieu.country !== pays)) {
      throw new Error(`Ville introuvable chez OpenWeather : « ${ville} » (${nomPays(pays)}). Vérifie l'orthographe et le pays.`);
    }
  }
  const coordonnees = { lat: String(lieu.lat), lon: String(lieu.lon), units: 'metric', lang: 'fr' };
  const prevision = await appel('/data/2.5/forecast', coordonnees);
  const instant = await appel('/data/2.5/weather', coordonnees);
  const decalage = prevision?.city?.timezone;
  if (!Array.isArray(prevision?.list) || !Number.isFinite(decalage) || !Number.isFinite(instant?.main?.temp)) {
    throw new Error('OpenWeather a renvoyé une réponse incomplète.');
  }
  return { lieu: { nom: lieu.local_names?.fr || lieu.name || ville, pays }, instant, previsions: prevision.list, decalage };
}

// ------------------------------------------------------------------ Texte de la page

const nombre = (n) => String(Math.round(n * 10) / 10).replace('.', ',');
const degres = (n) => String(Math.round(n) || 0);
const kmh = (ms) => Math.round(ms * 3.6);
const liste = (l) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} et ${l.at(-1)}` : l[0]);
const local = (secondes, decalage) => new Date((secondes + decalage) * 1000).toISOString();
const heureLocale = (secondes, decalage) => {
  const [h, m] = local(secondes, decalage).slice(11, 16).split(':');
  return `${Number(h)} h${m === '00' ? '' : ` ${m}`}`;
};

/** Résumé des créneaux de 3 h d'une journée (liste non vide). */
function resumer(creneaux, decalage) {
  const nombres = (f) => creneaux.map(f).filter(Number.isFinite);
  const min = Math.min(...nombres((c) => c.main?.temp_min ?? c.main?.temp));
  const max = Math.max(...nombres((c) => c.main?.temp_max ?? c.main?.temp));
  const ciels = [...new Set(creneaux.map((c) => c.weather?.[0]?.description).filter(Boolean))];
  const somme = (cle) => nombres((c) => c[cle]?.['3h']).reduce((a, b) => a + b, 0);
  const pluie = somme('rain');
  const neige = somme('snow');
  const probabilite = Math.max(0, ...nombres((c) => c.pop));
  const concernes = creneaux.filter((c) => c.pop >= SEUIL_PROBABILITE || c.rain?.['3h'] > 0 || c.snow?.['3h'] > 0)
    .map((c) => heureLocale(c.dt, decalage));
  const vents = nombres((c) => c.wind?.speed);
  const rafales = nombres((c) => c.wind?.gust);
  return [
    `de ${degres(min)} à ${degres(max)} °C`,
    ciels.length ? `ciel : ${ciels.join(', ')}` : null,
    pluie > 0 ? `pluie ${pluie < 0.1 ? 'moins de 0,1' : nombre(pluie)} mm` : null,
    neige > 0 ? `neige ${neige < 0.1 ? 'moins de 0,1' : nombre(neige)} mm (équivalent eau)` : null,
    pluie || neige ? null : 'ni pluie ni neige annoncée en quantité',
    `probabilité de précipitations jusqu'à ${Math.round(probabilite * 100)} %${concernes.length ? ` (créneaux concernés : vers ${liste(concernes)})` : ''}`,
    vents.length ? `vent jusqu'à ${kmh(Math.max(...vents))} km/h` : null,
    rafales.length ? `rafales jusqu'à ${kmh(Math.max(...rafales))} km/h` : null,
  ].filter(Boolean).join(' ; ');
}

function enCeMoment(i) {
  return [
    `en ce moment ${degres(i.main.temp)} °C`,
    Number.isFinite(i.main.feels_like) ? ` (ressenti ${degres(i.main.feels_like)} °C)` : '',
    i.weather?.[0]?.description ? `, ${i.weather[0].description}` : '',
    i.rain?.['1h'] > 0 ? `, pluie ${nombre(i.rain['1h'])} mm sur la dernière heure` : '',
    i.snow?.['1h'] > 0 ? `, neige ${nombre(i.snow['1h'])} mm sur la dernière heure` : '',
    Number.isFinite(i.wind?.speed) ? `, vent ${kmh(i.wind.speed)} km/h` : '',
    Number.isFinite(i.wind?.gust) ? `, rafales ${kmh(i.wind.gust)} km/h` : '',
  ].join('');
}

/** Relevé gardé pour l'accueil : température actuelle et créneaux restants du jour de la ville. */
export function releveDuJour({ instant, previsions, decalage }, maintenant) {
  const secondes = Math.floor(maintenant.getTime() / 1000);
  const jour = local(secondes, decalage).slice(0, 10);
  const reste = previsions.filter((c) => c.dt >= secondes && local(c.dt, decalage).slice(0, 10) === jour);
  const temperatures = [instant.main.temp, ...reste.flatMap((c) => [c.main?.temp_min ?? c.main?.temp, c.main?.temp_max ?? c.main?.temp])]
    .filter(Number.isFinite);
  const ciel = instant.weather?.[0]?.description;
  return {
    date: partiesParis(maintenant).date,
    min_c: Math.round(Math.min(...temperatures)) || 0,
    max_c: Math.round(Math.max(...temperatures)) || 0,
    conditions: ciel ? `${ciel[0].toLocaleUpperCase('fr')}${ciel.slice(1)}` : null,
  };
}

/** Paragraphes de la page. « Aujourd'hui » et « Demain » sont les jours de la ville ; seuls les créneaux à venir comptent. */
export function composerLignes({ lieu, instant, previsions, decalage }, maintenant) {
  const secondes = Math.floor(maintenant.getTime() / 1000);
  const aujourdhui = local(secondes, decalage).slice(0, 10);
  const demain = ajouterJours(aujourdhui, 1);
  const duJour = (date) => previsions.filter((c) => c.dt >= secondes && local(c.dt, decalage).slice(0, 10) === date);

  const [a, m, j] = aujourdhui.split('-').map(Number);
  const enClair = `${JOURS[jourSemaine(aujourdhui)]} ${j === 1 ? '1er' : j} ${MOIS[m - 1]} ${a}`;
  const reste = duJour(aujourdhui);
  const suivant = duJour(demain);
  return [
    `Météo du ${enClair} (${aujourdhui}) : ${lieu.nom}, ${nomPays(lieu.pays)}. Relevé à ${partiesParis(maintenant).heure} (heure de Paris).`,
    `Aujourd'hui : ${enCeMoment(instant)}. ${reste.length
      ? `Prévisions pour le reste de la journée (à partir de ${heureLocale(reste[0].dt, decalage)}, heure locale) : ${resumer(reste, decalage)}.`
      : 'Plus de prévision pour le reste de la journée.'}`,
    `Demain : ${suivant.length ? `${resumer(suivant, decalage)}.` : 'pas de prévision disponible.'}`,
    'Source : OpenWeather',
  ];
}

// ------------------------------------------------------------------ Ligne météo de l'accueil

/**
 * Réponses OpenWeather → { ville, temp_c, ressenti_c, conditions, min_c, max_c, texte, releve_le }.
 * `texte` : « averses jusqu'à 11 h, 9 °C l'après-midi » (ciel actuel, précipitations à venir, température de l'après-midi).
 * Seuls les créneaux de la journée de la ville encore à venir comptent.
 */
export function resumeAccueil({ lieu, instant, previsions, decalage }, maintenant) {
  const secondes = Math.floor(maintenant.getTime() / 1000);
  const aujourdhui = local(secondes, decalage).slice(0, 10);
  const heure = Number(local(secondes, decalage).slice(11, 13));
  const reste = previsions.filter((c) => c.dt >= secondes && local(c.dt, decalage).slice(0, 10) === aujourdhui);
  const heureDe = (c) => Number(local(c.dt, decalage).slice(11, 13));

  const description = instant.weather?.[0]?.description ?? null;
  const principal = instant.weather?.[0]?.main;
  const enCours = ['Rain', 'Drizzle', 'Thunderstorm', 'Snow'].includes(principal) || instant.rain?.['1h'] > 0 || instant.snow?.['1h'] > 0;

  // Premières précipitations à venir aujourd'hui et fin de la série de créneaux consécutifs.
  const mouilles = reste.filter((c) => c.pop >= SEUIL_PROBABILITE || c.rain?.['3h'] > 0 || c.snow?.['3h'] > 0);
  let fin = mouilles[0];
  for (const c of mouilles.slice(1)) { if (c.dt - fin.dt <= 3 * 3600) fin = c; else break; }
  const imminent = mouilles.length > 0 && mouilles[0].dt - secondes <= 3 * 3600;

  let ciel;
  if (enCours && imminent) ciel = `${description ?? 'précipitations'} jusqu'à ${heureLocale(fin.dt, decalage)}`;
  else if (mouilles.length) ciel = `${description ? `${description}, ` : ''}${mouilles.some((c) => c.snow?.['3h'] > 0) ? 'neige' : 'pluie'} vers ${heureLocale(mouilles[0].dt, decalage)}`;
  else ciel = description;

  // Température de l'après-midi, tant qu'il n'est pas 15 h.
  const apresMidi = heure < 15 ? reste.filter((c) => heureDe(c) >= 12 && heureDe(c) <= 18) : [];
  const tempsApresMidi = apresMidi.map((c) => c.main?.temp_max ?? c.main?.temp).filter(Number.isFinite);

  const bornes = (f) => reste.map(f).filter(Number.isFinite);
  const mins = [...bornes((c) => c.main?.temp_min ?? c.main?.temp), instant.main.temp];
  const maxs = [...bornes((c) => c.main?.temp_max ?? c.main?.temp), instant.main.temp];
  return {
    source: 'openweather',
    ville: lieu.nom,
    temp_c: Math.round(instant.main.temp) || 0,
    ressenti_c: Number.isFinite(instant.main.feels_like) ? Math.round(instant.main.feels_like) || 0 : null,
    conditions: description ? description.charAt(0).toLocaleUpperCase('fr') + description.slice(1) : null,
    min_c: Math.round(Math.min(...mins)) || 0,
    max_c: Math.round(Math.max(...maxs)) || 0,
    texte: [ciel, tempsApresMidi.length ? `${degres(Math.max(...tempsApresMidi))} °C l'après-midi` : null].filter(Boolean).join(', ') || null,
    releve_le: iso(maintenant),
  };
}

// ------------------------------------------------------------------ Page Notion

const titreExact = (page) => titrePage(page).normalize('NFC').trim() === TITRE_PAGE;
const corbeille = (page) => !!(page.archived || page.in_trash);

/** Page qui contient cette page (en remontant les colonnes, menus dépliants…), ou { id: null }. */
async function parentDe(client, page) {
  let parent = page.parent;
  for (let i = 0; i < 6 && parent?.block_id; i++) parent = (await client.appel('GET', `/blocks/${parent.block_id}`)).parent;
  return { id: parent?.page_id ?? null };
}

async function lirePage(client, id) {
  try {
    return await client.appel('GET', `/pages/${id}`);
  } catch (e) {
    if (e.statut === 404) return null;
    throw e;
  }
}

/** Vrai si la page est rangée sous la page des bilans, que la tâche planifiée réécrit entièrement. */
async function sousLesBilans(client, page, idBilans) {
  const { id } = await parentDe(client, page);
  if (!id) return false;
  if (id === idBilans) return true;
  const parent = await lirePage(client, id);
  return !!parent && estTitrePageBilans(titrePage(parent));
}

/** Vrai si le bloc contient (peut-être) une sous-page ou une base : dans le doute, on le garde. */
async function contientPage(client, bloc, profondeur = PROFONDEUR_CONTROLE) {
  if (bloc.type === 'child_page' || bloc.type === 'child_database') return true;
  if (!bloc.has_children) return false;
  if (profondeur === 0) return true;
  for (const enfant of await client.blocs(bloc.id, 0)) {
    if (await contientPage(client, enfant, profondeur - 1)) return true;
  }
  return false;
}

/** Remplace le contenu de la page : ajout du nouveau d'abord, archivage de l'ancien ensuite. */
export async function ecrirePage(client, id, lignes) {
  const page = await client.appel('GET', `/pages/${id}`);
  if (!titreExact(page) || corbeille(page)) {
    throw new Error(`La page choisie n'est pas « ${TITRE_PAGE} » : rien n'a été modifié. ${AIDE_PAGE}`);
  }
  const anciens = await client.blocs(id, 0);
  await client.ajouterEnfants(id, lignes.map((l) => ({
    object: 'block', type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: l.slice(0, 2000) } }] },
  })));
  for (const bloc of anciens) {
    if (!(await contientPage(client, bloc))) await client.archiver(bloc.id);
  }
  return page;
}

// ------------------------------------------------------------------ Service : page, écriture, planification

export function creerMeteo({ db, config, reglages, app }) {
  const interne = { enCours: null, minuterie: null, arrete: false };
  // Relevé en direct pour l'accueil : en mémoire seulement, jamais écrit dans Notion ni en base.
  const direct = { releve: null, enCours: null, minuterie: null };
  const cle = () => config.openWeather?.cle ?? '';

  const lireEtat = () => lireParametre(db, 'meteo_notion_etat', null) ?? {};
  const majEtat = (partiel) => {
    try { ecrireParametre(db, 'meteo_notion_etat', { ...lireEtat(), ...partiel }); } catch { /* base fermée (arrêt) */ }
  };

  const idPageBilans = () => reglages.bilan().page_bilans ?? app.bilanNotion.etat().page?.id ?? null;

  /** Adresse réglée, sinon page retrouvée ou créée par l'appli. → identifiant. */
  async function resoudrePage(client) {
    const idBilans = idPageBilans();
    const interdite = 'La page « Météo du jour » est rangée sous la page des bilans, que la tâche réécrit entièrement : déplace-la ailleurs.';
    const { page: reglee } = reglages.meteoNotion();
    if (reglee) {
      const page = await lirePage(client, reglee);
      if (!page) throw new Error(`La page réglée est introuvable ou n'est pas partagée avec l'intégration. ${AIDE_PAGE}`);
      if (await sousLesBilans(client, page, idBilans)) throw new Error(interdite);
      return reglee; // titre vérifié par ecrirePage
    }
    const utilisable = async (page) => !!page && !corbeille(page) && titreExact(page) && !(await sousLesBilans(client, page, idBilans));

    // Page déjà utilisée : la recherche de Notion est parfois en retard sur une création récente.
    const memo = lireEtat().page_id;
    if (memo && await utilisable(await lirePage(client, memo))) return memo;

    const res = await client.appel('POST', '/search', { query: TITRE_PAGE, filter: { property: 'object', value: 'page' }, page_size: 100 });
    const candidates = (res?.results ?? []).sort((a, b) => String(b.last_edited_time ?? '').localeCompare(String(a.last_edited_time ?? '')));
    for (const page of candidates) if (await utilisable(page)) return page.id;
    return creerPage(client, idBilans);
  }

  /** Crée la page à côté de la page des bilans (même parent), jamais dedans. */
  async function creerPage(client, idConnu) {
    const impossible = (raison) => new Error(`Impossible de créer la page « ${TITRE_PAGE} » (${raison}). ${AIDE_PAGE}`);
    const idBilans = idConnu ?? (await chercherPageBilans(client))[0]?.id;
    const bilans = idBilans ? await lirePage(client, idBilans) : null;
    if (!bilans) throw impossible('page des bilans introuvable');
    const { id: parent } = await parentDe(client, bilans);
    if (!parent) throw impossible('la page des bilans n’est pas rangée dans une autre page');
    const pageParente = await lirePage(client, parent);
    if (!pageParente) throw impossible('la page parente des bilans n’est pas partagée avec l’intégration');
    if (parent === idBilans || estTitrePageBilans(titrePage(pageParente))) throw impossible('elle serait rangée sous les bilans');
    const creee = await client.appel('POST', '/pages', {
      parent: { type: 'page_id', page_id: parent },
      properties: { title: { title: [{ type: 'text', text: { content: TITRE_PAGE } }] } },
      children: [],
    });
    majEtat({ page_id: creee.id }); // tout de suite : un échec d'écriture ne doit pas créer de doublon
    return creee.id;
  }

  async function executer(maintenant) {
    try {
      const { ville, pays } = reglages.meteoNotion();
      if (!cle()) throw new Error('OPENWEATHER_API_KEY manque dans l’environnement du serveur.');
      if (!ville || !pays) throw new Error('Indique la ville et le pays dans les réglages.');
      const jeton = reglages.notion().jeton;
      if (!jeton) throw new Error("Notion n'est pas connecté : ajoute le jeton dans la section Notion des réglages.");
      // La météo d'abord : sans elle, on ne touche pas à Notion.
      const meteo = await lireMeteo({ cle: cle(), ville, pays, ...(config.fetch ? { fetch: config.fetch } : {}) });
      const client = app.clientNotion(jeton);
      const id = await resoudrePage(client);
      const page = await ecrirePage(client, id, composerLignes(meteo, maintenant));
      majEtat({ page_id: id, page_url: page.url ?? null, dernier_succes: iso(maintenant), derniere_erreur: null, releve: releveDuJour(meteo, maintenant) });
      return true;
    } catch (e) {
      const message = cle() ? String(e.message).split(cle()).join('***') : String(e.message);
      majEtat({ derniere_erreur: { le: iso(maintenant), message } });
      if (config.journal) console.error(`météo : ${message}`);
      return false;
    }
  }

  /** Relève la météo et écrit la page maintenant (un seul relevé à la fois). → true si réussi ; ne lève jamais. */
  function actualiser(maintenant = new Date()) {
    interne.enCours ??= executer(maintenant).finally(() => { interne.enCours = null; });
    return interne.enCours;
  }

  /** Demande manuelle : refuse tout de suite ce qui ne peut pas marcher. */
  async function actualiserMaintenant(maintenant) {
    if (!cle()) throw new ErreurHttp(503, 'La météo n’est pas configurée : OPENWEATHER_API_KEY manque dans l’environnement du serveur.');
    const { ville, pays } = reglages.meteoNotion();
    if (!ville || !pays) throw new ErreurHttp(400, 'Enregistre d’abord la ville et le pays.');
    await actualiser(maintenant);
    return etatPublic();
  }

  /**
   * Un passage du planificateur : un relevé par jour à partir de l'heure réglée (Paris), y compris au démarrage.
   * Après un échec, nouvel essai 10 minutes plus tard, MAX_ESSAIS par jour au plus. → promesse ou false.
   */
  function verifier(maintenant = new Date()) {
    if (interne.arrete || interne.enCours) return false;
    const r = reglages.meteoNotion();
    const { date, heure } = partiesParis(maintenant);
    if (!r.actif || !cle() || !r.ville || !r.pays || heure < r.heure) return false;
    const e = lireEtat();
    // Déjà fait : un relevé réussi depuis l'heure prévue (un essai manuel plus tôt ne compte pas).
    if (e.dernier_succes && new Date(e.dernier_succes) >= instantParis(date, r.heure)) return false;
    const essais = e.essais?.date === date ? e.essais : { date, n: 0, dernier: null };
    if (essais.n >= MAX_ESSAIS || (essais.dernier && maintenant - new Date(essais.dernier) < DELAI_ESSAI_MS)) return false;
    majEtat({ essais: { date, n: essais.n + 1, dernier: iso(maintenant) } });
    return actualiser(maintenant);
  }

  // ---------------------------------------------- Accueil : relevé en direct (toutes les heures et à l'ouverture de la page)

  /** Lieu de l'accueil : ville + pays réglés pour la météo Notion, sinon la ville du bilan (coordonnées déjà connues). */
  function lieuAccueil() {
    const { ville, pays } = reglages.meteoNotion();
    if (ville && pays) return { cle: `${ville},${pays}`, ville, pays };
    const m = reglages.meteo();
    return m ? { cle: `${m.lat},${m.lon}`, ville: m.ville || 'Ici', coordonnees: { lat: m.lat, lon: m.lon } } : null;
  }

  /** Dernier relevé de l'accueil s'il date de moins de `duree` ms (et correspond au lieu réglé), sinon null. */
  function meteoEnCache(maintenant = new Date(), duree = PEREMPTION_ACCUEIL_MS) {
    const r = direct.releve;
    const age = r ? maintenant - r.a : -1;
    return r && age >= 0 && age < duree && r.cle === lieuAccueil()?.cle ? r.donnees : null;
  }

  /** Nouveau relevé maintenant (un seul à la fois). En cas d'échec, l'ancien relevé reste (3 h au plus). Ne lève jamais. */
  async function releverAccueil(maintenant = new Date()) {
    const lieu = lieuAccueil();
    if (interne.arrete || !cle() || !lieu) return null;
    direct.enCours ??= (async () => {
      try {
        const meteo = await lireMeteo({
          cle: cle(), ville: lieu.ville, pays: lieu.pays, coordonnees: lieu.coordonnees, ...(config.fetch ? { fetch: config.fetch } : {}),
        });
        direct.releve = { cle: lieu.cle, a: maintenant, donnees: resumeAccueil(meteo, maintenant) };
      } catch (e) {
        if (config.journal) console.error(`météo (accueil) : ${String(e.message).split(cle()).join('***')}`);
      }
    })().finally(() => { direct.enCours = null; });
    await direct.enCours;
    return meteoEnCache(maintenant);
  }

  /** Ouverture de la page : relevé de moins d'1 minute réutilisé, sinon nouveau relevé. → { … } ou null. */
  async function meteoAccueil(maintenant = new Date()) {
    return meteoEnCache(maintenant, CACHE_ACCUEIL_MS) ?? releverAccueil(maintenant);
  }

  function passage() {
    try { verifier(); } catch (e) { if (config.journal) console.error(`météo : ${e.message}`); }
  }

  function demarrer() {
    if (!config.planificateurMeteo) return;
    passage();
    interne.minuterie = setInterval(passage, VERIFICATION_MS);
    interne.minuterie.unref();
    releverAccueil();
    direct.minuterie = setInterval(() => releverAccueil(), RELEVE_ACCUEIL_MS);
    direct.minuterie.unref();
  }

  function arreter() {
    interne.arrete = true;
    if (interne.minuterie) clearInterval(interne.minuterie);
    interne.minuterie = null;
    if (direct.minuterie) clearInterval(direct.minuterie);
    direct.minuterie = null;
  }

  /** Réglages modifiés : le compteur d'essais repart de zéro ; nouvelle adresse = page mémorisée oubliée. */
  function reglagesModifies({ pageChangee = false } = {}) {
    majEtat({ essais: null, ...(pageChangee ? { page_id: null, page_url: null } : {}) });
  }

  /** État et réglages pour l'API : jamais la clé. */
  function etatPublic() {
    const r = reglages.meteoNotion();
    const e = lireEtat();
    return {
      ...r,
      pays_nom: nomPays(r.pays),
      cle_presente: !!cle(),
      en_cours: !!interne.enCours,
      dernier_succes: e.dernier_succes ?? null,
      derniere_erreur: e.derniere_erreur ?? null,
      page_url: e.page_url ?? null,
    };
  }

  return { actualiser, actualiserMaintenant, verifier, demarrer, arreter, reglagesModifies, etatPublic, meteoAccueil, meteoEnCache };
}
