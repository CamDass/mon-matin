// Calcul du planning : cours fixes, vacances, travail, événements, créneaux libres, charge,
// statut actuel et prochains éléments.
import { ecrireParametre, lireParametre, nouvelId, transaction } from './db.js';
import { ErreurHttp } from './router.js';
import {
  ajouterJours, dateLocale, enHeure, enMinutes, instantLocal, jourSemaine, JOURS, libelleDans,
  libelleDate, libelleHeure, minutesDuJour,
} from './dates.js';

export const JOURNEE_DEBUT = 7 * 60; // 07:00
export const JOURNEE_FIN = 22 * 60; // 22:00
export const NUIT_DEBUT = 22 * 60 + 30; // 22:30
export const TRAJET_MIN = 30;
export const CRENEAU_MIN = 15;
export const DUREE_EVENEMENT_DEFAUT = 60; // événement avec début sans fin

const apresMidi = [{ debut: '14:00', fin: '18:00', libelle: 'Cours' }];
export const COURS_DEFAUT = {
  lundi: apresMidi,
  mardi: apresMidi,
  mercredi: [{ debut: '09:00', fin: '18:00', libelle: 'Cours' }],
  jeudi: apresMidi,
  vendredi: apresMidi,
  samedi: [],
  dimanche: [],
};

/** Paramètres de cours (parametres.cours), avec repli sur les valeurs par défaut. */
export function lireCours(db) {
  const p = lireParametre(db, 'cours', null);
  return p && typeof p === 'object' ? { ...COURS_DEFAUT, ...p } : COURS_DEFAUT;
}

export function lireAJour(db) {
  return lireParametre(db, 'travail_a_jour_jusqu_au', null);
}

/** Événement (ligne SQL) → objet du contrat. */
export function evenementSortie(l) {
  return {
    id: l.id,
    titre: l.titre,
    date: l.date,
    debut: l.debut ?? null,
    fin: l.fin ?? null,
    toute_journee: !!l.toute_journee,
    lieu: l.lieu ?? null,
    source: l.source,
  };
}

const err400 = (m) => new ErreurHttp(400, m);

/** Règles horaires d'un nouvel événement (communes aux fournisseurs). → { debut, fin, touteJournee } */
export function horaireEvenement({ debut = null, fin = null, toute_journee }) {
  const touteJournee = toute_journee === undefined ? !debut : toute_journee;
  if (touteJournee) return { debut: null, fin: null, touteJournee: true };
  if (!debut) throw err400("« debut » est obligatoire si l'événement n'est pas sur toute la journée");
  if (fin && enMinutes(fin) <= enMinutes(debut)) throw err400('« fin » doit être après « debut »');
  return { debut, fin, touteJournee: false };
}

/** Horaire d'une ligne après déplacement (la durée est conservée si seul le début change). → { date, debut, fin, toute_journee } */
export function horaireDeplace(l, { date, debut, fin }) {
  const nouveau = { date: date ?? l.date, debut: l.debut, fin: l.fin, toute_journee: l.toute_journee };
  if (debut) {
    const duree = l.debut && l.fin ? enMinutes(l.fin) - enMinutes(l.debut) : null;
    nouveau.debut = debut;
    nouveau.fin = fin ?? (duree && duree > 0 ? enHeure(enMinutes(debut) + duree) : null);
    nouveau.toute_journee = 0;
  } else if (fin) {
    nouveau.fin = fin;
  }
  if (!nouveau.toute_journee && nouveau.fin && enMinutes(nouveau.fin) <= enMinutes(nouveau.debut)) throw err400('« fin » doit être après « debut »');
  return nouveau;
}

/** Filtres SQL des lectures d'événements : un événement d'un flux ICS déjà présent dans Google (même UID, même jour) n'apparaît qu'une fois. */
export const SQL_SANS_DOUBLON_ICS = `NOT (source = 'ics' AND uid IS NOT NULL AND EXISTS
  (SELECT 1 FROM evenements g WHERE g.source = 'google' AND g.uid = evenements.uid AND g.date = evenements.date))`;
/** Les événements horaires des agendas travail / cours sont des plages du planning, pas des événements. */
export const SQL_PAS_UNE_PLAGE = "NOT (genre <> 'evenement' AND toute_journee = 0 AND debut IS NOT NULL)";

