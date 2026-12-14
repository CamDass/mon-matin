// Claude Code côté serveur : détection de la session de la machine (`claude auth status`), jeton ou clé
// d'API enregistrés. L'appli ne connecte jamais elle-même : la connexion se fait dans un terminal.
// L'exécutable se règle avec MONMATIN_CLAUDE_BIN (défaut « claude » ; une liste JSON ["node","faux.js"]
// est acceptée, utile aux tests). Sous Windows, `claude` est un .cmd : on passe par le shell.
import { spawn, spawnSync } from 'node:child_process';
import { ErreurHttp } from './router.js';

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const DELAI_ETAT_MS = 15_000;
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

/** Copie de l'environnement sans la configuration Notion (MONMATIN_NOTION_*) : Claude et ses agents n'y ont pas accès. */
export function envSansNotion(base = process.env) {
  const env = { ...base };
  for (const cle of Object.keys(env)) if (cle.startsWith('MONMATIN_NOTION_')) delete env[cle];
  delete env.SPEECH_KEY; // clé de la voix Azure : réservée au serveur
  delete env.OPENWEATHER_API_KEY; // clé météo : réservée au serveur
  return env;
}

/** Environnement des processus Claude : la méthode enregistrée décide du jeton ou de la clé transmis. */
export function envClaude(claude, base = process.env) {
  const env = envSansNotion(base);
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  delete env.ANTHROPIC_API_KEY;
  if (claude?.methode === 'jeton' && claude.jeton) env.CLAUDE_CODE_OAUTH_TOKEN = claude.jeton;
  else if (claude?.methode === 'cle' && claude.cle) env.ANTHROPIC_API_KEY = claude.cle;
  return env;
}

/** Gestion de Claude Code pour un serveur : `reglages` donne la méthode d'authentification enregistrée. */
export function creerClaude({ config, reglages }) {
  const etat = { cache: null };
  const env = () => envClaude(reglages.claude(), process.env);

  /** Objet « claude » des routes d'installation (jamais de secret, jamais l'e-mail du compte). */
  async function lireEtat({ force = false } = {}) {
    if (!force && etat.cache && Date.now() - etat.cache.t < CACHE_ETAT_MS) {
      return { ...etat.cache.v };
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
    return { ...resultat };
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

  return { lireEtat, enregistrerJeton, oublier };
}
