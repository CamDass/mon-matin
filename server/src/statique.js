// Fichiers statiques : appli web (web/) et audio des podcasts (MONMATIN_DATA/audio, sous /audio/).
import fs from 'node:fs';
import path from 'node:path';

export const TYPES_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.pdf': 'application/pdf',
};

// Audio compris : un podcast régénéré garde le même nom, le navigateur doit revalider (ETag, 304) et non réutiliser une copie d'un jour.
const SANS_CACHE = new Set(['.html', '.js', '.mjs', '.css', '.webmanifest', '.json', '.mp3', '.m4a', '.ogg', '.opus', '.wav']);

/**
 * Résout un chemin d'URL (déjà sans query) sous `racine`. Renvoie null si le chemin est refusé
 * (traversée, octet nul, encodage invalide, fichier caché).
 */
export function resoudreChemin(racine, cheminUrl) {
  let decode;
  try {
    decode = decodeURIComponent(cheminUrl);
  } catch {
    return null;
  }
  if (decode.includes('\0')) return null;
  const segments = decode.split(/[\\/]+/).filter(Boolean);
  if (segments.some((s) => s === '..' || s === '.' || s.startsWith('.') || s.includes(':'))) return null;
  const base = path.resolve(racine);
  const complet = path.resolve(base, ...segments);
  if (complet !== base && !complet.startsWith(base + path.sep)) return null;
  return complet;
}

/**
 * Sert un fichier. `envoyerErreur(statut, message)` est appelé en cas d'échec.
 * Gère HEAD, ETag / If-None-Match et les requêtes Range (lecture audio sur iPhone).
 */
export function servirFichier(req, res, fichier, envoyerErreur) {
  fs.stat(fichier, (err, st) => {
    if (err || !st.isFile()) return envoyerErreur(404, 'ressource introuvable');
    const ext = path.extname(fichier).toLowerCase();
    const nom = path.basename(fichier);
    const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    res.setHeader('Content-Type', TYPES_MIME[ext] ?? 'application/octet-stream');
    res.setHeader('Cache-Control', SANS_CACHE.has(ext) || nom === 'sw.js' ? 'no-cache' : 'public, max-age=86400');
    res.setHeader('ETag', etag);
    res.setHeader('Last-Modified', st.mtime.toUTCString());
    res.setHeader('Accept-Ranges', 'bytes');
    if (req.headers['if-none-match'] === etag) {
      res.statusCode = 304;
      return res.end();
    }

    let debut = 0;
    let fin = st.size - 1;
    const plage = req.headers.range;
    if (plage) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(plage.trim());
      if (m && (m[1] || m[2])) {
        if (m[1]) {
          debut = Number(m[1]);
          fin = m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
        } else {
          debut = Math.max(0, st.size - Number(m[2]));
        }
        if (debut > fin || debut >= st.size) {
          res.setHeader('Content-Range', `bytes */${st.size}`);
          return envoyerErreur(416, 'plage demandée invalide');
        }
        res.statusCode = 206;
        res.setHeader('Content-Range', `bytes ${debut}-${fin}/${st.size}`);
      }
    }
    if (!res.statusCode || res.statusCode === 200) res.statusCode = 200;
    res.setHeader('Content-Length', st.size === 0 ? 0 : fin - debut + 1);
    if (req.method === 'HEAD' || st.size === 0) return res.end();
    const flux = fs.createReadStream(fichier, { start: debut, end: fin });
    flux.on('error', () => res.destroy());
    flux.pipe(res);
  });
}