/** Ajoute un événement manuel (valeurs déjà nettoyées) ; règles horaires communes à la route et à l'assistant. */
export function creerEvenement(db, { titre, date, debut = null, fin = null, toute_journee, lieu = null }) {
  const h = horaireEvenement({ debut, fin, toute_journee });
  debut = h.debut;
  fin = h.fin;
  const touteJournee = h.touteJournee;
  const id = nouvelId('evt');
  db.prepare(`INSERT INTO evenements (id, titre, date, debut, fin, toute_journee, lieu, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'manuel')`).run(id, titre, date, debut, fin, touteJournee ? 1 : 0, lieu);
  return evenementSortie(db.prepare('SELECT * FROM evenements WHERE id = ?').get(id));
}

/** Supprime un événement ajouté à la main (les autres viennent d'un flux : 400). */
export function supprimerEvenement(db, id) {
  const e = db.prepare('SELECT source FROM evenements WHERE id = ?').get(id);
  if (!e) throw new ErreurHttp(404, 'événement introuvable');
  if (e.source !== 'manuel') throw err400('seuls les événements ajoutés à la main peuvent être supprimés');
  db.prepare('DELETE FROM evenements WHERE id = ?').run(id);
}

/** Déplace un événement manuel : nouvelle date et/ou nouvel horaire (la durée est conservée si seul le début change). */
export function deplacerEvenement(db, id, { date, debut, fin }) {
  const l = db.prepare('SELECT * FROM evenements WHERE id = ?').get(id);
  if (!l) throw new ErreurHttp(404, 'événement introuvable');
  if (l.source !== 'manuel') throw err400('seuls les événements ajoutés à la main peuvent être déplacés');
  const nouveau = horaireDeplace(l, { date, debut, fin });
  db.prepare('UPDATE evenements SET date = ?, debut = ?, fin = ?, toute_journee = ? WHERE id = ?')
    .run(nouveau.date, nouveau.debut, nouveau.fin, nouveau.toute_journee, id);
  return evenementSortie(db.prepare('SELECT * FROM evenements WHERE id = ?').get(id));
}

/** Ajoute une période de vacances. */
export function ajouterVacances(db, { debut, fin, libelle }) {
  if (fin < debut) throw err400('« fin » doit être le même jour ou après « debut »');
  const id = nouvelId('vac');
  libelle ??= 'Vacances';
  db.prepare('INSERT INTO vacances (id, debut, fin, libelle) VALUES (?, ?, ?, ?)').run(id, debut, fin, libelle);
  return { id, debut, fin, libelle };
}

/** Sources de plages du planning, de la plus fiable à la moins fiable : Google Agenda, puis un flux iCal. */
export const SOURCES_AGENDA = ['google', 'ics'];

/** Dernier jour couvert par une source (même hors de la fenêtre demandée) ; seulement s'il n'est pas dans le passé. */
function horizon(db, source, genre, aujourdhui) {
  const d = db.prepare("SELECT MAX(date) AS d FROM evenements WHERE source = ? AND genre = ? AND toute_journee = 0 AND debut IS NOT NULL").get(source, genre).d;
  return d && d >= aujourdhui ? d : null;
}

/** Première source qui couvre `date` (d'aujourd'hui à son dernier événement) → { source, plages } ; null si aucune. */
function plagesDeSources(sources, date, aujourdhui) {
  const s = sources.find((x) => x.jusquAu && date >= aujourdhui && date <= x.jusquAu);
  return s ? { source: s.nom, plages: (s.plages.get(date) ?? []).map((p) => ({ ...p })) } : null;
}

