// Assemblage : serveur HTTP, en-têtes de sécurité, authentification, API, fichiers statiques.
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { ouvrirBase } from './db.js';
import { iso, lireMaintenant } from './dates.js';
import { ErreurHttp, lireCorpsBrut, lireCorpsJson, Routeur } from './router.js';
import { resoudreChemin, servirFichier } from './statique.js';
import { rafraichirAgenda } from './agenda.js';
import { clientNotion } from './notion.js';
import { clientGoogle } from './google.js';
import { synchroniserGoogle } from './synchro-google.js';
import { envoyerVersNotion, synchroniserNotion } from './synchro-notion.js';
import * as accueil from './routes/accueil.js';
import * as bilans from './routes/bilans.js';
import * as projets from './routes/projets.js';
import * as planning from './routes/planning.js';
import * as validations from './routes/validations.js';
import * as notes from './routes/notes.js';
import * as installation from './routes/installation.js';
import * as reglagesRoutes from './routes/reglages.js';
import * as fluxIcs from './routes/flux-ics.js';
import * as majRoutes from './routes/maj.js';
import * as notificationsRoutes from './routes/notifications.js';
import { creerNotifications } from './notifications.js';
import { creerMaj } from './maj.js';
import { creerReglages } from './reglages.js';
import { creerClaude } from './claude.js';
import { creerBilan } from './bilan-quotidien.js';
import { creerSynchroBilans } from './bilans-notion.js';
import { creerAssistantNote } from './assistant/index.js';
import { creerAudioPodcast } from './podcast-audio.js';
import { creerMusique } from './musique.js';
import { creerMeteo } from './meteo.js';

export const EN_TETES_SECURITE = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; "
    + "connect-src 'self'; media-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

const INTERVALLE_ICS_MS = 15 * 60 * 1000;
const INTERVALLE_NOTION_MS = 10 * 60 * 1000;
const INTERVALLE_GOOGLE_MS = 5 * 60 * 1000;
const AVEC_CORPS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Comparaison en temps constant (via empreintes de même longueur). */
function egalTempsConstant(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb) && String(a).length === String(b).length;
}

/**
 * Écriture demandée par la page d'un autre site ? Le navigateur l'annonce (Sec-Fetch-Site, sinon Origin) et la page
 * ne peut pas le cacher ; les agents et les scripts n'envoient ni l'un ni l'autre. Derrière `tailscale serve`,
 * l'adresse demandée est dans Host ou X-Forwarded-Host.
 */
function venueDUnAutreSite(req) {
  const site = req.headers['sec-fetch-site'];
  if (site) return site !== 'same-origin' && site !== 'none';
  const origine = req.headers.origin;
  if (!origine) return false;
  let hote;
  try { hote = new URL(origine).host; } catch { return true; }
  return hote !== req.headers.host && hote !== req.headers['x-forwarded-host'];
}

function envoyerJson(res, statut, corps) {
  const texte = JSON.stringify(corps);
  res.statusCode = statut;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', Buffer.byteLength(texte));
  res.end(texte);
}

/**
 * Crée l'application.
 * @param {ReturnType<import('./config.js').lireConfig>} config
 */
