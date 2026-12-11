// Lecture de Google Agenda (compte de service) : fenêtre -7 / +120 jours, une passe par agenda configuré
// (principal = événements, travail et cours = plages du planning).
// - L'id local d'un événement connu est conservé (clé : google_agenda + google_id + date).
// - Un agenda en erreur garde ses événements précédents.
// - Une écriture faite pendant la lecture n'est jamais écrasée par une liste lue avant elle (voir `ecrireGoogle`).
import { nouvelId, transaction } from './db.js';
import { ajouterJours, dateLocale, ecartJours, heureLocale, instantLocal } from './dates.js';
import { ErreurGoogle, corpsEvenement } from './google.js';

export const JOURS_PASSES = 7;
export const JOURS_FUTURS = 120;
const GENRES = { principal: 'evenement', travail: 'travail', cours: 'cours' };
const TENTATIVES = 3;

const etats = new WeakMap();
function etat(db) {
  if (!etats.has(db)) etats.set(db, { version: 0, actives: 0 });
  return etats.get(db);
}

/**
 * Enveloppe toute écriture Google (appel + mise à jour locale). Tant qu'elle dure, ou si elle a eu lieu pendant une lecture,
 * la lecture jette sa liste et recommence au lieu de l'appliquer.
 */
export async function ecrireGoogle(db, fn) {
  const e = etat(db);
  e.version++;
  e.actives++;
  try {
    return await fn();
  } finally {
    e.actives--;
    e.version++;
  }
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function attendreCalme(db) {
  const e = etat(db);
  for (let i = 0; e.actives > 0 && i < 600; i++) await pause(25);
}

/** Événement Google → lignes quotidiennes (même découpage que ics.js). Ignore annulés et refusés. */
export function lignesDepuisGoogle(ev, { de, a }) {
  if (!ev || ev.status === 'cancelled') return [];
  if ((ev.attendees ?? []).some((p) => p?.self && p.responseStatus === 'declined')) return [];
  const base = { google_id: ev.id, uid: ev.iCalUID ?? null, titre: String(ev.summary || '(sans titre)').slice(0, 300), lieu: ev.location ? String(ev.location).slice(0, 300) : null };
  const lignes = [];
  if (ev.start?.date) {
    const premier = ev.start.date;
    const nbJours = Math.min(Math.max(1, ev.end?.date ? ecartJours(premier, ev.end.date) : 1), 31); // fin exclusive chez Google
    for (let i = 0; i < nbJours; i++) {
      const date = ajouterJours(premier, i);
      if (date < de || date > a) continue;
      lignes.push({ ...base, date, debut: null, fin: null, toute_journee: 1 });
    }
    return lignes;
  }
  if (!ev.start?.dateTime) return [];
  const debut = new Date(ev.start.dateTime);
  if (Number.isNaN(debut.getTime())) return [];
  let fin = ev.end?.dateTime ? new Date(ev.end.dateTime) : null;
  if (fin && (Number.isNaN(fin.getTime()) || fin <= debut)) fin = null;
  const jourDebut = dateLocale(debut);
  const jourFin = fin ? dateLocale(new Date(fin.getTime() - 1)) : jourDebut;
  const nbJours = Math.min(ecartJours(jourDebut, jourFin), 30);
  for (let i = 0; i <= nbJours; i++) {
    const date = ajouterJours(jourDebut, i);
    if (date < de || date > a) continue;
    const h1 = i === 0 ? heureLocale(debut) : '00:00';
    const h2 = !fin ? null : i === nbJours ? (dateLocale(fin) === date ? heureLocale(fin) : '23:59') : '23:59';
    lignes.push({ ...base, date, debut: h1, fin: h2, toute_journee: 0 });
  }
  return lignes;
}

/** Remplace les lignes d'un agenda par la liste lue, en gardant les ids locaux. */
function appliquer(db, calendrier, genre, lignes) {
  transaction(db, () => {
    const anciennes = db.prepare("SELECT * FROM evenements WHERE source = 'google' AND google_agenda = ? AND genre = ? AND google_a_pousser = 0").all(calendrier, genre);
    const parCle = new Map();
    for (const l of anciennes) {
      const cle = `${l.google_id}|${l.date}`;
      if (!parCle.has(cle)) parCle.set(cle, l);
    }
    const gardees = new Set();
    const maj = db.prepare('UPDATE evenements SET titre = ?, debut = ?, fin = ?, toute_journee = ?, lieu = ?, uid = ? WHERE id = ?');
    const ins = db.prepare(`INSERT INTO evenements (id, titre, date, debut, fin, toute_journee, lieu, source, uid, google_id, google_agenda, genre)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'google', ?, ?, ?, ?)`);
    const vues = new Set();
    for (const l of lignes) {
      const cle = `${l.google_id}|${l.date}`;
      if (vues.has(cle)) continue; // doublon dans la liste lue
      vues.add(cle);
      const connue = parCle.get(cle);
      if (connue) {
        gardees.add(connue.id);
        maj.run(l.titre, l.debut, l.fin, l.toute_journee, l.lieu, l.uid, connue.id);
      } else {
        ins.run(nouvelId('evt'), l.titre, l.date, l.debut, l.fin, l.toute_journee, l.lieu, l.uid, l.google_id, calendrier, genre);
      }
    }
    for (const l of anciennes) if (!gardees.has(l.id)) db.prepare('DELETE FROM evenements WHERE id = ?').run(l.id);
  });
}

/** Envoie à Google les événements gardés en local pendant une panne (id choisi à l'avance : un 409 = déjà créé). */
async function pousserEnAttente(db, client, principal, erreurs) {
  if (!principal) return;
  const lignes = db.prepare("SELECT * FROM evenements WHERE source = 'google' AND google_a_pousser = 1").all();
  for (const l of lignes) {
    try {
      await ecrireGoogle(db, async () => {
        const cible = db.prepare('SELECT * FROM evenements WHERE id = ?').get(l.id);
        if (!cible || !cible.google_a_pousser) return;
        try {
          await client.creer(principal, { id: cible.google_id, ...corpsEvenement(cible) });
        } catch (e) {
          if (!(e instanceof ErreurGoogle && e.nature === 'conflit')) throw e;
        }
        db.prepare('UPDATE evenements SET google_a_pousser = 0, google_agenda = ? WHERE id = ?').run(principal, l.id);
      });
    } catch (e) {
      erreurs.push(`envoi de « ${l.titre} » : ${e.message}`);
    }
  }
}

/**
 * Synchronise les agendas configurés. `google` : { agendas: { principal, travail, cours } }.
 * → { le, ok, erreurs, nombre, agendas: { principal?: { ok, nombre, erreur? }, … } }
 */
export async function synchroniserGoogle(db, google, client, { maintenant = new Date() } = {}) {
  const aujourdhui = dateLocale(maintenant);
  const de = ajouterJours(aujourdhui, -JOURS_PASSES);
  const a = ajouterJours(aujourdhui, JOURS_FUTURS);
  const timeMin = instantLocal(de).toISOString();
  const timeMax = instantLocal(ajouterJours(a, 1)).toISOString();
  const agendas = {};
  const erreurs = [];
  let nombre = 0;
  const configures = Object.entries(GENRES).filter(([cle]) => google.agendas?.[cle]);

  await pousserEnAttente(db, client, google.agendas?.principal, erreurs);

  for (const [cle, genre] of configures) {
    const calendrier = google.agendas[cle];
    try {
      let lignes = null;
      for (let essai = 0; essai < TENTATIVES && !lignes; essai++) {
        await attendreCalme(db);
        const version = etat(db).version;
        const items = await client.listerEvenements(calendrier, timeMin, timeMax);
        // Une écriture a eu lieu pendant la lecture : la liste est peut-être périmée, on la relit.
        if (etat(db).version !== version || etat(db).actives > 0) continue;
        lignes = items.flatMap((ev) => lignesDepuisGoogle(ev, { de, a }));
      }
      if (!lignes) {
        agendas[cle] = { ok: true, nombre: 0, ignore: true }; // trop d'écritures en cours : on garde l'existant, prochain passage dans 5 min
        continue;
      }
      appliquer(db, calendrier, genre, lignes);
      agendas[cle] = { ok: true, nombre: lignes.length };
      nombre += lignes.length;
    } catch (e) {
      const message = e?.message ?? String(e);
      agendas[cle] = { ok: false, nombre: 0, erreur: message };
      erreurs.push(`agenda ${cle} : ${message}`);
    }
  }

  // Agendas retirés de la configuration (ou changés) : leurs événements disparaissent. Les envois en attente restent.
  const ids = configures.map(([cle]) => google.agendas[cle]);
  const clauses = ids.length ? `AND NOT (google_agenda IN (${ids.map(() => '?').join(',')}) AND genre IN (${configures.map(() => '?').join(',')}))` : '';
  db.prepare(`DELETE FROM evenements WHERE source = 'google' AND google_a_pousser = 0 ${clauses}`).run(...ids, ...configures.map(([, g]) => g));

  return { le: maintenant.toISOString(), ok: erreurs.length === 0, erreurs, nombre, agendas };
}

