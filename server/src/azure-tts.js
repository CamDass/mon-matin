// Synthèse vocale Azure AI Speech (REST) : texte → mp3. Aucune dépendance, fetch injectable (tests).
//   - nettoyerPourVoix : retire balises §§ et Markdown ; decouper : morceaux ≤ 1 500 caractères
//   - genererAudio     : un appel par morceau, mp3 concaténés, une seule voix pour tout le fichier
// La clé n'apparaît jamais dans un message d'erreur ni dans le journal.

export const VOIX_DEFAUT = 'fr-FR-Vivienne:DragonHDLatestNeural';
export const VOIX_REPLI = 'fr-FR-DeniseNeural';
export const REGION_DEFAUT = 'westeurope';
export const MAX_CARACTERES_DEFAUT = 6000;
export const MORCEAU_MAX = 1500;
export const DELAI_REQUETE_MS = 30_000;
export const ATTENTE_REPRISE_MS = 1000;
export const ATTENTE_REPRISE_MAX_MS = 10_000;
export const FORMAT_SORTIE = 'audio-24khz-160kbitrate-mono-mp3'; // 16 kHz coupe tout au-dessus de 8 kHz (voix étouffée)
export const PAUSE_SUJETS_MS = 2000;
// Quota gratuit Azure : 20 requêtes par minute. Au-delà de 18 requêtes, on les espace.
export const REQUETES_SANS_ATTENTE = 18;
export const ECART_REQUETES_MS = 3100;

/** Erreur Azure : `statut` (HTTP ou null), `reessayable`, `retryApres` (ms), `caracteres` (déjà facturés). */
export class ErreurAzure extends Error {
  constructor(message, { statut = null, reessayable = false, retryApres = null, repli = false } = {}) {
    super(message);
    this.name = 'ErreurAzure';
    this.statut = statut;
    this.reessayable = reessayable;
    this.retryApres = retryApres;
    this.repli = repli; // vrai : une autre voix peut réussir là où celle-ci échoue
    this.caracteres = 0;
  }
}

