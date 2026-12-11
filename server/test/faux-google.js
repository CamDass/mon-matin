// Faux Google en mémoire pour les tests : jeton OAuth (le JWT est vérifié avec la clé publique) et Google Calendar v3
// (liste paginée, création, PATCH, DELETE). Jamais de vrai réseau : toute autre adresse lève une erreur.
import crypto from 'node:crypto';

export const EMAIL = 'mon-matin@projet-fictif.iam.gserviceaccount.com';

/** Clé RSA jetable + fichier JSON de compte de service fictif. */
export function fausseCle() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const json = JSON.stringify({
    type: 'service_account', project_id: 'projet-fictif', private_key_id: 'abc', private_key: privateKey, client_email: EMAIL,
    client_id: '1', token_uri: 'https://exemple.invalid/ne-pas-utiliser',
  });
  return { privateKey, publicKey, json };
}

const reponse = (statut, corps) => new Response(corps === undefined ? null : JSON.stringify(corps), { status: statut });
const erreur = (statut, message, reason) => reponse(statut, { error: { code: statut, message, errors: reason ? [{ reason, message }] : [] } });

/**
 * @param {{publicKey:string}} cle
 * @param {{calendriers?:Record<string, {evenements?:object[], lectureSeule?:boolean}>, taillePage?:number}} [options]
 * Comportements réglables : `etat.panne` ('reseau' | 503 | 'quota' | null), `etat.ecritureSeule403`, `etat.api403`.
 */
