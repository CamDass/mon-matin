// Parseur iCalendar minimal : VEVENT, DTSTART / DTEND (TZID, UTC « Z », flottant ou date seule),
// DURATION simple, RRULE FREQ=WEEKLY (INTERVAL, UNTIL, COUNT, BYDAY), EXDATE, RECURRENCE-ID, STATUS:CANCELLED.
// Les autres règles de répétition sont ignorées proprement (seule la première occurrence est gardée).
import { ajouterJours, dateLocale, ecartJours, heureLocale, instantLocal, jourSemaine } from './dates.js';

const MAX_OCCURRENCES = 1000;
const JOURS_ICS = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

/** Déplie les lignes (RFC 5545 §3.1) et découpe en propriétés { nom, params, valeur }. */
function lignes(texte) {
  const brut = texte.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const res = [];
  for (const l of brut) {
    if (!l.trim()) continue;
    // Séparateur nom/params ↔ valeur : premier « : » hors guillemets.
    let i = 0;
    let guillemets = false;
    for (; i < l.length; i++) {
      if (l[i] === '"') guillemets = !guillemets;
      else if (l[i] === ':' && !guillemets) break;
    }
    if (i >= l.length) continue;
    const [nom, ...parts] = l.slice(0, i).split(';');
    const params = {};
    for (const p of parts) {
      const k = p.indexOf('=');
      if (k > 0) params[p.slice(0, k).toUpperCase()] = p.slice(k + 1).replace(/^"|"$/g, '');
    }
    res.push({ nom: nom.toUpperCase(), params, valeur: l.slice(i + 1) });
  }
  return res;
}

function desechapper(v) {
  return v.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1').trim();
}

/**
 * Lit une valeur de date iCal → { date: Date, toute_journee: bool }.
 * TZID quelconque : l'heure est lue comme heure locale Europe/Paris (cas de Google Agenda pour un agenda français).
 */
function lireDate(prop) {
  const v = prop.valeur.trim();
  let m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (m || prop.params.VALUE === 'DATE') {
    m = m ?? /^(\d{4})(\d{2})(\d{2})/.exec(v);
    if (!m) return null;
    return { date: new Date(+m[1], +m[2] - 1, +m[3]), toute_journee: true };
  }
  m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(v);
  if (!m) return null;
  const [, a, mo, j, h, mi, s = '0', z] = m;
  const date = z
    ? new Date(Date.UTC(+a, +mo - 1, +j, +h, +mi, +s))
    : new Date(+a, +mo - 1, +j, +h, +mi, +s);
  return Number.isNaN(date.getTime()) ? null : { date, toute_journee: false };
}

function lireDuree(v) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m) return null;
  const [, signe, w = 0, d = 0, h = 0, mi = 0, s = 0] = m;
  const ms = ((((+w * 7 + +d) * 24 + +h) * 60 + +mi) * 60 + +s) * 1000;
  return signe === '-' ? -ms : ms;
}

function lireRrule(v) {
  const r = {};
  for (const p of v.split(';')) {
    const [k, val] = p.split('=');
    if (k && val !== undefined) r[k.toUpperCase()] = val;
  }
  return r;
}

/** Analyse un texte iCal → liste brute de VEVENT. */
export function analyserIcs(texte) {
  const evenements = [];
  let courant = null;
  let profondeur = 0; // composants imbriqués (VALARM…) à ignorer
  for (const p of lignes(String(texte))) {
    if (p.nom === 'BEGIN') {
      if (p.valeur.toUpperCase() === 'VEVENT' && !courant) { courant = { exdates: [] }; continue; }
      if (courant) profondeur++;
      continue;
    }
    if (p.nom === 'END') {
      if (courant && profondeur > 0) { profondeur--; continue; }
      if (courant && p.valeur.toUpperCase() === 'VEVENT') {
        if (courant.debut) evenements.push(courant);
        courant = null;
      }
      continue;
    }
    if (!courant || profondeur > 0) continue;
    switch (p.nom) {
      case 'UID': courant.uid = p.valeur.trim(); break;
      case 'SUMMARY': courant.titre = desechapper(p.valeur); break;
      case 'LOCATION': courant.lieu = desechapper(p.valeur) || null; break;
      case 'DESCRIPTION': courant.description = desechapper(p.valeur) || null; break;
      case 'STATUS': courant.statut = p.valeur.trim().toUpperCase(); break;
      case 'DTSTART': courant.debut = lireDate(p); break;
      case 'DTEND': courant.fin = lireDate(p); break;
      case 'DURATION': courant.duree = lireDuree(p.valeur); break;
      case 'RRULE': courant.rrule = lireRrule(p.valeur); break;
      case 'RECURRENCE-ID': courant.recurrenceId = lireDate(p); break;
      case 'EXDATE':
        for (const v of p.valeur.split(',')) {
          const d = lireDate({ params: p.params, valeur: v });
          if (d) courant.exdates.push(d.date.getTime());
        }
        break;
      default: break;
    }
  }
  return evenements;
}