/** Échappement XML : « & » d'abord, puis < > " '. Les caractères de contrôle interdits en XML sont retirés. */
export function echapperXml(texte) {
  return String(texte)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** SSML minimal : une voix, aucune autre balise. */
export function construireSsml(voix, texte) {
  return `<speak version='1.0' xml:lang='fr-FR'><voice name='${echapperXml(voix)}'>${echapperXml(texte)}</voice></speak>`;
}

/** Texte lisible à voix haute : sans balises §§, liens, titres, gras ni puces Markdown ; paragraphes séparés par une ligne vide. */
export function nettoyerPourVoix(texte) {
  const lignes = String(texte ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1') // [texte](adresse) → texte
    .replace(/<(https?:\/\/[^>\s]+)>/g, '') // <adresse> seule
    .split('\n')
    .map((l) => l
      .replace(/^\s*§§.*$/, '') // balise de rubrique restante
      .replace(/^\s{0,3}#{1,6}\s+/, '')
      .replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '')
      .replace(/(\*\*|__)(.+?)\1/g, '$2')
      .replace(/\*\*|__/g, '')
      .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, '$1$2')
      .replace(/`+/g, '')
      .replace(/[ \t ]+/g, ' ')
      .trim());
  return lignes.filter(Boolean).join('\n\n');
}

/** Découpe aux phrases (point, ! ? …) ; une phrase plus longue que `max` est coupée au dernier espace. */
function decouperPhrases(paragraphe, max) {
  const phrases = paragraphe.split(/(?<=[.!?…])\s+/).filter(Boolean);
  const sortie = [];
  for (let phrase of phrases) {
    while (phrase.length > max) {
      let coupe = phrase.lastIndexOf(' ', max);
      if (coupe < max / 2) coupe = max;
      sortie.push(phrase.slice(0, coupe).trim());
      phrase = phrase.slice(coupe).trim();
    }
    if (phrase) sortie.push(phrase);
  }
  return sortie;
}

/** Morceaux ≤ `max` caractères, aux limites de paragraphes (un paragraphe trop long est recoupé aux phrases). */
export function decouper(texte, max = MORCEAU_MAX) {
  const unites = [];
  for (const p of String(texte).split(/\n\s*\n|\n/).map((x) => x.trim()).filter(Boolean)) {
    if (p.length <= max) unites.push(p);
    else {
      // Une phrase isolée plus courte que max reste jointe aux suivantes tant que ça tient.
      let courant = '';
      for (const ph of decouperPhrases(p, max)) {
        if (courant && courant.length + 1 + ph.length > max) { unites.push(courant); courant = ph; }
        else courant = courant ? `${courant} ${ph}` : ph;
      }
      if (courant) unites.push(courant);
    }
  }
  const morceaux = [];
  let courant = '';
  for (const u of unites) {
    if (courant && courant.length + 2 + u.length > max) { morceaux.push(courant); courant = u; }
    else courant = courant ? `${courant}\n\n${u}` : u;
  }
  if (courant) morceaux.push(courant);
  return morceaux;
}

/**
 * Texte brut d'un podcast → un texte nettoyé par sujet. Les balises « § » / « §§ » séparent les sujets ;
 * sans balise, chaque paragraphe est un sujet.
 */
export function decouperSujets(texte) {
  const brut = String(texte ?? '').replace(/\r\n?/g, '\n');
  const blocs = /^[ \t]*§/m.test(brut) ? brut.split(/^[ \t]*§.*$/m) : brut.split(/\n[ \t]*\n/);
  return blocs.map(nettoyerPourVoix).filter(Boolean);
}

/** Silence au format FORMAT_SORTIE : trames MP3 muettes (MPEG-2 couche III, 24 kHz, mono) de 480 octets = 24 ms. */
export function silenceMp3(ms) {
  const trame = Buffer.alloc(480);
  trame.set([0xff, 0xf3, 0xe4, 0xc4]);
  return Buffer.concat(Array(Math.ceil(ms / 24)).fill(trame));
}

/** Les sujets réduits au texte réellement lu (`lu` : début de `sujets.join`, après plafond). */
function repartir(lu, sujets) {
  const sortie = [];
  let reste = lu;
  for (const sujet of sujets) {
    if (!reste.startsWith(sujet)) break;
    sortie.push(sujet);
    reste = reste.slice(sujet.length).replace(/^\n+/, '');
  }
  if (reste) sortie.push(reste);
  return sortie;
}

/** Tronque à la fin du dernier paragraphe qui tient dans `max`. → { texte, tronque } */
export function plafonner(texte, max) {
  if (!Number.isFinite(max) || max <= 0 || texte.length <= max) return { texte, tronque: false };
  const paragraphes = texte.split(/\n\n/);
  let sortie = '';
  for (const p of paragraphes) {
    const suite = sortie ? `${sortie}\n\n${p}` : p;
    if (suite.length > max) break;
    sortie = suite;
  }
  if (!sortie) {
    // Premier paragraphe déjà trop long : coupe aux phrases.
    for (const ph of decouperPhrases(paragraphes[0], max)) {
      const suite = sortie ? `${sortie} ${ph}` : ph;
      if (suite.length > max) break;
      sortie = suite;
    }
    if (!sortie) sortie = paragraphes[0].slice(0, max).trim();
  }
  return { texte: sortie, tronque: true };
}

function messageStatut(statut) {
  if (statut === 400) return 'Azure a refusé la requête (400) : voix ou texte invalide.';
  if (statut === 401) return 'Azure a refusé la clé (401) : vérifie SPEECH_KEY et SPEECH_REGION (la clé doit être celle de cette région).';
  if (statut === 403) return 'Accès refusé par Azure (403) : clé, région ou quota à vérifier.';
  if (statut === 404) return 'Région Azure introuvable (404) : vérifie SPEECH_REGION.';
  if (statut === 429) return 'Azure limite le débit ou le quota est atteint (429).';
  if (statut >= 500) return `Azure est indisponible (${statut}).`;
  return `Azure a répondu HTTP ${statut}.`;
}

const STATUTS_REESSAYABLES = new Set([401, 403, 429]);

function lireRetryApres(valeur) {
  if (!valeur) return null;
  const s = Number(valeur);
  if (Number.isFinite(s) && s >= 0) return Math.min(s * 1000, ATTENTE_REPRISE_MAX_MS);
  const d = Date.parse(valeur);
  return Number.isNaN(d) ? null : Math.min(Math.max(0, d - Date.now()), ATTENTE_REPRISE_MAX_MS);
}

/** Un appel Azure pour un morceau → Buffer mp3, ou ErreurAzure. */
async function synthetiser({ texte, voix, cle, region, fetch: lire, delai }) {
  const masquer = (t) => String(t).split(cle).join('***');
  let rep;
  try {
    rep = await lire(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': cle,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': FORMAT_SORTIE,
        'User-Agent': 'mon-matin',
      },
      body: construireSsml(voix, texte),
      signal: AbortSignal.timeout(delai),
    });
  } catch (e) {
    const delaiDepasse = e?.name === 'TimeoutError' || e?.name === 'AbortError';
    throw new ErreurAzure(
      delaiDepasse ? `Azure n'a pas répondu en ${Math.round(delai / 1000)} s.` : `Azure est injoignable : ${masquer(e?.cause?.code ?? e?.message ?? 'erreur réseau')}`,
      { reessayable: true, repli: true },
    );
  }
  if (!rep.ok) {
    const reessayable = rep.status >= 500 || STATUTS_REESSAYABLES.has(rep.status);
    throw new ErreurAzure(messageStatut(rep.status), {
      statut: rep.status,
      reessayable,
      repli: reessayable || rep.status === 400,
      retryApres: reessayable ? lireRetryApres(rep.headers?.get?.('retry-after')) : null,
    });
  }
  const type = String(rep.headers?.get?.('content-type') ?? '');
  let corps;
  try {
    corps = Buffer.from(await rep.arrayBuffer());
  } catch (e) {
    throw new ErreurAzure(`Réponse Azure interrompue : ${masquer(e?.message ?? 'erreur')}`, { reessayable: true, repli: true });
  }
  if (!corps.length) throw new ErreurAzure('Azure a renvoyé une réponse vide.', { statut: rep.status, reessayable: true, repli: true });
  if (!type.toLowerCase().startsWith('audio/')) {
    throw new ErreurAzure(`Azure n'a pas renvoyé de l'audio (${type || 'type absent'}).`, { statut: rep.status, reessayable: true, repli: true });
  }
  return corps;
}

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); });