export function fauxGoogle(cle, { calendriers = {}, taillePage = 250 } = {}) {
  const cals = new Map(Object.entries(calendriers).map(([id, c]) => [id, { evenements: new Map((c.evenements ?? []).map((e) => [e.id, { status: 'confirmed', ...e }])), lectureSeule: !!c.lectureSeule }]));
  const etat = { panne: null, api403: false, jetons: 0, appels: [], jetonCourant: null, expirerJeton: false, taillePage };
  let n = 0;

  const verifierJwt = (assertion) => {
    const [entete, revendications, signature] = String(assertion).split('.');
    const ok = crypto.verify('RSA-SHA256', Buffer.from(`${entete}.${revendications}`), cle.publicKey, Buffer.from(signature, 'base64url'));
    const h = JSON.parse(Buffer.from(entete, 'base64url'));
    const c = JSON.parse(Buffer.from(revendications, 'base64url'));
    return ok && h.alg === 'RS256' && c.iss === EMAIL && c.scope === 'https://www.googleapis.com/auth/calendar.events'
      && c.aud === 'https://oauth2.googleapis.com/token' && c.exp > c.iat;
  };

  const instant = (x) => new Date(x.dateTime ?? `${x.date}T00:00:00+01:00`).getTime();

  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const methode = init.method ?? 'GET';
    if (u.origin === 'https://oauth2.googleapis.com' && u.pathname === '/token') {
      etat.appels.push('JETON');
      if (etat.panne === 'reseau') throw new TypeError('fetch failed');
      const form = new URLSearchParams(init.body);
      if (form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:jwt-bearer' || !verifierJwt(form.get('assertion'))) {
        return reponse(400, { error: 'invalid_grant', error_description: 'Invalid JWT Signature.' });
      }
      etat.jetons++;
      etat.jetonCourant = `jeton-fictif-${etat.jetons}`;
      return reponse(200, { access_token: etat.jetonCourant, expires_in: 3600, token_type: 'Bearer' });
    }
    if (u.origin !== 'https://www.googleapis.com' || !u.pathname.startsWith('/calendar/v3/calendars/')) throw new Error(`adresse inattendue dans le faux Google : ${url}`);
    etat.appels.push(`${methode} ${u.pathname.replace('/calendar/v3', '')}`);
    if (etat.panne === 'reseau') throw new TypeError('fetch failed');
    if (init.headers?.Authorization !== `Bearer ${etat.jetonCourant}` || etat.expirerJeton) {
      etat.expirerJeton = false;
      return erreur(401, 'Invalid Credentials');
    }
    if (etat.api403) return erreur(403, 'Google Calendar API has not been used in project 1 before or it is disabled.', 'accessNotConfigured');
    const m = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(u.pathname);
    if (!m) return erreur(400, 'route inconnue');
    const cal = cals.get(decodeURIComponent(m[1]));
    if (!cal) return erreur(404, 'Not Found', 'notFound');
    const ecriture = methode !== 'GET';
    if (etat.panne === 503) return erreur(503, 'Backend Error', 'backendError');
    if (etat.panne === 'quota') return erreur(403, 'Rate Limit Exceeded', 'rateLimitExceeded');
    if (ecriture && cal.lectureSeule) return erreur(403, 'Forbidden', 'forbiddenForServiceAccounts');
    const corps = init.body ? JSON.parse(init.body) : null;

    if (!m[2]) {
      if (methode === 'GET') {
        const min = u.searchParams.get('timeMin') ? new Date(u.searchParams.get('timeMin')).getTime() : -Infinity;
        const max = u.searchParams.get('timeMax') ? new Date(u.searchParams.get('timeMax')).getTime() : Infinity;
        const tous = [...cal.evenements.values()].filter((e) => e.status !== 'cancelled' && instant(e.end) > min && instant(e.start) < max)
          .sort((a, b) => instant(a.start) - instant(b.start));
        const taille = Math.min(Number(u.searchParams.get('maxResults') ?? 250), etat.taillePage);
        const debut = Number(u.searchParams.get('pageToken') ?? 0);
        const page = tous.slice(debut, debut + taille);
        // Test de concurrence : une écriture a lieu APRÈS que la liste a été lue (la liste renvoyée est donc périmée).
        if (etat.apresInstantane) {
          const f = etat.apresInstantane;
          etat.apresInstantane = null;
          await f();
        }
        return reponse(200, { items: page, ...(debut + taille < tous.length ? { nextPageToken: String(debut + taille) } : {}) });
      }
      if (methode === 'POST') {
        const id = corps.id ?? `auto${++n}`;
        if (cal.evenements.has(id)) return erreur(409, 'The requested identifier already exists.', 'duplicate');
        const ev = { status: 'confirmed', iCalUID: `${id}@google.com`, ...corps, id };
        cal.evenements.set(id, ev);
        return reponse(200, ev);
      }
    } else {
      const id = decodeURIComponent(m[2]);
      const ev = cal.evenements.get(id);
      if (methode === 'DELETE') {
        if (!ev) return erreur(404, 'Not Found');
        if (ev.status === 'cancelled') return erreur(410, 'Resource has been deleted');
        ev.status = 'cancelled';
        return reponse(204);
      }
      if (methode === 'PATCH') {
        if (!ev) return erreur(404, 'Not Found');
        for (const [k, v] of Object.entries(corps)) {
          if (v === null) delete ev[k];
          else if (v && typeof v === 'object' && !Array.isArray(v)) {
            ev[k] = { ...(ev[k] ?? {}), ...v };
            for (const [kk, vv] of Object.entries(v)) if (vv === null) delete ev[k][kk];
          } else ev[k] = v;
        }
        return reponse(200, ev);
      }
    }
    return erreur(400, 'méthode inconnue');
  };

  return {
    fetch,
    etat,
    calendrier: (id) => cals.get(id),
    /** Événements (hors supprimés) d'un calendrier. */
    evenements: (id) => [...cals.get(id).evenements.values()].filter((e) => e.status !== 'cancelled'),
    ajouter: (id, ev) => cals.get(id).evenements.set(ev.id, { status: 'confirmed', ...ev }),
  };
}

/** Événement horaire Google (heure de Paris, UTC+1 en hiver, UTC+2 en été selon l'offset donné). */
export const horaire = (id, summary, debut, fin, extra = {}) => ({
  id, summary, iCalUID: `${id}@google.com`, start: { dateTime: debut }, end: { dateTime: fin }, ...extra,
});
export const journee = (id, summary, debut, finExclusive, extra = {}) => ({
  id, summary, iCalUID: `${id}@google.com`, start: { date: debut }, end: { date: finExclusive }, ...extra,
});
