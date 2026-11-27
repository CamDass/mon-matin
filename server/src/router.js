// Routeur minimal : méthode + motif (« /api/projets/:id »), erreurs HTTP, lecture du corps JSON.

export const TAILLE_MAX_CORPS = 1024 * 1024; // 1 Mo

export class ErreurHttp extends Error {
  constructor(statut, message) {
    super(message);
    this.statut = statut;
  }
}

/** Réponse avec un statut explicite (ex. 201). */
export function reponse(statut, corps) {
  return { __reponse: true, statut, corps };
}

export class Routeur {
  constructor() {
    this.routes = [];
  }

  /**
   * @param {string} methode GET, POST…
   * @param {string} motif ex. /api/projets/:id
   * @param {(ctx:object)=>any} gestionnaire
   * @param {{agents?:boolean}} [options] agents = route 🔑 (jeton Bearer)
   */
  ajouter(methode, motif, gestionnaire, options = {}) {
    const segments = motif.split('/').filter(Boolean);
    this.routes.push({ methode, segments, gestionnaire, agents: !!options.agents });
    return this;
  }

  get(m, g, o) { return this.ajouter('GET', m, g, o); }
  post(m, g, o) { return this.ajouter('POST', m, g, o); }
  put(m, g, o) { return this.ajouter('PUT', m, g, o); }
  patch(m, g, o) { return this.ajouter('PATCH', m, g, o); }
  delete(m, g, o) { return this.ajouter('DELETE', m, g, o); }

  /** Cherche la route : { route, params } ou null. */
  trouver(methode, chemin) {
    const parts = chemin.split('/').filter(Boolean);
    for (const route of this.routes) {
      if (route.methode !== methode || route.segments.length !== parts.length) continue;
      const params = {};
      let ok = true;
      for (let i = 0; i < parts.length; i++) {
        const s = route.segments[i];
        if (s.startsWith(':')) {
          let v;
          try {
            v = decodeURIComponent(parts[i]);
          } catch {
            ok = false;
            break;
          }
          params[s.slice(1)] = v;
        } else if (s !== parts[i]) {
          ok = false;
          break;
        }
      }
      if (ok) return { route, params };
    }
    return null;
  }
}

/** Lit le corps JSON (1 Mo max). Corps vide → {}. */
export function lireCorpsJson(req) {
  return new Promise((resolve, reject) => {
    const longueur = Number(req.headers['content-length']);
    if (Number.isFinite(longueur) && longueur > TAILLE_MAX_CORPS) {
      req.resume();
      reject(new ErreurHttp(413, 'corps de requête trop volumineux (1 Mo maximum)'));
      return;
    }
    const morceaux = [];
    let total = 0;
    let trop = false;
    req.on('data', (m) => {
      if (trop) return;
      total += m.length;
      if (total > TAILLE_MAX_CORPS) {
        trop = true;
        reject(new ErreurHttp(413, 'corps de requête trop volumineux (1 Mo maximum)'));
        return;
      }
      morceaux.push(m);
    });
    req.on('end', () => {
      if (trop) return;
      const texte = Buffer.concat(morceaux).toString('utf8').trim();
      if (!texte) return resolve({});
      try {
        resolve(JSON.parse(texte));
      } catch {
        reject(new ErreurHttp(400, 'corps JSON invalide'));
      }
    });
    req.on('error', reject);
  });
}