/**
 * Texte → mp3 avec Azure AI Speech.
 * @param {string|string[]} texte un tableau = un élément par sujet, séparés par PAUSE_SUJETS_MS de silence
 * @param {{cle:string, region?:string, fetch?:Function, journal?:Function, maxCaracteres?:number,
 *   voix?:string, voixRepli?:string, attendre?:(ms:number)=>Promise<void>, delaiMs?:number}} options
 * @returns {Promise<{mp3:Buffer, sujets:Buffer[], voix:string, caracteres:number, morceaux:number, tronque:boolean, factures:number}>}
 *   `caracteres` : texte réellement lu ; `factures` : tout ce qui a été envoyé et accepté par Azure (voix de repli comprise).
 */
export async function genererAudio(texte, options = {}) {
  const cle = String(options.cle ?? '').trim();
  const region = String(options.region || REGION_DEFAUT).trim();
  const lire = options.fetch ?? globalThis.fetch;
  const journal = options.journal ?? (() => {});
  const attendre = options.attendre ?? pause;
  const delai = options.delaiMs ?? DELAI_REQUETE_MS;
  const maxCaracteres = Number.isFinite(options.maxCaracteres) && options.maxCaracteres > 0 ? options.maxCaracteres : MAX_CARACTERES_DEFAUT;
  const voixPrincipale = options.voix || VOIX_DEFAUT;
  const voixRepli = options.voixRepli || VOIX_REPLI;

  if (!cle) throw new ErreurAzure("SPEECH_KEY est absente : la voix Azure n'est pas configurée.");
  if (!/^[a-z0-9-]+$/i.test(region)) throw new ErreurAzure('SPEECH_REGION invalide (exemple : westeurope).');
  if (typeof lire !== 'function') throw new ErreurAzure('fetch indisponible.');

  const sujets = (Array.isArray(texte) ? texte : [texte]).map(nettoyerPourVoix).filter(Boolean);
  const propre = sujets.join('\n\n');
  if (!propre) throw new ErreurAzure('Aucun texte à lire.');
  const { texte: lu, tronque } = plafonner(propre, maxCaracteres);
  if (tronque) journal(`texte tronqué à ${lu.length} caractères sur ${propre.length} (plafond ${maxCaracteres})`);
  const groupes = repartir(lu, sujets).map((s) => decouper(s));
  const morceaux = groupes.flat();

  let factures = 0;
  const echec = (e) => {
    e.caracteres = factures;
    return e;
  };

  // Un morceau, avec une nouvelle tentative (attente 1 s ou Retry-After, 10 s au plus) pour les erreurs passagères.
  async function morceau(contenu, voix) {
    for (let essai = 1; ; essai++) {
      try {
        const mp3 = await synthetiser({ texte: contenu, voix, cle, region, fetch: lire, delai });
        factures += contenu.length;
        return mp3;
      } catch (e) {
        if (!(e instanceof ErreurAzure) || !e.reessayable || essai >= 2) throw e;
        const ms = Math.min(e.retryApres ?? ATTENTE_REPRISE_MS, ATTENTE_REPRISE_MAX_MS);
        journal(`${e.message} Nouvelle tentative dans ${Math.round(ms / 100) / 10} s.`);
        await attendre(ms);
      }
    }
  }

  async function toutLeTexte(voix) {
    const parties = [];
    let envoyes = 0;
    for (const groupe of groupes) {
      const mp3 = [];
      for (const m of groupe) {
        if (morceaux.length > REQUETES_SANS_ATTENTE && envoyes++) await attendre(ECART_REQUETES_MS);
        mp3.push(await morceau(m, voix));
      }
      parties.push(Buffer.concat(mp3));
    }
    // `mp3` : la voix entière avec ses pauses (utilisable seule) ; `sujets` : un mp3 par sujet (réassemblage ffmpeg).
    const pause = silenceMp3(PAUSE_SUJETS_MS);
    return { mp3: Buffer.concat(parties.flatMap((p, i) => (i ? [pause, p] : [p]))), sujets: parties };
  }

  try {
    const audio = await toutLeTexte(voixPrincipale);
    return { ...audio, voix: voixPrincipale, caracteres: lu.length, morceaux: morceaux.length, tronque, factures };
  } catch (e) {
    if (!(e instanceof ErreurAzure)) throw echec(e);
    if (!e.repli || voixRepli === voixPrincipale) throw echec(e);
    journal(`voix ${voixPrincipale} en échec (${e.message}) : essai avec ${voixRepli}`);
    try {
      // Une seule voix pour tout le fichier : on recommence depuis le début.
      const audio = await toutLeTexte(voixRepli);
      return { ...audio, voix: voixRepli, caracteres: lu.length, morceaux: morceaux.length, tronque, factures };
    } catch (e2) {
      if (e2 instanceof ErreurAzure) e2.message = `${e2.message} (voix de repli ${voixRepli} aussi en échec ; ${voixPrincipale} : ${e.message})`;
      throw echec(e2);
    }
  }
}