export function creerApp(config) {
  const db = ouvrirBase(config.dossierDonnees);
  fs.mkdirSync(path.join(config.dossierDonnees, 'audio'), { recursive: true });
  fs.mkdirSync(path.join(config.dossierDonnees, 'bilans'), { recursive: true });

  const routeur = new Routeur();
  for (const m of [accueil, bilans, projets, planning, validations, notes, installation, reglagesRoutes, fluxIcs, majRoutes, notificationsRoutes]) m.enregistrer(routeur);

  const reglages = creerReglages(db, config);
  const etat = {
    derniersErreursIcs: [], dernierRafraichissement: null, minuterie: null, enCours: null,
    notion: null, minuterieNotion: null, notionEnCours: null,
    google: null, minuterieGoogle: null, googleEnCours: null,
  };
  let cacheGoogle = null; // { cle, client } : le jeton Google reste en mémoire entre deux appels

  const app = {
    db,
    config,
    routeur,
    etat,
    /** Réglages effectifs (base + variables d'environnement), relus à chaque appel. */
    reglages,
    /** Client Notion (le fetch peut être simulé par config.fetch dans les tests). */
    clientNotion: (jeton) => clientNotion(jeton, config.fetch ? { fetch: config.fetch } : {}),
    /** Client Google Calendar d'après les réglages effectifs (null si aucune clé), réutilisé tant que la clé ne change pas. */
    clientGoogle() {
      const g = reglages.google();
      if (!g) return null;
      const cle = `${g.client_email}\n${g.private_key}`;
      if (cacheGoogle?.cle !== cle) cacheGoogle = { cle, client: clientGoogle(g, config.fetch ? { fetch: config.fetch } : {}) };
      return cacheGoogle.client;
    },
    /** Vrai si au moins un agenda Google est configuré avec une clé. */
    googleConfigure() {
      const g = reglages.google();
      return !!(g && (g.agendas.principal || g.agendas.travail || g.agendas.cours));
    },
    /** Synchro Google Agenda (une seule à la fois). → { le, ok, erreurs, nombre, agendas } ; null si Google n'est pas configuré. */
    async synchroniserGoogle() {
      if (etat.googleEnCours) return etat.googleEnCours;
      const g = reglages.google();
      if (!g || !app.googleConfigure()) return null;
      etat.googleEnCours = synchroniserGoogle(db, g, app.clientGoogle(), { maintenant: config.horlogeGoogle?.() ?? new Date() })
        .then((r) => {
          etat.google = r;
          if (r.erreurs.length && config.journal) console.error(`google : ${r.erreurs.join(' ; ')}`);
          return r;
        })
        .finally(() => { etat.googleEnCours = null; });
      return etat.googleEnCours;
    },
    /** (Re)démarre la synchro Google toutes les 5 min d'après les réglages effectifs (sans redémarrage). */
    relancerGoogle() {
      if (etat.minuterieGoogle) clearInterval(etat.minuterieGoogle);
      etat.minuterieGoogle = null;
      if (!serveur.listening || !config.rafraichissementGoogle || !app.googleConfigure()) return;
      app.synchroniserGoogle().catch(() => {});
      etat.minuterieGoogle = setInterval(() => app.synchroniserGoogle().catch(() => {}), INTERVALLE_GOOGLE_MS);
      etat.minuterieGoogle.unref();
    },
    /** Relit les flux iCal du serveur (MONMATIN_ICS_URLS) et ceux de l'appli (une seule lecture à la fois). */
    async rafraichirAgenda() {
      if (etat.enCours) return etat.enCours;
      const flux = reglages.icsFlux();
      etat.enCours = rafraichirAgenda(db, flux, config.fetch ? { fetch: config.fetch } : {})
        .then((r) => {
          etat.derniersErreursIcs = r.erreurs;
          etat.dernierRafraichissement = new Date();
          // Résultat par flux, retrouvé par identifiant (Réglages).
          etat.ics = { le: iso(), flux: Object.fromEntries(r.parFlux.map((p) => [p.id, p])) };
          if (flux.length && r.erreurs.length && config.journal) console.error(`agenda : ${r.erreurs.join(' ; ')}`);
          return r;
        })
        .finally(() => { etat.enCours = null; });
      return etat.enCours;
    },
    /** (Re)démarre la lecture des flux iCal toutes les 15 min ; elle ne fait rien tant qu'aucun flux n'est configuré. */
    relancerIcs() {
      if (etat.minuterie) clearInterval(etat.minuterie);
      etat.minuterie = null;
      if (!serveur.listening || !config.rafraichissementIcs) return;
      const lire = () => { if (reglages.icsFlux().length) app.rafraichirAgenda().catch(() => {}); };
      lire();
      etat.minuterie = setInterval(lire, INTERVALLE_ICS_MS);
      etat.minuterie.unref();
    },
    /** Synchro Notion complète (une seule à la fois), avec la configuration Notion effective du moment. */
    async synchroniserNotion() {
      if (etat.notionEnCours) return etat.notionEnCours;
      const notion = reglages.notion();
      etat.notionEnCours = synchroniserNotion(db, notion, config.fetch ? { fetch: config.fetch } : {})
        .then((r) => {
          etat.notion = r;
          if (notion.jeton && r.erreurs.length && config.journal) console.error(`notion : ${r.erreurs.join(' ; ')}`);
          return r;
        })
        .finally(() => { etat.notionEnCours = null; });
      return etat.notionEnCours;
    },
    /**
     * Envoie tout de suite, sans attendre la synchro : coches, mises à jour, archivages, et tâches / projets créés dans l'appli
     * (page Objectifs). À lancer sans attendre (la réponse HTTP n'en dépend pas) ; ne lève jamais. Les erreurs vont dans l'état
     * de synchro (Réglages) et l'élément reste en attente pour la synchro suivante.
     */
    pousserNotion() {
      const notion = reglages.notion();
      if (!notion.jeton) return Promise.resolve();
      return envoyerVersNotion(db, notion, config.fetch ? { fetch: config.fetch } : {})
        .then((erreurs) => {
          if (!erreurs.length) return;
          etat.notion = { ...(etat.notion ?? {}), ok: false, erreurs, le: iso() };
          if (config.journal) console.error(`notion : ${erreurs.join(' ; ')}`);
        })
        .catch(() => {});
    },
    /** (Re)démarre la synchro Notion toutes les 10 min d'après la configuration effective (sans redémarrage). */
    relancerNotion() {
      if (etat.minuterieNotion) clearInterval(etat.minuterieNotion);
      etat.minuterieNotion = null;
      if (!serveur.listening || !config.synchroNotion || !reglages.notion().jeton) return;
      app.synchroniserNotion().catch(() => {});
      etat.minuterieNotion = setInterval(() => {
        if (reglages.notion().jeton) app.synchroniserNotion().catch(() => {});
      }, INTERVALLE_NOTION_MS);
      etat.minuterieNotion.unref();
    },
  };

  async function traiterApi(req, res, url) {
    if (AVEC_CORPS.has(req.method) && venueDUnAutreSite(req)) throw new ErreurHttp(403, 'requête venue d’un autre site : refusée');
    const trouve = routeur.trouver(req.method === 'HEAD' ? 'GET' : req.method, url.pathname);
    if (!trouve) throw new ErreurHttp(404, 'route inconnue');
    const { route, params } = trouve;

    if (route.agents) {
      const jetonAgents = reglages.jetonAgents();
      if (!jetonAgents) throw new ErreurHttp(503, 'jeton agents non configuré');
      const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
      if (!m || !egalTempsConstant(m[1].trim(), jetonAgents)) throw new ErreurHttp(401, 'jeton agents manquant ou invalide');
    }

    let corps = {};
    if (AVEC_CORPS.has(req.method)) corps = route.brut ? await lireCorpsBrut(req, route.brut) : await lireCorpsJson(req);
    const ctx = {
      req,
      params,
      query: url.searchParams,
      corps,
      db,
      config,
      app,
      maintenant() {
        try {
          return lireMaintenant(url.searchParams.get('maintenant')) ?? new Date();
        } catch (e) {
          throw new ErreurHttp(400, e.message);
        }
      },
    };
    const resultat = await route.gestionnaire(ctx);
    if (resultat && resultat.__reponse) envoyerJson(res, resultat.statut, resultat.corps);
    else envoyerJson(res, 200, resultat);
  }

  function traiterStatique(req, res, url, envoyerErreur) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return envoyerErreur(404, 'ressource introuvable');
    let racine = config.dossierWeb;
    let chemin = url.pathname;
    if (chemin === '/audio' || chemin.startsWith('/audio/')) {
      // Seuls les fichiers audio sont servis (pas les marqueurs .json ni usage.json).
      if (!/\.(mp3|m4a|opus|ogg|wav)$/i.test(chemin)) return envoyerErreur(404, 'ressource introuvable');
      racine = path.join(config.dossierDonnees, 'audio');
      chemin = chemin.slice('/audio'.length);
    }
    if (chemin === '/' || chemin === '') chemin = '/index.html';
    const fichier = resoudreChemin(racine, chemin);
    if (!fichier) return envoyerErreur(403, 'chemin refusé');
    return servirFichier(req, res, fichier, envoyerErreur);
  }

  const serveur = http.createServer(async (req, res) => {
    const t0 = process.hrtime.bigint();
    let cheminJournal = (req.url ?? '/').split('?')[0];
    res.on('finish', () => {
      if (!config.journal) return;
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      console.log(`${req.method} ${cheminJournal} ${res.statusCode} ${ms.toFixed(1)} ms`);
    });
    for (const [k, val] of Object.entries(EN_TETES_SECURITE)) res.setHeader(k, val);

    const envoyerErreur = (statut, message) => {
      if (res.headersSent) return res.destroy();
      envoyerJson(res, statut, { erreur: message });
    };

    try {
      // Chemin brut contrôlé avant normalisation par URL() (qui résoudrait « .. »).
      const brut = (req.url ?? '/').split('?')[0];
      if (!brut.startsWith('/')) throw new ErreurHttp(400, 'requête invalide');
      const url = new URL(req.url ?? '/', 'http://localhost');
      cheminJournal = url.pathname;

      // Contrôle du login Tailscale. Exemptés : /api/sante (contrôle local de update.sh)
      // et toute requête qui porte le jeton des agents (agents et scrapers locaux, sans en-tête Tailscale).
      if (config.logins.length && url.pathname !== '/api/sante') {
        const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
        const agentValide = !!(m && egalTempsConstant(m[1].trim(), reglages.jetonAgents()));
        const login = String(req.headers['tailscale-user-login'] ?? '').trim();
        if (!agentValide && (!login || !config.logins.includes(login))) throw new ErreurHttp(403, 'accès refusé');
      }

      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        await traiterApi(req, res, url);
        return;
      }
      // Traversée : on refuse tout segment « .. » du chemin brut (même encodé).
      let decode;
      try { decode = decodeURIComponent(brut); } catch { throw new ErreurHttp(400, 'chemin invalide'); }
      if (decode.split(/[\\/]+/).includes('..')) throw new ErreurHttp(403, 'chemin refusé');
      traiterStatique(req, res, url, envoyerErreur);
    } catch (e) {
      if (e instanceof ErreurHttp) {
        envoyerErreur(e.statut, e.message);
      } else {
        console.error(`erreur interne sur ${req.method} ${cheminJournal} :`, e);
        envoyerErreur(500, 'erreur interne du serveur');
      }
    }
  });
  serveur.keepAliveTimeout = 5000;
  serveur.headersTimeout = 15000;
  serveur.requestTimeout = 120000; // envoi d'un morceau de musique depuis le téléphone

  app.serveur = serveur;
  app.claude = creerClaude({ config, reglages });
  app.maj = creerMaj({ config });
  app.bilan = creerBilan({ db, config, reglages, serveur, detectionEnCours: () => app.bilanNotion?.detectionEnCours() ?? null });
  /** Bilans lus dans la page Notion (source « notion » des réglages du bilan). */
  app.bilanNotion = creerSynchroBilans({ db, config, reglages, app });
  /** Audio du podcast fabriqué par Azure AI Speech (inactif sans SPEECH_KEY). */
  app.audio = creerAudioPodcast({ db, config, apresGeneration: (date) => app.musique.preparer(date) });
  /** Musique de fond : version « voix + musique » de chaque podcast (ffmpeg). */
  app.musique = creerMusique({ db, config });
  /** Météo du jour écrite dans Notion (inactif sans OPENWEATHER_API_KEY). */
  app.meteoNotion = creerMeteo({ db, config, reglages, app });
  app.assistantNote = creerAssistantNote({ db, config, reglages, claude: app.claude, app });
  app.notifications = creerNotifications({ db, config, app });

  /** Démarre l'écoute (port 0 = port libre, utile aux tests). */
  app.demarrer = (port = config.port, hote = config.hote) => new Promise((resolve, reject) => {
    serveur.once('error', reject);
    serveur.listen(port, hote, () => {
      serveur.off('error', reject);
      app.relancerIcs();
      app.relancerNotion();
      app.relancerGoogle();
      app.bilanNotion.demarrer(); // d'abord : lance la détection de la source, que le planificateur attend
      app.bilan.demarrer();
      app.meteoNotion.demarrer();
      app.notifications.demarrer();
      app.audio.demander().catch(() => {}); // rattrape un audio manquant (redémarrage en cours de journée)
      resolve(serveur.address());
    });
  });

  /** Arrêt propre : plus de nouvelles connexions, base fermée. */
  app.arreter = () => new Promise((resolve) => {
    if (etat.minuterie) clearInterval(etat.minuterie);
    if (etat.minuterieNotion) clearInterval(etat.minuterieNotion);
    if (etat.minuterieGoogle) clearInterval(etat.minuterieGoogle);
    app.bilan.arreter();
    app.bilanNotion.arreter();
    app.meteoNotion.arreter();
    app.audio.arreter();
    app.musique.arreter();
    app.notifications.arreter();
    const fermerBase = () => {
      try { db.close(); } catch { /* déjà fermée */ }
      resolve();
    };
    if (!serveur.listening) return fermerBase();
    serveur.close(fermerBase);
    serveur.closeIdleConnections?.();
    setTimeout(() => serveur.closeAllConnections?.(), 3000).unref();
  });

  return app;
}
