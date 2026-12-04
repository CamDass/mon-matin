// Claude Code piloté par le serveur : état de la connexion (`claude auth status`), connexion à
// l'abonnement sans terminal (`claude auth login --claudeai`), jeton ou clé d'API enregistrés.
// L'exécutable se règle avec MONMATIN_CLAUDE_BIN (défaut « claude » ; une liste JSON ["node","faux.js"]
// est acceptée, utile aux tests). Sous Windows, `claude` est un .cmd : on passe par le shell.
import { spawn, spawnSync } from 'node:child_process';
import { ErreurHttp } from './router.js';

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const RE_URL_CONNEXION = /https:\/\/[^\s"'<>]*oauth\/authorize[^\s"'<>]*/;
const DELAI_ETAT_MS = 15_000;
const DELAI_URL_MS = 20_000;
const DELAI_CODE_MS = 60_000;
const DELAI_CONNEXION_MS = 10 * 60_000;
const CACHE_ETAT_MS = 10_000;

/** Valeur de MONMATIN_CLAUDE_BIN → [commande, ...arguments fixes]. */
export function lireBinClaude(valeur) {
  const s = String(valeur ?? '').trim();
  if (!s) return ['claude'];
  if (s.startsWith('[')) {
    try {
      const l = JSON.parse(s);
      if (Array.isArray(l) && l.length && l.every((x) => typeof x === 'string' && x)) return l;
    } catch { /* valeur ordinaire */ }
  }
  return [s];
}

const SANS_GUILLEMETS = /^[\w./:=@%+,\\-]+$/;
const citer = (a) => (SANS_GUILLEMETS.test(a) ? a : `"${String(a).replace(/"/g, '\\"')}"`);

/** Lance Claude Code (shell sous Windows pour le .cmd ; les arguments sont des options fixes, jamais saisis). */
export function spawnClaude(bin, args, options = {}) {
  const [cmd, ...prefixe] = bin;
  const tous = [...prefixe, ...args];
  if (process.platform === 'win32' && !/\.(exe|com)$/i.test(cmd)) {
    return spawn([cmd, ...tous].map(citer).join(' '), { ...options, shell: true, windowsHide: true });
  }
  return spawn(cmd, tous, { ...options, windowsHide: true });
}

/** Arrête un processus enfant (et ses descendants sous Windows). */
export function tuer(enfant) {
  if (!enfant || enfant.exitCode !== null || enfant.killed) return;
  try {
    if (process.platform === 'win32' && enfant.pid) spawnSync('taskkill', ['/pid', String(enfant.pid), '/T', '/F'], { windowsHide: true });
    else enfant.kill('SIGTERM');
  } catch { /* déjà terminé */ }
}

/** Exécute une commande Claude et attend sa fin. → { code, sortie } (code null : délai dépassé ou lancement impossible). */
export function executer(bin, args, { env, cwd, delaiMs = DELAI_ETAT_MS, entree } = {}) {
  return new Promise((resolve) => {
    let sortie = '';
    let fini = false;
    let minuteur = null;
    const terminer = (code) => {
      if (fini) return;
      fini = true;
      clearTimeout(minuteur);
      resolve({ code, sortie: sortie.replace(ANSI, '') });
    };
    let enfant;
    try {
      enfant = spawnClaude(bin, args, { env, cwd, stdio: [entree === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    } catch (e) {
      return resolve({ code: null, sortie: e.message });
    }
    minuteur = setTimeout(() => { tuer(enfant); terminer(null); }, delaiMs);
    const ajouter = (d) => { if (sortie.length < 100_000) sortie += d; };
    enfant.stdout.on('data', ajouter);
    enfant.stderr.on('data', ajouter);
    enfant.on('error', (e) => { ajouter(e.message); terminer(null); });
    enfant.on('close', (code) => terminer(code));
    if (entree !== undefined) {
      enfant.stdin.on('error', () => {});
      enfant.stdin.end(entree);
    }
  });
}

/** Environnement des processus Claude : la méthode enregistrée décide du jeton ou de la clé transmis. */
export function envClaude(claude, base = process.env) {
  const env = { ...base };
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  delete env.ANTHROPIC_API_KEY;
  if (claude?.methode === 'jeton' && claude.jeton) env.CLAUDE_CODE_OAUTH_TOKEN = claude.jeton;
  else if (claude?.methode === 'cle' && claude.cle) env.ANTHROPIC_API_KEY = claude.cle;
  return env;
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Dernières lignes utiles d'une sortie d'erreur, sans lien ni code collé. */
function resumer(sortie, secrets = []) {
  let t = sortie.replace(RE_URL_CONNEXION, '[lien]');
  for (const s of secrets) if (s) t = t.split(s).join('[code]');
  const lignes = t.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^paste code here/i.test(l) && !/^if the browser didn/i.test(l));
  return lignes.slice(-3).join(' ').slice(0, 300);
}

/** Gestion de Claude Code pour un serveur : `reglages` donne la méthode d'authentification enregistrée. */
export function creerClaude({ config, reglages }) {
  const etat = { connexion: null, cache: null };
  const env = () => envClaude(reglages.claude(), process.env);

  function connexionEnCours() {
    return !!(etat.connexion && !etat.connexion.fini);
  }

  /** Objet « claude » des routes d'installation (jamais de secret, jamais l'e-mail du compte). */
  async function lireEtat({ force = false } = {}) {
    if (!force && etat.cache && Date.now() - etat.cache.t < CACHE_ETAT_MS) {
      return { ...etat.cache.v, connexion_en_cours: connexionEnCours() };
    }
    const enregistre = reglages.claude();
    const base = { installe: false, version: null, connecte: false, methode: enregistre.methode ?? null, abonnement: null };
    const v = await executer(config.claudeBin, ['--version'], { env: env() });
    let resultat = base;
    if (v.code === 0) {
      resultat = { ...base, installe: true, version: /(\d+\.\d+\.\d+\S*)/.exec(v.sortie)?.[1] ?? null };
      const s = await executer(config.claudeBin, ['auth', 'status'], { env: env() });
      let json = null;
      try { json = JSON.parse(/\{[\s\S]*\}/.exec(s.sortie)?.[0] ?? ''); } catch { /* sortie illisible */ }
      if (json?.loggedIn === true) {
        resultat.connecte = true;
        resultat.methode = enregistre.methode ?? 'compte';
        resultat.abonnement = typeof json.subscriptionType === 'string' && json.subscriptionType ? json.subscriptionType.toLowerCase() : null;
      } else {
        resultat.methode = enregistre.methode ?? null;
      }
    }
    etat.cache = { t: Date.now(), v: resultat };
    return { ...resultat, connexion_en_cours: connexionEnCours() };
  }

  function arreterConnexion() {
    const c = etat.connexion;
    etat.connexion = null;
    if (!c) return;
    clearTimeout(c.minuteur);
    tuer(c.enfant);
  }

  /** Lance `claude auth login --claudeai` et renvoie l'adresse de connexion à ouvrir. */
  async function demarrerConnexion() {
    const e = await lireEtat({ force: true });
    if (!e.installe) throw new ErreurHttp(409, "Claude Code n'est pas installé : npm install -g @anthropic-ai/claude-code");
    arreterConnexion();
    const c = { enfant: null, sortie: '', url: null, fini: false, code: null, minuteur: null };
    try {
      c.enfant = spawnClaude(config.claudeBin, ['auth', 'login', '--claudeai'], { env: env(), stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      throw new ErreurHttp(502, `Impossible de lancer Claude Code : ${err.message}`);
    }
    const lire = (d) => {
      if (c.sortie.length < 100_000) c.sortie += d;
      if (!c.url) c.url = RE_URL_CONNEXION.exec(c.sortie.replace(ANSI, ''))?.[0] ?? null;
    };
    c.enfant.stdout.on('data', lire);
    c.enfant.stderr.on('data', lire);
    c.enfant.stdin.on('error', () => {});
    c.enfant.on('error', (err) => { lire(err.message); c.fini = true; });
    c.enfant.on('close', (code) => { c.fini = true; c.code = code; });
    // Sans code collé au bout de 10 minutes, on abandonne.
    c.minuteur = setTimeout(() => { if (etat.connexion === c) arreterConnexion(); }, DELAI_CONNEXION_MS);
    c.minuteur.unref();
    etat.connexion = c;
    const limite = Date.now() + DELAI_URL_MS;
    while (!c.url && !c.fini && Date.now() < limite) await pause(50);
    if (!c.url) {
      const detail = resumer(c.sortie);
      arreterConnexion();
      throw new ErreurHttp(502, `Claude Code n'a pas donné de lien de connexion${detail ? ` : ${detail}` : ''}`);
    }
    return { url: c.url };
  }

  /** Écrit le code collé par l'utilisateur et attend la fin de la connexion. */
  async function envoyerCode(code) {
    const c = etat.connexion;
    if (!c || c.fini) {
      etat.connexion = null;
      if (c) clearTimeout(c.minuteur);
      // Sur un PC, le navigateur ouvert par Claude Code termine souvent la connexion tout seul
      // (retour sur localhost) : le processus est déjà fini quand le code arrive. On regarde l'état réel.
      const reel = await lireEtat({ force: true });
      if (reel.connecte) return reel;
      if (c) {
        const detail = resumer(c.sortie, [code]);
        throw new ErreurHttp(400, `La connexion s'est arrêtée avant la saisie du code${detail ? ` : ${detail}` : ''}. Relance « Se connecter avec Claude ».`);
      }
      throw new ErreurHttp(409, "Aucune connexion en cours : clique d'abord sur « Se connecter avec Claude ».");
    }
    c.enfant.stdin.write(`${code}\n`);
    const limite = Date.now() + DELAI_CODE_MS;
    while (!c.fini && Date.now() < limite) await pause(50);
    if (!c.fini) {
      arreterConnexion();
      throw new ErreurHttp(400, "Claude Code n'a pas répondu à temps : relance la connexion.");
    }
    clearTimeout(c.minuteur);
    etat.connexion = null;
    etat.cache = null;
    if (c.code !== 0) {
      const detail = resumer(c.sortie, [code]);
      throw new ErreurHttp(400, `Code refusé${detail ? ` : ${detail}` : ''}`);
    }
    const apres = await lireEtat({ force: true });
    if (!apres.connecte) throw new ErreurHttp(400, "Claude Code ne se déclare pas connecté après la saisie du code : relance la connexion.");
    return apres;
  }

  /** Enregistre un jeton `claude setup-token` (sk-ant-oat…) ou une clé d'API (sk-ant-api…). */
  async function enregistrerJeton(valeur) {
    const s = String(valeur ?? '').trim();
    if (/\s/.test(s) || s.length < 20) throw new ErreurHttp(400, 'Ce jeton est invalide : colle-le en entier, sans espace.');
    if (s.startsWith('sk-ant-oat')) reglages.ecrireClaude({ methode: 'jeton', jeton: s });
    else if (s.startsWith('sk-ant-api')) reglages.ecrireClaude({ methode: 'cle', cle: s });
    else throw new ErreurHttp(400, 'Jeton non reconnu : il doit commencer par sk-ant-oat (abonnement) ou sk-ant-api (clé d\'API).');
    etat.cache = null;
    return lireEtat({ force: true });
  }

  function oublier() {
    reglages.ecrireClaude({ methode: null });
    etat.cache = null;
  }

  return { lireEtat, demarrerConnexion, envoyerCode, enregistrerJeton, oublier, arreterConnexion, connexionEnCours };
}