/** Charge en une fois tout ce qu'il faut pour calculer les jours [debut, fin]. */
export function chargerContexte(db, debut, fin, aujourdhui = dateLocale()) {
  const plages = db.prepare('SELECT date, debut, fin, libelle FROM travail_plages WHERE date BETWEEN ? AND ? ORDER BY date, debut')
    .all(debut, fin);
  const travail = new Map();
  for (const p of plages) {
    if (!travail.has(p.date)) travail.set(p.date, []);
    const plage = { debut: p.debut, fin: p.fin };
    if (p.libelle) plage.libelle = p.libelle;
    travail.get(p.date).push(plage);
  }
  const repos = new Set(db.prepare('SELECT date FROM travail_repos WHERE date BETWEEN ? AND ?').all(debut, fin).map((r) => r.date));
  const inconnus = new Set(db.prepare('SELECT date FROM travail_inconnu WHERE date BETWEEN ? AND ?').all(debut, fin).map((r) => r.date));
  const evenements = new Map();
  const lignes = db.prepare(`SELECT * FROM evenements WHERE date BETWEEN ? AND ? AND ${SQL_SANS_DOUBLON_ICS}
    ORDER BY date, toute_journee DESC, debut, titre`).all(debut, fin);
  // Plages du planning venues d'un agenda (Google, puis flux iCal), dans l'ordre de priorité des sources.
  const sources = (genre) => SOURCES_AGENDA.map((nom) => ({ nom, plages: new Map(), jusquAu: horizon(db, nom, genre, aujourdhui) }));
  const sourcesCours = sources('cours');
  const sourcesTravail = sources('travail');
  for (const l of lignes) {
    if (l.genre !== 'evenement' && !l.toute_journee && l.debut) {
      const source = (l.genre === 'cours' ? sourcesCours : sourcesTravail).find((s) => s.nom === l.source);
      if (source) {
        if (!source.plages.has(l.date)) source.plages.set(l.date, []);
        const plage = { debut: l.debut, fin: l.fin ?? enHeure(enMinutes(l.debut) + DUREE_EVENEMENT_DEFAUT), libelle: l.titre };
        if (l.lieu) plage.lieu = l.lieu;
        source.plages.get(l.date).push(plage);
        continue;
      }
    }
    if (!evenements.has(l.date)) evenements.set(l.date, []);
    evenements.get(l.date).push(evenementSortie(l));
  }
  const aJour = lireAJour(db);
  const travailJusquAu = sourcesTravail.reduce((max, s) => (s.jusquAu && (!max || s.jusquAu > max) ? s.jusquAu : max), null);
  return {
    aujourdhui,
    sourcesCours,
    sourcesTravail,
    aJourEffectif: travailJusquAu && (!aJour || travailJusquAu > aJour) ? travailJusquAu : aJour,
    cours: lireCours(db),
    aJour,
    vacances: db.prepare('SELECT debut, fin FROM vacances WHERE fin >= ? AND debut <= ?').all(debut, fin),
    travail,
    repos,
    inconnus,
    evenements,
  };
}

/**
 * Remplace le travail des dates fournies (plages, repos, jours inconnus) et fixe « à jour jusqu'au ».
 * Les dates non citées ne sont pas touchées.
 */
export function enregistrerTravail(db, { plages = [], repos = [], inconnus = [], aJour }) {
  transaction(db, () => {
    const dates = new Set([...plages.map((p) => p.date), ...repos, ...inconnus]);
    const suppr = ['travail_plages', 'travail_repos', 'travail_inconnu'].map((t) => db.prepare(`DELETE FROM ${t} WHERE date = ?`));
    for (const d of dates) for (const st of suppr) st.run(d);
    const ins = db.prepare('INSERT INTO travail_plages (date, debut, fin, libelle) VALUES (?, ?, ?, ?)');
    for (const p of plages) ins.run(p.date, p.debut, p.fin, p.libelle ?? null);
    const insRepos = db.prepare('INSERT OR IGNORE INTO travail_repos (date) VALUES (?)');
    for (const d of repos) insRepos.run(d);
    const insInconnu = db.prepare('INSERT OR IGNORE INTO travail_inconnu (date) VALUES (?)');
    for (const d of inconnus) insInconnu.run(d);
    if (aJour) ecrireParametre(db, 'travail_a_jour_jusqu_au', aJour);
  });
}

/** Fusionne des intervalles [a, b] (minutes). */
function fusionner(intervalles) {
  const tries = intervalles.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const res = [];
  for (const [a, b] of tries) {
    const der = res[res.length - 1];
    if (der && a <= der[1]) der[1] = Math.max(der[1], b);
    else res.push([a, b]);
  }
  return res;
}

/** Créneaux libres de [debut, fin] privés des intervalles occupés, ≥ CRENEAU_MIN. */
function complement(occupes, debut, fin) {
  const libres = [];
  let curseur = debut;
  for (const [a, b] of fusionner(occupes)) {
    if (b <= curseur) continue;
    if (a > curseur) libres.push([curseur, Math.min(a, fin)]);
    curseur = Math.max(curseur, b);
    if (curseur >= fin) break;
  }
  if (curseur < fin) libres.push([curseur, fin]);
  return libres.filter(([a, b]) => b - a >= CRENEAU_MIN);
}

