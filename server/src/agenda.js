// Rafraîchissement des flux iCal (MONMATIN_ICS_URLS) : fetch natif, 15 s max par flux,
// erreurs gardées et non bloquantes. Chaque flux lu avec succès remplace ses événements précédents.
import crypto from 'node:crypto';
import { nouvelId, transaction } from './db.js';
import { ajouterJours, dateLocale } from './dates.js';
import { evenementsDepuisIcs } from './ics.js';

export const DELAI_MS = 15_000;
export const JOURS_PASSES = 7;
export const JOURS_FUTURS = 120;

/** Empreinte courte d'une URL (l'URL secrète n'est jamais stockée ni journalisée). */
function empreinte(url) {
  return crypto.createHash('sha256').update(url).digest('hex').slice(0, 16);
}

function hoteMasque(url) {
  try {
    return new URL(url).host;
  } catch {
    return 'adresse invalide';
  }
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string[]} urls
 * @param {{fetch?:typeof fetch, maintenant?:Date}} [options]
 * @returns {Promise<{ok:true, evenements:number, erreurs:string[]}>}
 */
export async function rafraichirAgenda(db, urls, options = {}) {
  if (!urls.length) return { ok: true, evenements: 0, erreurs: ['aucun flux iCal configuré'] };
  const lire = options.fetch ?? globalThis.fetch;
  const aujourdhui = dateLocale(options.maintenant ?? new Date());
  const de = ajouterJours(aujourdhui, -JOURS_PASSES);
  const a = ajouterJours(aujourdhui, JOURS_FUTURS);
  const erreurs = [];
  let total = 0;

  await Promise.all(urls.map(async (brute, i) => {
    const url = brute.replace(/^webcal:\/\//i, 'https://');
    const nom = `flux ${i + 1} (${hoteMasque(url)})`;
    try {
      const rep = await lire(url, { signal: AbortSignal.timeout(DELAI_MS), headers: { Accept: 'text/calendar, */*' } });
      if (!rep.ok) throw new Error(`HTTP ${rep.status}`);
      const texte = await rep.text();
      if (!/BEGIN:VCALENDAR/i.test(texte)) throw new Error("la réponse n'est pas un calendrier iCal");
      const evenements = evenementsDepuisIcs(texte, { de, a });
      const flux = empreinte(url);
      transaction(db, () => {
        db.prepare("DELETE FROM evenements WHERE source = 'ics' AND flux = ?").run(flux);
        const ins = db.prepare(`INSERT INTO evenements (id, titre, date, debut, fin, toute_journee, lieu, source, flux, uid)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'ics', ?, ?)`);
        for (const e of evenements) {
          ins.run(nouvelId('evt'), e.titre.slice(0, 300), e.date, e.debut, e.fin, e.toute_journee ? 1 : 0,
            e.lieu ? e.lieu.slice(0, 300) : null, flux, e.uid);
        }
      });
      total += evenements.length;
    } catch (e) {
      const raison = e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'délai de 15 s dépassé' : (e?.message ?? String(e));
      erreurs.push(`${nom} : ${raison}`);
    }
  }));

  // Flux retirés de la configuration : leurs événements disparaissent.
  const connus = urls.map((u) => empreinte(u.replace(/^webcal:\/\//i, 'https://')));
  db.prepare(`DELETE FROM evenements WHERE source = 'ics' AND (flux IS NULL OR flux NOT IN (${connus.map(() => '?').join(',')}))`)
    .run(...connus);

  return { ok: true, evenements: total, erreurs };
}
