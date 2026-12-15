// Service worker de Mon matin.
// - Coquille (HTML, CSS, JS, icônes) : réseau d'abord, cache en secours hors ligne.
// - /api en GET : réseau d'abord, copie de secours en cache (horodatée) ; la réponse de secours porte
//   l'en-tête X-Monmatin-Hors-Ligne pour que l'appli affiche « Hors ligne, données du HH:MM ».
// - /api en POST/PATCH/PUT/DELETE : jamais de cache. /audio/ : réseau uniquement. maquette/ : jamais en cache.
const VERSION = 'monmatin-coque-v45';
const CACHE_API = 'monmatin-api-v1';
const COQUE = [
  './',
  'index.html',
  'styles.css',
  'manifest.webmanifest',
  'js/app.js',
  'js/api.js',
  'js/ui.js',
  'js/frise.js',
  'js/lecture.js',
  'js/lecteur.js',
  'js/tirer.js',
  'js/pages/accueil.js',
  'js/pages/bilan.js',
  'js/pages/projets.js',
  'js/pages/agenda.js',
  'js/pages/valider.js',
  'js/pages/bienvenue.js',
  'js/pages/reglages.js',
  'js/pages/reglages-notifications.js',
  'js/pages/installation-commun.js',
  'icons/icon-192.png',
  'icons/claude.png',
  'icons/maj.png',
  'fonts/figtree-latin.woff2',
  'fonts/instrument-sans-latin.woff2',
  'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(COQUE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((cles) => Promise.all(cles.filter((k) => k !== VERSION && k !== CACHE_API).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function apiReseauDabord(requete) {
  const cache = await caches.open(CACHE_API);
  try {
    const r = await fetch(requete);
    if (r.ok) {
      const copie = r.clone();
      const entetes = new Headers(copie.headers);
      entetes.set('X-Monmatin-Cache-Le', new Date().toISOString());
      const corps = await copie.blob();
      await cache.put(requete, new Response(corps, { status: copie.status, statusText: copie.statusText, headers: entetes }));
    }
    return r;
  } catch {
    const enCache = await cache.match(requete);
    if (enCache) {
      const entetes = new Headers(enCache.headers);
      entetes.set('X-Monmatin-Hors-Ligne', '1');
      return new Response(await enCache.blob(), { status: enCache.status, statusText: enCache.statusText, headers: entetes });
    }
    return new Response(JSON.stringify({ erreur: 'Hors ligne, et aucune copie de ces données sur ce téléphone.' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Monmatin-Hors-Ligne': '1' },
    });
  }
}

async function coque(e) {
  const requete = e.request;
  const cache = await caches.open(VERSION);
  // Navigation : la coquille sert toutes les URL (routes à hash, paramètres ?maquette=1…).
  const cle = requete.mode === 'navigate' ? './' : requete;
  try {
    // Réseau d'abord : le navigateur ne sert jamais un vieux code quand le serveur répond.
    const r = await fetch(requete);
    if (r.ok && r.type === 'basic') e.waitUntil(cache.put(cle, r.clone()));
    return r;
  } catch {
    // Hors ligne : copie en cache, sinon erreur réseau.
    const enCache = await cache.match(cle, { ignoreSearch: requete.mode === 'navigate' });
    return enCache || Response.error();
  }
}

// Notifications envoyées par le serveur (voir server/src/notifications.js).
self.addEventListener('push', (e) => {
  let m = {};
  try {
    m = e.data.json();
  } catch {}
  e.waitUntil(self.registration.showNotification(m.titre || 'Mon matin', {
    body: m.corps || '',
    tag: m.tag,
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    data: { url: m.url || './' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || './', self.registration.scope).href;
  e.waitUntil((async () => {
    const [fenetre] = await self.clients.matchAll({ type: 'window' });
    if (!fenetre) return self.clients.openWindow(url);
    await fenetre.focus();
    return fenetre.navigate(url);
  })());
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  const chemin = url.pathname;
  if (chemin.includes('/audio/') || chemin.endsWith('/api/maj')) return; // réseau uniquement (l'état de la mise à jour ne doit jamais venir du cache)
  if (chemin.includes('/api/')) {
    if (e.request.method === 'GET') e.respondWith(apiReseauDabord(e.request));
    return; // écritures : jamais de cache
  }
  if (e.request.method !== 'GET' || chemin.includes('/maquette/')) return;
  e.respondWith(coque(e));
});