const intervalle = (p) => [enMinutes(p.debut), enMinutes(p.fin)];

function intervalleEvenement(e) {
  if (e.toute_journee || !e.debut) return null;
  const a = enMinutes(e.debut);
  const b = e.fin ? enMinutes(e.fin) : a + DUREE_EVENEMENT_DEFAUT;
  return [a, Math.max(b, a)];
}

/** Intervalles occupés d'un jour, en minutes depuis minuit : cours et travail avec leurs trajets, événements horaires. */
export function intervallesOccupes(cours, travail, evenements) {
  const occupes = [];
  for (const p of [...cours, ...travail]) {
    const [a, b] = intervalle(p);
    occupes.push([a - TRAJET_MIN, b + TRAJET_MIN]);
  }
  for (const e of evenements) {
    const i = intervalleEvenement(e);
    if (i) occupes.push(i);
  }
  return occupes;
}

/** Calcule un JourPlanning. */
export function calculerJour(ctx, date) {
  const vacances = ctx.vacances.some((v) => v.debut <= date && date <= v.fin);
  // Cours — 1. agenda Google « cours », 2. flux iCal « cours » (d'aujourd'hui à leur dernier événement, ils remplacent
  // les horaires fixes et les vacances n'y changent rien), 3. horaires fixes (réglages), sans cours pendant les vacances.
  const coursAgenda = plagesDeSources(ctx.sourcesCours, date, ctx.aujourdhui);
  const cours = coursAgenda
    ? coursAgenda.plages
    : vacances ? [] : (ctx.cours[JOURS[jourSemaine(date)]] ?? []).map((p) => ({ ...p }));
  const coursSource = coursAgenda?.source ?? 'fixe';

  // Travail — 1. agenda Google « travail », 2. flux iCal « travail », 3. page Notion « Emploi du temps », 4. inconnu.
  let travailStatut;
  let travailSource = null;
  let travail = [];
  const travailAgenda = plagesDeSources(ctx.sourcesTravail, date, ctx.aujourdhui);
  if (travailAgenda) {
    travail = travailAgenda.plages;
    travailStatut = travail.length ? 'connu' : 'repos';
    travailSource = travailAgenda.source;
  } else if (!ctx.aJour || date > ctx.aJour || ctx.inconnus?.has(date)) {
    travailStatut = 'inconnu';
  } else if (ctx.repos.has(date)) {
    travailStatut = 'repos';
    travailSource = 'notion';
  } else {
    travail = (ctx.travail.get(date) ?? []).map((p) => ({ ...p }));
    travailStatut = travail.length ? 'connu' : 'repos';
    travailSource = 'notion';
  }
  const evenements = ctx.evenements.get(date) ?? [];

  const creneaux = complement(intervallesOccupes(cours, travail, evenements), JOURNEE_DEBUT, JOURNEE_FIN).map(([a, b]) => ({ debut: enHeure(a), fin: enHeure(b) }));

  let charge;
  if (travailStatut === 'inconnu') charge = 'inconnue';
  else if (!cours.length && !travail.length) charge = 'vide';
  else {
    const finMax = Math.max(...[...cours, ...travail].map((p) => enMinutes(p.fin)));
    const bloc2h = creneaux.some((c) => enMinutes(c.fin) - enMinutes(c.debut) >= 120);
    charge = (cours.length && travail.length && !bloc2h) || finMax > 20 * 60 ? 'tres_pleine' : 'chargee';
  }

  return {
    date,
    libelle: libelleDate(date),
    vacances,
    cours,
    cours_source: coursSource,
    travail_statut: travailStatut,
    travail_source: travailSource,
    travail,
    evenements,
    creneaux_libres: creneaux,
    charge,
  };
}

/** Jours [debut, debut + n - 1]. */
export function calculerJours(db, debut, n, aujourdhui = dateLocale()) {
  const fin = ajouterJours(debut, n - 1);
  const ctx = chargerContexte(db, debut, fin, aujourdhui);
  const jours = [];
  for (let i = 0; i < n; i++) jours.push(calculerJour(ctx, ajouterJours(debut, i)));
  return { aJour: ctx.aJourEffectif, jours };
}