/** Dates de début des occurrences d'un VEVENT (instants), bornées à `jusqua`. */
function occurrences(ev, depuis, jusqua) {
  const debut = ev.debut.date;
  const r = ev.rrule;
  if (!r || r.FREQ !== 'WEEKLY') return [debut]; // autres fréquences : première occurrence seulement

  const intervalleSemaines = Math.max(1, Number.parseInt(r.INTERVAL ?? '1', 10) || 1);
  const compte = r.COUNT ? Number.parseInt(r.COUNT, 10) : Infinity;
  const until = r.UNTIL ? lireDate({ params: {}, valeur: r.UNTIL }) : null;
  // UNTIL est inclusif ; une date seule couvre toute la journée.
  const jusquaRegle = until ? new Date(until.date.getTime() + (until.toute_journee ? 86400000 - 1 : 0)) : null;
  const jourDebut = dateLocale(debut);
  const heure = heureLocale(debut);
  const jours = r.BYDAY
    ? r.BYDAY.split(',').map((j) => JOURS_ICS[j.trim().slice(-2).toUpperCase()]).filter((j) => j !== undefined)
    : [jourSemaine(jourDebut)];
  // Lundi de la semaine de DTSTART (WKST=MO).
  const lundi = ajouterJours(jourDebut, -((jourSemaine(jourDebut) + 6) % 7));
  const res = [];
  let n = 0;
  for (let semaine = 0; res.length < MAX_OCCURRENCES && semaine <= 5200; semaine += intervalleSemaines) {
    const baseSemaine = ajouterJours(lundi, semaine * 7);
    if (instantLocal(baseSemaine) > jusqua) break;
    const candidats = jours.map((j) => ajouterJours(baseSemaine, (j + 6) % 7)).sort();
    for (const d of candidats) {
      if (d < jourDebut) continue;
      const instant = ev.debut.toute_journee ? instantLocal(d) : instantLocal(d, heure);
      if (jusquaRegle && instant > jusquaRegle) return res;
      if (n >= compte) return res;
      n++;
      if (instant >= depuis) res.push(instant);
    }
  }
  return res;
}

/**
 * Événements quotidiens tirés d'un texte iCal, entre deux dates (AAAA-MM-JJ) incluses.
 * → [{ uid, titre, date, debut, fin, toute_journee, lieu, description }]
 */
export function evenementsDepuisIcs(texte, { de, a }) {
  const bruts = analyserIcs(texte);
  const limite = instantLocal(ajouterJours(a, 1));
  const depuis = instantLocal(ajouterJours(de, -31)); // marge pour les événements sur plusieurs jours
  // Exceptions (RECURRENCE-ID) : retirent l'occurrence d'origine de la série.
  const remplacees = new Map();
  for (const ev of bruts) {
    if (ev.recurrenceId && ev.uid) {
      if (!remplacees.has(ev.uid)) remplacees.set(ev.uid, new Set());
      remplacees.get(ev.uid).add(ev.recurrenceId.date.getTime());
    }
  }
  const res = [];
  for (const ev of bruts) {
    if (ev.statut === 'CANCELLED') continue;
    let duree;
    if (ev.fin) duree = ev.fin.date.getTime() - ev.debut.date.getTime();
    else if (ev.duree != null) duree = ev.duree;
    else duree = ev.debut.toute_journee ? 86400000 : null;
    const exclues = new Set(ev.exdates);
    const remplacement = !ev.recurrenceId && ev.uid ? remplacees.get(ev.uid) : null;
    for (const debut of occurrences(ev, depuis, limite)) {
      if (exclues.has(debut.getTime()) || remplacement?.has(debut.getTime())) continue;
      const titre = ev.titre || '(sans titre)';
      if (ev.debut.toute_journee) {
        const premier = dateLocale(debut);
        const nbJours = Math.max(1, Math.round((duree ?? 86400000) / 86400000));
        for (let i = 0; i < Math.min(nbJours, 31); i++) {
          const date = ajouterJours(premier, i);
          if (date < de || date > a) continue;
          res.push({ uid: ev.uid ?? null, titre, date, debut: null, fin: null, toute_journee: true, lieu: ev.lieu ?? null, description: ev.description ?? null });
        }
        continue;
      }
      const fin = duree != null && duree > 0 ? new Date(debut.getTime() + duree) : null;
      const jourDebut = dateLocale(debut);
      const jourFin = fin ? dateLocale(new Date(fin.getTime() - 1)) : jourDebut;
      const nbJours = Math.min(ecartJours(jourDebut, jourFin), 30);
      for (let i = 0; i <= nbJours; i++) {
        const date = ajouterJours(jourDebut, i);
        if (date < de || date > a) continue;
        const h1 = i === 0 ? heureLocale(debut) : '00:00';
        const h2 = !fin ? null : i === nbJours ? (dateLocale(fin) === date ? heureLocale(fin) : '23:59') : '23:59';
        res.push({ uid: ev.uid ?? null, titre, date, debut: h1, fin: h2, toute_journee: false, lieu: ev.lieu ?? null, description: ev.description ?? null });
      }
    }
  }
  return res.sort((x, y) => x.date.localeCompare(y.date) || (x.debut ?? '').localeCompare(y.debut ?? ''));
}
