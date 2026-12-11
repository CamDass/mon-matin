// Client Google Calendar v3 avec un COMPTE DE SERVICE (clé JSON) : aucune dépendance, aucun navigateur.
// - Jeton : JWT RS256 signé avec node:crypto, échangé sur l'URL de Google écrite en dur ci-dessous
//   (jamais celle du fichier JSON), gardé en mémoire jusqu'à 1 min avant son expiration ; un 401 → un seul nouvel essai.
// - `options.fetch` permet aux tests de simuler Google ; 15 s de délai par appel.
// - Ni la clé privée ni un jeton ne sont jamais écrits dans un message d'erreur ni dans un journal.
import crypto from 'node:crypto';
import { ajouterJours } from './dates.js';

export const URL_JETON = 'https://oauth2.googleapis.com/token';
export const URL_API = 'https://www.googleapis.com/calendar/v3';
export const PORTEE = 'https://www.googleapis.com/auth/calendar.events';
export const DELAI_MS = 15_000;
export const FUSEAU = 'Europe/Paris';
const MARGE_JETON_S = 60;
const PAGES_MAX = 40;

/**
 * Erreur d'un appel Google, message en français. `nature` : reseau, quota, serveur (temporaires : on peut réessayer),
 * introuvable, droit, api_desactivee, conflit, jeton, autre.
 */
export class ErreurGoogle extends Error {
  constructor(message, { statut = null, nature = 'autre' } = {}) {
    super(message);
    this.name = 'ErreurGoogle';
    this.statut = statut;
    this.nature = nature;
  }

  /** Vrai pour une panne passagère : l'écriture peut être gardée en local et renvoyée plus tard. */
  get temporaire() {
    return ['reseau', 'quota', 'serveur'].includes(this.nature);
  }
}

/** Retire les champs null (utiles à un PATCH, pas à une création). */
const sansNull = (o) => (o && typeof o === 'object' && !Array.isArray(o)
  ? Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null).map(([k, v]) => [k, sansNull(v)])) : o);

const base64url = (donnees) => Buffer.from(donnees).toString('base64url');

/** Identifiant d'événement choisi par nous (alphabet base32hex autorisé par Google : 0-9 a-v). */
export const nouvelIdGoogle = () => `mm${crypto.randomBytes(12).toString('hex')}`;