// ---------------------------------------------------------------------------
// Statut actuel

/** Titre d'une plage s'il apporte quelque chose (pas « Cours » ni « Travail »), sinon null. */
function titreUtile(p) {
  const t = String(p.libelle ?? '').trim();
  const nu = t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return t && nu !== 'cours' && nu !== 'travail' ? t : null;
}

/** Activités datées d'un jour : cours, travail, événements horaires. */
function activites(jour) {
  const liste = [];
  for (const p of jour.cours) liste.push({ type: 'cours', nom: 'cours', titre: titreUtile(p), lieu: p.lieu ?? null, debut: enMinutes(p.debut), fin: enMinutes(p.fin), trajet: true });
  for (const p of jour.travail) liste.push({ type: 'travail', nom: 'travail', titre: titreUtile(p), lieu: p.lieu ?? null, debut: enMinutes(p.debut), fin: enMinutes(p.fin), trajet: true });
  for (const e of jour.evenements) {
    const i = intervalleEvenement(e);
    if (i) liste.push({ type: 'evenement', nom: e.titre, debut: i[0], fin: i[1], trajet: false });
  }
  const ordre = { cours: 0, travail: 1, evenement: 2 };
  return liste.sort((a, b) => a.debut - b.debut || ordre[a.type] - ordre[b.type]);
}

const majuscule = (s) => (s ? s[0].toLocaleUpperCase('fr') + s.slice(1) : s);
const LIBELLES = { cours: 'En cours', travail: 'Au travail', trajet: 'En trajet', libre: 'Libre', nuit: 'Nuit' };

/**
 * Statut à l'instant `maintenant`. `jour` = JourPlanning d'aujourd'hui, `demain` = celui du lendemain.
 * → { type, libelle, lieu (salle du cours ou lieu du travail en cours, sinon null), depuis, jusqu_a, suite }
 */
export function statutActuel(jour, demain, maintenant) {
  const t = minutesDuJour(maintenant);
  const acts = activites(jour);

  // Intervalles de trajet (30 min avant / après chaque cours ou travail), hors activités.
  const trajets = complementDans(
    fusionner(acts.filter((a) => a.trajet).flatMap((a) => [[a.debut - TRAJET_MIN, a.debut], [a.fin, a.fin + TRAJET_MIN]])),
    fusionner(acts.map((a) => [a.debut, a.fin])),
  );

  const enCours = acts.find((a) => a.debut <= t && t < a.fin);
  const trajet = enCours ? null : trajets.find(([a, b]) => a <= t && t < b);

  let type;
  let libelle;
  let depuis;
  let jusqua;
  if (enCours) {
    type = enCours.type;
    libelle = type === 'evenement' ? enCours.nom : `${LIBELLES[type]}${enCours.titre ? ` · ${enCours.titre}` : ''}`;
    depuis = enCours.debut;
    jusqua = enCours.fin;
  } else if (trajet) {
    type = 'trajet';
    libelle = LIBELLES.trajet;
    [depuis, jusqua] = trajet;
  } else if (t < JOURNEE_DEBUT || t >= NUIT_DEBUT) {
    const avant = t < JOURNEE_DEBUT;
    const cible = avant ? jour : demain;
    const premiere = activites(cible)[0];
    let suite;
    if (premiere) suite = `${avant ? "Aujourd'hui" : 'Demain'} : ${premiere.nom} à ${libelleHeure(enHeure(premiere.debut))}`;
    else if (cible.travail_statut === 'inconnu') suite = `${avant ? "Aujourd'hui" : 'Demain'} : planning de travail inconnu`;
    else suite = `${avant ? "Aujourd'hui" : 'Demain'} : rien de prévu`;
    return { type: 'nuit', libelle: LIBELLES.nuit, lieu: null, depuis: '22:30', jusqu_a: '07:00', suite };
  } else {
    type = 'libre';
    libelle = LIBELLES.libre;
    const occupes = fusionner([...acts.map((a) => [a.debut, a.fin]), ...trajets]);
    depuis = JOURNEE_DEBUT;
    jusqua = NUIT_DEBUT;
    for (const [a, b] of occupes) {
      if (b <= t) depuis = Math.max(depuis, b);
      else if (a > t) { jusqua = Math.min(jusqua, a); break; }
    }
  }

  // Suite : prochain créneau libre puis prochaine activité.
  const prochaine = acts.find((a) => a.debut >= jusqua && a.debut > t);
  let suite;
  if (type === 'libre') {
    suite = prochaine ? `${majuscule(prochaine.nom)} à ${libelleHeure(enHeure(prochaine.debut))}` : "Rien d'autre aujourd'hui";
  } else {
    const libre = jour.creneaux_libres.find((c) => enMinutes(c.debut) >= jusqua
      && (!prochaine || enMinutes(c.debut) < prochaine.debut));
    const morceaux = [];
    if (libre) morceaux.push(`Libre de ${libelleHeure(libre.debut)} à ${libelleHeure(libre.fin)}`);
    if (prochaine) morceaux.push(`${morceaux.length ? 'puis ' : ''}${morceaux.length ? prochaine.nom : majuscule(prochaine.nom)} à ${libelleHeure(enHeure(prochaine.debut))}`);
    suite = morceaux.length ? morceaux.join(', ') : "Rien d'autre aujourd'hui";
  }
  return { type, libelle, lieu: enCours?.lieu ?? null, depuis: enHeure(depuis), jusqu_a: enHeure(Math.min(jusqua, 23 * 60 + 59)), suite };
}

