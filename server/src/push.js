// Web Push sans dépendance : clés VAPID (RFC 8292) et chiffrement aes128gcm (RFC 8291 / 8188) avec node:crypto.
import crypto from 'node:crypto';

const DELAI_MS = 10_000;
// Seuls les services de push des navigateurs sont contactés : une adresse quelconque ferait du serveur un relais.
const RE_SERVICE_PUSH = /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|android\.googleapis\.com|google\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;

const b64 = (valeur) => Buffer.from(valeur).toString('base64url');
const deB64 = (texte) => Buffer.from(String(texte), 'base64url');
const hmac = (cle, donnees) => crypto.createHmac('sha256', cle).update(donnees).digest();

export function estServicePush(adresse) {
  try {
    const u = new URL(adresse);
    return u.protocol === 'https:' && !u.port && RE_SERVICE_PUSH.test(u.hostname);
  } catch {
    return false;
  }
}

/** Vrai si les clés d'un abonnement ont la forme attendue (point P-256 non compressé, secret de 16 octets). */
export function clesValides({ p256dh, auth } = {}) {
  if (typeof p256dh !== 'string' || typeof auth !== 'string') return false;
  const point = deB64(p256dh);
  if (point.length !== 65 || point[0] !== 4 || deB64(auth).length !== 16) return false;
  try {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.generateKeys();
    ecdh.computeSecret(point); // refuse un point hors de la courbe
    return true;
  } catch {
    return false;
  }
}

export function genererVapid() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const privee = ecdh.getPrivateKey();
  return { publique: b64(ecdh.getPublicKey()), privee: b64(Buffer.concat([Buffer.alloc(32 - privee.length), privee])) };
}

/** Jeton JWT ES256 qui identifie le serveur auprès du service de push. */
export function jetonVapid(endpoint, { publique, privee }, sujet, maintenant = Date.now()) {
  const point = deB64(publique);
  const cle = crypto.createPrivateKey({
    format: 'jwk',
    key: { kty: 'EC', crv: 'P-256', x: b64(point.subarray(1, 33)), y: b64(point.subarray(33, 65)), d: privee },
  });
  const entete = b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const corps = b64(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(maintenant / 1000) + 12 * 3600, sub: sujet }));
  const signature = crypto.sign('sha256', Buffer.from(`${entete}.${corps}`), { key: cle, dsaEncoding: 'ieee-p1363' });
  return `${entete}.${corps}.${b64(signature)}`;
}

/** Corps chiffré d'un message pour un abonnement. `sel` et `privee` ne sont imposés que par les tests. */
export function chiffrer(charge, { p256dh, auth }, { sel = crypto.randomBytes(16), privee = null } = {}) {
  const destinataire = deB64(p256dh);
  const ecdh = crypto.createECDH('prime256v1');
  if (privee) ecdh.setPrivateKey(deB64(privee));
  else ecdh.generateKeys();
  const emetteur = ecdh.getPublicKey();

  const prkCle = hmac(deB64(auth), ecdh.computeSecret(destinataire));
  const ikm = hmac(prkCle, Buffer.concat([Buffer.from('WebPush: info\0'), destinataire, emetteur, Buffer.from([1])]));
  const prk = hmac(sel, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);

  const chiffreur = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const chiffre = Buffer.concat([chiffreur.update(Buffer.concat([Buffer.from(charge), Buffer.from([2])])), chiffreur.final(), chiffreur.getAuthTag()]);

  const taille = Buffer.alloc(4);
  taille.writeUInt32BE(4096);
  return Buffer.concat([sel, taille, Buffer.from([emetteur.length]), emetteur, chiffre]);
}

/** Envoie un message à un abonnement. → statut HTTP du service de push. */
export async function envoyerPush(abonnement, charge, { vapid, sujet, fetch: lire = globalThis.fetch, ttl = 12 * 3600 }) {
  const reponse = await lire(abonnement.endpoint, {
    method: 'POST',
    headers: {
      Authorization: `vapid t=${jetonVapid(abonnement.endpoint, vapid, sujet)}, k=${vapid.publique}`,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(ttl),
      Urgency: 'normal',
    },
    body: chiffrer(charge, abonnement),
    redirect: 'error',
    signal: AbortSignal.timeout(DELAI_MS),
  });
  return reponse.status;
}
