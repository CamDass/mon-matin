// Accès à l'API du serveur (même origine, préfixe api/).
// - Les erreurs du serveur ({ erreur }) deviennent des ErreurApi au message lisible.
// - Le service worker répond avec une copie en cache quand le réseau manque : on le signale (événement monmatin:reseau).
// - Mode maquette (?maquette=1 ou localStorage 'monmatin.maquette' = '1') : données fictives de web/maquette/, sans serveur.

export class ErreurApi extends Error {
  constructor(message, statut = 0) {
    super(message);
    this.statut = statut;
  }
}

const params = new URLSearchParams(location.search);
function lireStockage(cle) {
  try {
    return localStorage.getItem(cle);
  } catch {
    return null;
  }
}
if (params.get('maquette') === '0') {
  try {
    localStorage.removeItem('monmatin.maquette');
  } catch {}
}
export const estMaquette = params.get('maquette') === '1' || (params.get('maquette') !== '0' && lireStockage('monmatin.maquette') === '1');
// Heure simulée transmise aux routes qui dépendent de l'heure (démo, tests).
export const maintenantSimule = params.get('maintenant');

let maquette = null;

function signaler(horsLigne, le = null) {
  window.dispatchEvent(new CustomEvent('monmatin:reseau', { detail: { horsLigne, le } }));
}

async function requete(methode, chemin, corps) {
  if (methode === 'GET' && maintenantSimule && !/[?&]maintenant=/.test(chemin)) {
    chemin += `${chemin.includes('?') ? '&' : '?'}maintenant=${encodeURIComponent(maintenantSimule)}`;
  }
  if (estMaquette) {
    maquette ||= import('../maquette/serveur.js');
    const { statut, donnees } = await (await maquette).repondre(methode, chemin, corps);
    if (statut >= 400) throw new ErreurApi(donnees?.erreur || `Erreur ${statut}`, statut);
    return donnees;
  }

  const fichier = typeof Blob !== 'undefined' && corps instanceof Blob; // un MP3, envoyé tel quel
  let rep;
  try {
    rep = await fetch(`api${chemin}`, {
      method: methode,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: corps !== undefined ? { 'Content-Type': fichier ? 'audio/mpeg' : 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
      body: corps === undefined ? undefined : fichier ? corps : JSON.stringify(corps),
    });
  } catch {
    if (methode === 'GET') signaler(true);
    throw new ErreurApi(methode === 'GET' ? 'Pas de connexion au serveur.' : 'Hors ligne : rien n’a été enregistré.', 0);
  }

  if (methode === 'GET') {
    if (rep.headers.get('X-Monmatin-Hors-Ligne')) signaler(true, rep.headers.get('X-Monmatin-Cache-Le'));
    else signaler(false);
  }

  let donnees = null;
  const type = rep.headers.get('Content-Type') || '';
  if (rep.status !== 204) {
    try {
      donnees = type.includes('json') ? await rep.json() : null;
    } catch {
      donnees = null;
    }
  }
  if (!rep.ok) {
    // Les pages avalent souvent leurs erreurs de lecture : « tirer pour actualiser » (app.js) s'y fie pour ne pas dire « À jour ».
    if (methode === 'GET' && (rep.status >= 500 || rep.status === 401 || rep.status === 403)) window.dispatchEvent(new Event('monmatin:echec'));
    const message =
      donnees?.erreur ||
      (rep.status === 401 || rep.status === 403 ? 'Accès refusé par le serveur.'
        : rep.status === 404 ? 'Introuvable.'
        : rep.status >= 500 ? `Le serveur a rencontré un problème (${rep.status}).`
        : `Erreur ${rep.status}.`);
    throw new ErreurApi(message, rep.status);
  }
  return donnees;
}

export const api = {
  get: (chemin) => requete('GET', chemin),
  post: (chemin, corps = {}) => requete('POST', chemin, corps),
  patch: (chemin, corps) => requete('PATCH', chemin, corps),
  put: (chemin, corps) => requete('PUT', chemin, corps),
  del: (chemin) => requete('DELETE', chemin),
};
