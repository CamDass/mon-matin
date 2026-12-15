// Rafraîchissement des flux iCal : fetch natif, 15 s max par flux, erreurs gardées et non bloquantes.
// Un flux a un type : « evenement » (agenda comme les autres), « cours » ou « travail » (plages du planning).
// Chaque flux lu avec succès remplace ses événements précédents ; un flux en erreur garde les siens.
import crypto from 'node:crypto';
import { nouvelId, transaction } from './db.js';
import { ajouterJours, dateLocale } from './dates.js';
import { evenementsDepuisIcs } from './ics.js';
import { evenementCours } from './ics-cours.js';

export const DELAI_MS = 15_000;
export const JOURS_PASSES = 7;
export const JOURS_FUTURS = 120;
export const GENRES_FLUX = ['evenement', 'cours', 'travail'];

/** Empreinte courte d'une URL (l'URL secrète n'est jamais stockée ni journalisée). */
export function empreinte(url) {
  return crypto.createHash('sha256').update(urlNormalisee(url)).digest('hex').slice(0, 16);
}

/** « webcal:// » se lit en https. */
export const urlNormalisee = (url) => String(url).trim().replace(/^webcal:\/\//i, 'https://');

function hoteMasque(url) {
  try {
    return new URL(url).host;
  } catch {
    return 'adresse invalide';
  }
}

/** Une URL (texte) ou { url, genre, nom, id } → { url, genre, nom, id }. */
function fluxNormalise(f, i) {
  const o = typeof f === 'string' ? { url: f } : f;
  const url = urlNormalisee(o.url);
  return {
    id: o.id ?? null,
    url,
    genre: GENRES_FLUX.includes(o.genre) ? o.genre : 'evenement',
    nom: o.nom || `flux ${i + 1}`,
  };
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {(string|{url:string, genre?:string, nom?:string, id?:string})[]} flux
 * @param {{fetch?:typeof fetch, maintenant?:Date}} [options]
 * @returns {Promise<{ok:true, evenements:number, erreurs:string[], parFlux:{id:string|null, ok:boolean, nombre:number, erreur?:string}[]}>}
 */
export async function rafraichirAgenda(db, flux, options = {}) {
  const liste = flux.map(fluxNormalise);
  // Flux retirés de la configuration : leurs événements disparaissent (aussi quand il n'en reste plus aucun).
  const connus = liste.map((f) => empreinte(f.url));
  db.prepare(`DELETE FROM evenements WHERE source = 'ics' AND (flux IS NULL OR flux NOT IN (${connus.map(() => '?').join(',')}))`)
    .run(...connus);
  if (!liste.length) return { ok: true, evenements: 0, erreurs: ['aucun flux iCal configuré'], parFlux: [] };

  const lire = options.fetch ?? globalThis.fetch;
  const aujourdhui = dateLocale(options.maintenant ?? new Date());
  const de = ajouterJours(aujourdhui, -JOURS_PASSES);
  const a = ajouterJours(aujourdhui, JOURS_FUTURS);
  const erreurs = [];
  const parFlux = [];
  let total = 0;

  await Promise.all(liste.map(async (f, i) => {
    const nom = `${f.nom} (${hoteMasque(f.url)})`;
    try {
      const rep = await lire(f.url, { signal: AbortSignal.timeout(DELAI_MS), headers: { Accept: 'text/calendar, */*' } });
      if (!rep.ok) throw new Error(`HTTP ${rep.status}`);
      const texte = await rep.text();
      if (!/BEGIN:VCALENDAR/i.test(texte)) throw new Error("la réponse n'est pas un calendrier iCal");
      let evenements = evenementsDepuisIcs(texte, { de, a });
      if (f.genre === 'cours') evenements = evenements.map(evenementCours);
      const cle = empreinte(f.url);
      transaction(db, () => {
        db.prepare("DELETE FROM evenements WHERE source = 'ics' AND flux = ?").run(cle);
        const ins = db.prepare(`INSERT INTO evenements (id, titre, date, debut, fin, toute_journee, lieu, source, flux, uid, genre)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'ics', ?, ?, ?)`);
        for (const e of evenements) {
          ins.run(nouvelId('evt'), e.titre.slice(0, 300), e.date, e.debut, e.fin, e.toute_journee ? 1 : 0,
            e.lieu ? e.lieu.slice(0, 300) : null, cle, e.uid, f.genre);
        }
      });
      total += evenements.length;
      parFlux[i] = { id: f.id, ok: true, nombre: evenements.length };
    } catch (e) {
      const raison = e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'délai de 15 s dépassé' : (e?.message ?? String(e));
      erreurs.push(`${nom} : ${raison}`);
      parFlux[i] = { id: f.id, ok: false, nombre: 0, erreur: raison };
    }
  }));

  return { ok: true, evenements: total, erreurs, parFlux };
}