/** Lit et contrôle un fichier de clé de compte de service. → { client_email, private_key } ou lève une Error (message en français). */
export function lireCleServiceGoogle(texte) {
  let json;
  try {
    json = JSON.parse(String(texte));
  } catch {
    throw new Error("Ce n'est pas un fichier JSON : colle le contenu complet du fichier de clé téléchargé depuis Google Cloud.");
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error("Le JSON collé n'est pas une clé de compte de service.");
  if (json.type !== 'service_account') throw new Error('Ce fichier n’est pas une clé de compte de service (le champ « type » doit valoir « service_account »).');
  const email = typeof json.client_email === 'string' ? json.client_email.trim() : '';
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error('La clé ne contient pas d’adresse « client_email » valide.');
  const cle = typeof json.private_key === 'string' ? json.private_key : '';
  try {
    const k = crypto.createPrivateKey(cle);
    if (k.asymmetricKeyType !== 'rsa') throw new Error('type');
  } catch {
    throw new Error('La clé privée du fichier est illisible : colle le fichier JSON en entier, sans le modifier.');
  }
  return { client_email: email, private_key: cle };
}

/**
 * Corps d'un événement Google d'après nos champs (date AAAA-MM-JJ, heures HH:MM). `lieu` null efface le lieu.
 * `remplacer` (PATCH) : efface aussi la forme d'horaire de l'autre type (journée entière ↔ horaire).
 */
export function corpsEvenement({ titre, date, debut, fin, toute_journee, lieu }, { remplacer = false } = {}) {
  const corps = { summary: titre };
  if (lieu !== undefined) corps.location = lieu ?? null;
  if (date !== undefined) {
    if (toute_journee || !debut) {
      corps.start = { date, ...(remplacer ? { dateTime: null, timeZone: null } : {}) };
      corps.end = { date: ajouterJours(date, 1), ...(remplacer ? { dateTime: null, timeZone: null } : {}) };
    } else {
      corps.start = { dateTime: `${date}T${debut}:00`, timeZone: FUSEAU, ...(remplacer ? { date: null } : {}) };
      corps.end = { dateTime: `${date}T${fin ?? debut}:00`, timeZone: FUSEAU, ...(remplacer ? { date: null } : {}) };
    }
  }
  return corps;
}

const RAISONS_QUOTA = new Set(['ratelimitexceeded', 'userratelimitexceeded', 'quotaexceeded', 'dailylimitexceeded', 'limitexceeded', 'concurrentlimitexceeded']);

/** Raisons d'une erreur Google (champs `errors[].reason` et `details[].reason`), en minuscules. */
function raisons(json) {
  const e = json?.error;
  if (!e || typeof e !== 'object') return [];
  const liste = [];
  for (const x of Array.isArray(e.errors) ? e.errors : []) if (x?.reason) liste.push(String(x.reason));
  for (const x of Array.isArray(e.details) ? e.details : []) if (x?.reason) liste.push(String(x.reason));
  if (typeof e.status === 'string') liste.push(e.status);
  return liste.map((r) => r.toLowerCase());
}

/**
 * Client pour un compte de service. Les fonctions d'agenda prennent l'identifiant du calendrier (souvent une adresse Gmail).
 * @param {{client_email:string, private_key:string}} cle
 * @param {{fetch?:Function, maintenant?:()=>number}} [options]
 */
export function clientGoogle(cle, options = {}) {
  const lire = options.fetch ?? globalThis.fetch;
  const horloge = options.maintenant ?? (() => Date.now());
  const email = cle.client_email;
  let jeton = null; // { valeur, expire } (ms)
  let enCours = null;

  async function requete(url, init) {
    try {
      return await lire(url, { ...init, signal: AbortSignal.timeout(DELAI_MS) });
    } catch (e) {
      const delai = e?.name === 'TimeoutError' || e?.name === 'AbortError';
      throw new ErreurGoogle(delai ? 'Google Agenda ne répond pas (délai de 15 s dépassé).' : 'Google Agenda est injoignable (réseau).', { nature: 'reseau' });
    }
  }

  async function json(rep) {
    const texte = await rep.text();
    try { return texte ? JSON.parse(texte) : null; } catch { return null; }
  }

  async function demanderJeton() {
    const maintenant = Math.floor(horloge() / 1000);
    const entete = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const revendications = base64url(JSON.stringify({ iss: email, scope: PORTEE, aud: URL_JETON, iat: maintenant, exp: maintenant + 3600 }));
    let signature;
    try {
      signature = crypto.sign('RSA-SHA256', Buffer.from(`${entete}.${revendications}`), cle.private_key).toString('base64url');
    } catch {
      throw new ErreurGoogle('La clé privée du compte de service est illisible : colle à nouveau le fichier JSON.', { nature: 'jeton' });
    }
    const rep = await requete(URL_JETON, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${entete}.${revendications}.${signature}` }).toString(),
    });
    const corps = await json(rep);
    if (!rep.ok || !corps?.access_token) {
      const code = typeof corps?.error === 'string' ? corps.error : `HTTP ${rep.status}`;
      const detail = typeof corps?.error_description === 'string' ? ` (${corps.error_description.slice(0, 120)})` : '';
      if (rep.status >= 500) throw new ErreurGoogle(`Google a un problème passager (${code}).`, { statut: rep.status, nature: 'serveur' });
      throw new ErreurGoogle(`Google a refusé la clé du compte de service : ${code}${detail}. Vérifie qu'elle n'a pas été supprimée dans Google Cloud.`, { statut: rep.status, nature: 'jeton' });
    }
    const dureeS = Number(corps.expires_in) > 0 ? Number(corps.expires_in) : 3600;
    jeton = { valeur: corps.access_token, expire: horloge() + (dureeS - MARGE_JETON_S) * 1000 };
    return jeton.valeur;
  }

  async function obtenirJeton(forcer) {
    if (!forcer && jeton && jeton.expire > horloge()) return jeton.valeur;
    enCours ??= demanderJeton().finally(() => { enCours = null; });
    return enCours;
  }

  /** Traduit une réponse d'erreur. `ctx` : { ecriture, evenement }. */
  function erreurDepuis(rep, corps, ctx) {
    const statut = rep.status;
    const raison = raisons(corps);
    const message = typeof corps?.error?.message === 'string' ? corps.error.message.slice(0, 200) : `HTTP ${statut}`;
    if (statut === 404) {
      return ctx.evenement
        ? new ErreurGoogle('Cet événement est introuvable dans Google Agenda (il a peut-être été supprimé).', { statut, nature: 'introuvable' })
        : new ErreurGoogle(`Agenda introuvable ou pas partagé avec ${email}.`, { statut, nature: 'introuvable' });
    }
    if (statut === 410) return new ErreurGoogle('Cet événement a été supprimé dans Google Agenda.', { statut, nature: 'introuvable' });
    if (statut === 409) return new ErreurGoogle('Cet événement existe déjà dans Google Agenda.', { statut, nature: 'conflit' });
    if (statut === 401) return new ErreurGoogle('Google a refusé l’accès (jeton invalide). Vérifie la clé du compte de service.', { statut, nature: 'jeton' });
    if (statut === 429 || (statut === 403 && raison.some((r) => RAISONS_QUOTA.has(r)))) {
      return new ErreurGoogle('Google limite temporairement les requêtes (quota dépassé) : réessaie un peu plus tard.', { statut, nature: 'quota' });
    }
    if (statut === 403) {
      if (raison.includes('accessnotconfigured') || raison.includes('service_disabled') || /has not been used|is disabled|API has not been enabled/i.test(message)) {
        return new ErreurGoogle('L’API Google Calendar n’est pas activée dans le projet Google Cloud : active « Google Calendar API » dans la console, puis réessaie.', { statut, nature: 'api_desactivee' });
      }
      return new ErreurGoogle(ctx.ecriture
        ? `Droit d'écriture manquant : partage l'agenda avec ${email} avec le droit « Apporter des modifications aux événements ».`
        : `Droit de lecture manquant : partage l'agenda avec ${email} (au moins « Voir tous les détails des événements »).`, { statut, nature: 'droit' });
    }
    if (statut >= 500) return new ErreurGoogle(`Google a un problème passager (HTTP ${statut}).`, { statut, nature: 'serveur' });
    return new ErreurGoogle(`Google a refusé la demande : ${message}`, { statut, nature: 'autre' });
  }

  /** Un appel avec jeton ; un 401 force un nouveau jeton et un seul nouvel essai. */
  async function appel(methode, chemin, { query, corps, ecriture = false, evenement = false } = {}) {
    const adresse = `${URL_API}${chemin}${query ? `?${new URLSearchParams(query)}` : ''}`;
    for (let essai = 0; ; essai++) {
      const valeur = await obtenirJeton(essai > 0);
      const rep = await requete(adresse, {
        method: methode,
        headers: { Authorization: `Bearer ${valeur}`, ...(corps ? { 'Content-Type': 'application/json' } : {}) },
        body: corps ? JSON.stringify(corps) : undefined,
      });
      if (rep.status === 401 && essai === 0) {
        jeton = null;
        await rep.text().catch(() => {});
        continue;
      }
      const reponse = await json(rep);
      if (!rep.ok) throw erreurDepuis(rep, reponse, { ecriture, evenement });
      return reponse;
    }
  }

  const chemin = (calendrier, id) => `/calendars/${encodeURIComponent(calendrier)}/events${id ? `/${encodeURIComponent(id)}` : ''}`;

  const api = {
    email,

    /** Vérifie qu'on peut lire l'agenda (lève ErreurGoogle sinon). */
    async tester(calendrier) {
      await appel('GET', chemin(calendrier), { query: { maxResults: '1', singleEvents: 'true' } });
      return true;
    },

    /** Tous les événements entre deux instants (ISO), occurrences de séries développées, pagination suivie. */
    async listerEvenements(calendrier, timeMin, timeMax) {
      const items = [];
      let jetonPage;
      for (let page = 0; page < PAGES_MAX; page++) {
        const query = {
          singleEvents: 'true', orderBy: 'startTime', maxResults: '250', timeMin, timeMax, showDeleted: 'false',
          fields: 'nextPageToken,items(id,iCalUID,status,summary,location,start,end,attendees(self,responseStatus))',
        };
        if (jetonPage) query.pageToken = jetonPage;
        const rep = await appel('GET', chemin(calendrier), { query });
        items.push(...(rep?.items ?? []));
        jetonPage = rep?.nextPageToken;
        if (!jetonPage) return items;
      }
      throw new ErreurGoogle('Agenda trop volumineux : lecture interrompue.', { nature: 'autre' });
    },

    creer: (calendrier, corps) => appel('POST', chemin(calendrier), { corps, ecriture: true }),

    modifier: (calendrier, id, corps) => appel('PATCH', chemin(calendrier, id), { corps, ecriture: true, evenement: true }),

    /** Supprime ; un événement déjà supprimé (404 ou 410) n'est pas une erreur. → true si supprimé, false si déjà absent. */
    async supprimer(calendrier, id) {
      try {
        await appel('DELETE', chemin(calendrier, id), { ecriture: true, evenement: true });
        return true;
      } catch (e) {
        if (e instanceof ErreurGoogle && e.nature === 'introuvable') return false;
        throw e;
      }
    },

    /** Remet un événement supprimé (PATCH status confirmed) ; s'il n'existe plus, le recrée sous un nouvel identifiant. → événement Google. */
    async restaurer(calendrier, id, corps = {}) {
      try {
        return await appel('PATCH', chemin(calendrier, id), { corps: { ...corps, status: 'confirmed' }, ecriture: true, evenement: true });
      } catch (e) {
        if (e instanceof ErreurGoogle && e.nature === 'introuvable') return api.creer(calendrier, { ...sansNull(corps), id: nouvelIdGoogle() });
        throw e;
      }
    },
  };
  return api;
}
