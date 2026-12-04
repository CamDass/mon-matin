// Calcul du planning : cours fixes, vacances, travail, événements, créneaux libres, charge,
// statut actuel et prochains éléments.
import { ecrireParametre, lireParametre, transaction } from './db.js';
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

/** Charge en une fois tout ce qu'il faut pour calculer les jours [debut, fin]. */
export function chargerContexte(db, debut, fin) {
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
  const lignes = db.prepare(`SELECT * FROM evenements WHERE date BETWEEN ? AND ?
    ORDER BY date, toute_journee DESC, debut, titre`).all(debut, fin);
  for (const l of lignes) {
    if (!evenements.has(l.date)) evenements.set(l.date, []);
    evenements.get(l.date).push(evenementSortie(l));
  }
  return {
    cours: lireCours(db),
    aJour: lireAJour(db),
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

/** Calcule un JourPlanning. */
export function calculerJour(ctx, date) {
  const vacances = ctx.vacances.some((v) => v.debut <= date && date <= v.fin);
  const cours = vacances ? [] : (ctx.cours[JOURS[jourSemaine(date)]] ?? []).map((p) => ({ ...p }));

  let travailStatut;
  let travail = [];
  if (!ctx.aJour || date > ctx.aJour || ctx.inconnus?.has(date)) {
    travailStatut = 'inconnu';
  } else if (ctx.repos.has(date)) {
    travailStatut = 'repos';
  } else {
    travail = (ctx.travail.get(date) ?? []).map((p) => ({ ...p }));
    travailStatut = travail.length ? 'connu' : 'repos';
  }
  const evenements = ctx.evenements.get(date) ?? [];

  const occupes = [];
  for (const p of [...cours, ...travail]) {
    const [a, b] = intervalle(p);
    occupes.push([a - TRAJET_MIN, b + TRAJET_MIN]);
  }
  for (const e of evenements) {
    const i = intervalleEvenement(e);
    if (i) occupes.push(i);
  }
  const creneaux = complement(occupes, JOURNEE_DEBUT, JOURNEE_FIN).map(([a, b]) => ({ debut: enHeure(a), fin: enHeure(b) }));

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
    travail_statut: travailStatut,
    travail,
    evenements,
    creneaux_libres: creneaux,
    charge,
  };
}

/** Jours [debut, debut + n - 1]. */
export function calculerJours(db, debut, n) {
  const fin = ajouterJours(debut, n - 1);
  const ctx = chargerContexte(db, debut, fin);
  const jours = [];
  for (let i = 0; i < n; i++) jours.push(calculerJour(ctx, ajouterJours(debut, i)));
  return { aJour: ctx.aJour, jours };
}

// ---------------------------------------------------------------------------
// Statut actuel

/** Activités datées d'un jour : cours, travail, événements horaires. */
function activites(jour) {
  const liste = [];
  for (const p of jour.cours) liste.push({ type: 'cours', nom: 'cours', debut: enMinutes(p.debut), fin: enMinutes(p.fin), trajet: true });
  for (const p of jour.travail) liste.push({ type: 'travail', nom: 'travail', debut: enMinutes(p.debut), fin: enMinutes(p.fin), trajet: true });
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
 * → { type, libelle, depuis, jusqu_a, suite }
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
    libelle = type === 'evenement' ? enCours.nom : LIBELLES[type];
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
    return { type: 'nuit', libelle: LIBELLES.nuit, depuis: '22:30', jusqu_a: '07:00', suite };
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
  return { type, libelle, depuis: enHeure(depuis), jusqu_a: enHeure(Math.min(jusqua, 23 * 60 + 59)), suite };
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
    for (const p of j.cours) items.push({ type: 'cours', titre: p.libelle || 'Cours', date: j.date, debut: p.debut, fin: p.fin, lieu: null });
    for (const p of j.travail) items.push({ type: 'travail', titre: p.libelle || 'Travail', date: j.date, debut: p.debut, fin: p.fin, lieu: null });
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
