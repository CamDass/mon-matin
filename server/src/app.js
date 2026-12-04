// Assemblage : serveur HTTP, en-têtes de sécurité, authentification, API, fichiers statiques.
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { ouvrirBase } from './db.js';
import { lireMaintenant } from './dates.js';
import { ErreurHttp, lireCorpsJson, Routeur } from './router.js';
import { resoudreChemin, servirFichier } from './statique.js';
import { rafraichirAgenda } from './agenda.js';
import { clientNotion } from './notion.js';
import { pousserTaches, synchroniserNotion } from './synchro-notion.js';
import * as accueil from './routes/accueil.js';
import * as bilans from './routes/bilans.js';
import * as projets from './routes/projets.js';
import * as planning from './routes/planning.js';
import * as validations from './routes/validations.js';
import * as notes from './routes/notes.js';
import * as installation from './routes/installation.js';
import * as reglagesRoutes from './routes/reglages.js';
import { creerReglages } from './reglages.js';
import { creerClaude } from './claude.js';
import { creerBilan } from './bilan-quotidien.js';

export const EN_TETES_SECURITE = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; "
    + "connect-src 'self'; media-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

const INTERVALLE_ICS_MS = 15 * 60 * 1000;
const INTERVALLE_NOTION_MS = 10 * 60 * 1000;
const AVEC_CORPS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Comparaison en temps constant (via empreintes de même longueur). */
function egalTempsConstant(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb) && String(a).length === String(b).length;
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
  for (const m of [accueil, bilans, projets, planning, validations, notes, installation, reglagesRoutes]) m.enregistrer(routeur);

  const reglages = creerReglages(db, config);
  const etat = {
    derniersErreursIcs: [], dernierRafraichissement: null, minuterie: null, enCours: null,
    notion: null, minuterieNotion: null, notionEnCours: null,
  };

  const app = {
    db,
    config,
    routeur,
    etat,
    /** Réglages effectifs (base + variables d'environnement), relus à chaque appel. */
    reglages,
    /** Client Notion (le fetch peut être simulé par config.fetch dans les tests). */
    clientNotion: (jeton) => clientNotion(jeton, config.fetch ? { fetch: config.fetch } : {}),
    /** Relit les flux iCal (une seule lecture à la fois). */
    async rafraichirAgenda() {
      if (etat.enCours) return etat.enCours;
      etat.enCours = rafraichirAgenda(db, config.icsUrls)
        .then((r) => {
          etat.derniersErreursIcs = r.erreurs;
          etat.dernierRafraichissement = new Date();
          if (config.icsUrls.length && r.erreurs.length && config.journal) console.error(`agenda : ${r.erreurs.join(' ; ')}`);
          return r;
        })
        .finally(() => { etat.enCours = null; });
      return etat.enCours;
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
    /** Envoie tout de suite les coches faites dans l'appli (sans attendre la synchro). */
    pousserNotion() {
      const { jeton } = reglages.notion();
      if (!jeton) return;
      pousserTaches(db, app.clientNotion(jeton))
        .then((erreurs) => { if (erreurs.length && config.journal) console.error(`notion : ${erreurs.join(' ; ')}`); })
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
    const trouve = routeur.trouver(req.method === 'HEAD' ? 'GET' : req.method, url.pathname);
    if (!trouve) throw new ErreurHttp(404, 'route inconnue');
    const { route, params } = trouve;

    if (route.agents) {
      const jetonAgents = reglages.jetonAgents();
      if (!jetonAgents) throw new ErreurHttp(503, 'jeton agents non configuré');
      const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
      if (!m || !egalTempsConstant(m[1].trim(), jetonAgents)) throw new ErreurHttp(401, 'jeton agents manquant ou invalide');
    }

    const corps = AVEC_CORPS.has(req.method) ? await lireCorpsJson(req) : {};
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
  serveur.requestTimeout = 30000;

  app.serveur = serveur;
  app.claude = creerClaude({ config, reglages });
  app.bilan = creerBilan({ db, config, reglages, serveur });

  /** Démarre l'écoute (port 0 = port libre, utile aux tests). */
  app.demarrer = (port = config.port, hote = config.hote) => new Promise((resolve, reject) => {
    serveur.once('error', reject);
    serveur.listen(port, hote, () => {
      serveur.off('error', reject);
      if (config.icsUrls.length && config.rafraichissementIcs) {
        app.rafraichirAgenda().catch(() => {});
        etat.minuterie = setInterval(() => app.rafraichirAgenda().catch(() => {}), INTERVALLE_ICS_MS);
        etat.minuterie.unref();
      }
      app.relancerNotion();
      app.bilan.demarrer();
      resolve(serveur.address());
    });
  });

  /** Arrêt propre : plus de nouvelles connexions, base fermée. */
  app.arreter = () => new Promise((resolve) => {
    if (etat.minuterie) clearInterval(etat.minuterie);
    if (etat.minuterieNotion) clearInterval(etat.minuterieNotion);
    app.bilan.arreter();
    app.claude.arreterConnexion();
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