/** Intervalles `a` privés des intervalles `b` (tous fusionnés). */
function complementDans(a, b) {
  const res = [];
  for (const [x, y] of a) {
    let morceaux = [[x, y]];
    for (const [p, q] of b) {
      morceaux = morceaux.flatMap(([m, n]) => {
        if (q <= m || p >= n) return [[m, n]];
        const r = [];
        if (p > m) r.push([m, p]);
        if (q < n) r.push([q, n]);
        return r;
      });
    }
    res.push(...morceaux);
  }
  return res.filter(([x, y]) => y > x);
}

/** Phrase courte du statut pour le widget : « Au travail jusqu'à 12 h 30 ». */
export function statutCourt(statut) {
  if (statut.type === 'nuit') return 'Nuit';
  return `${statut.libelle} jusqu'à ${libelleHeure(statut.jusqu_a)}`;
}

// ---------------------------------------------------------------------------
// Prochains éléments

/** Les `max` prochains cours / travail / événements à partir de maintenant (jours fournis, triés). */
export function prochainsElements(jours, maintenant, max = 6) {
  const aujourdhui = dateLocale(maintenant);
  const items = [];
  const ordre = { cours: 0, travail: 1, evenement: 2 };
  for (const j of jours) {
    for (const p of j.cours) items.push({ type: 'cours', titre: p.libelle || 'Cours', date: j.date, debut: p.debut, fin: p.fin, lieu: p.lieu ?? null });
    for (const p of j.travail) items.push({ type: 'travail', titre: p.libelle || 'Travail', date: j.date, debut: p.debut, fin: p.fin, lieu: p.lieu ?? null });
    for (const e of j.evenements) {
      items.push({ type: 'evenement', titre: e.titre, date: j.date, debut: e.toute_journee ? null : e.debut, fin: e.toute_journee ? null : e.fin, lieu: e.lieu ?? null });
    }
  }
  return items
    .filter((i) => (i.debut ? instantLocal(i.date, i.debut) >= maintenant : i.date >= aujourdhui))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.debut ?? '').localeCompare(b.debut ?? '') || ordre[a.type] - ordre[b.type])
    .slice(0, max)
    .map((i) => ({
      ...i,
      dans: i.debut
        ? libelleDans(maintenant, instantLocal(i.date, i.debut), i.date)
        : i.date === aujourdhui ? "aujourd'hui" : libelleDans(maintenant, instantLocal(i.date, '00:00'), i.date),
    }));
}

/** « Cours à 14 h », « Travail demain à 9 h 30 », « Concert lundi 30 novembre à 20 h ». */
export function prochainCourt(item, maintenant) {
  if (!item) return null;
  const aujourdhui = dateLocale(maintenant);
  const quand = item.date === aujourdhui ? '' : item.date === ajouterJours(aujourdhui, 1) ? ' demain' : ` ${libelleDate(item.date)}`;
  const heure = item.debut ? ` à ${libelleHeure(item.debut)}` : '';
  return `${majuscule(item.titre)}${quand}${heure}`;
}
