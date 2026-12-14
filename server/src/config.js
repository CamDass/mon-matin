// Configuration par variables d'environnement (voir server/README.md et deploy/env.example).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { idPage } from './notion.js';
import { lireBinClaude } from './claude.js';
import { MAX_CARACTERES_DEFAUT, REGION_DEFAUT, VOIX_DEFAUT, VOIX_REPLI } from './azure-tts.js';

/** Racine du projet (dossier qui contient package.json, server/, web/). */
export const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const VERSION = '1.0.0';

function parseEnv(texte) {
  return Object.fromEntries(texte.split(/\r?\n/).map((l) => /^\s*([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/.exec(l)).filter(Boolean)
    .map((m) => [m[1], m[2].replace(/^(['"])(.*)\1$/, '$2')]));
}

/** Charge `.env` (racine du projet, ignoré par Git) sans écraser les variables déjà définies. Faux s'il n'existe pas. */
export function chargerEnvLocal(racine = RACINE, env = process.env) {
  const fichier = path.join(racine, '.env');
  if (!fs.existsSync(fichier)) return false;
  try {
    if (env === process.env) process.loadEnvFile(fichier); // natif : n'écrase rien
    else for (const [k, v] of Object.entries(parseEnv(fs.readFileSync(fichier, 'utf8')))) if (!(k in env)) env[k] = v;
    return true;
  } catch {
    return false;
  }
}

function liste(valeur, separateur) {
  return String(valeur ?? '')
    .split(separateur)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Lit la configuration. `surcharges` permet aux tests d'imposer des valeurs.
 * @returns {{port:number, hote:string, dossierDonnees:string, dossierWeb:string, logins:string[],
 *   jetonAgents:string, icsUrls:string[], notion:{jeton:string, objectifs:string|null, emploiDuTemps:string|null, memoire:string|null},
 *   journal:boolean, rafraichissementIcs:boolean, rafraichissementGoogle:boolean, rafraichissementGoogle:boolean, synchroNotion:boolean, planificateurBilan:boolean, planificateurMeteo:boolean,
 *   uniteMaj:string, dossierApp:string, binGit:string|string[],
 *   claudeBin:string[], lanceurBilan:string[]|null, fetch:Function|undefined, env:object}}
 */
export function lireConfig(env = process.env, surcharges = {}) {
  const port = Number.parseInt(env.MONMATIN_PORT ?? '', 10);
  const dossierDonnees = env.MONMATIN_DATA?.trim()
    ? path.resolve(RACINE, env.MONMATIN_DATA.trim())
    : path.join(RACINE, 'data');
  return {
    port: Number.isInteger(port) && port >= 0 && port < 65536 ? port : 3080,
    hote: env.MONMATIN_HOTE?.trim() || '127.0.0.1',
    dossierDonnees,
    dossierWeb: path.join(RACINE, 'web'),
    logins: liste(env.MONMATIN_LOGINS, ','),
    jetonAgents: (env.MONMATIN_JETON_AGENTS ?? '').trim(),
    icsUrls: liste(env.MONMATIN_ICS_URLS, /[\s,]+/),
    notion: {
      jeton: (env.MONMATIN_NOTION_TOKEN ?? '').trim(),
      objectifs: idPage(env.MONMATIN_NOTION_OBJECTIFS),
      emploiDuTemps: idPage(env.MONMATIN_NOTION_EMPLOI_DU_TEMPS),
      memoire: idPage(env.MONMATIN_NOTION_MEMOIRE),
    },
    env,
    // Voix du podcast (Azure AI Speech) : la clé vient de l'environnement seulement (jamais de l'appli ni de la base).
    azure: {
      cle: (env.SPEECH_KEY ?? '').trim(),
      region: (env.SPEECH_REGION ?? '').trim() || REGION_DEFAUT,
      voix: (env.MONMATIN_AZURE_VOIX ?? '').trim() || VOIX_DEFAUT,
      voixRepli: (env.MONMATIN_AZURE_VOIX_REPLI ?? '').trim() || VOIX_REPLI,
      maxCaracteres: Number.parseInt(env.MONMATIN_AZURE_MAX_CARACTERES ?? '', 10) > 0
        ? Number.parseInt(env.MONMATIN_AZURE_MAX_CARACTERES, 10) : MAX_CARACTERES_DEFAUT,
    },
    // Météo du jour écrite dans Notion (OpenWeather) : clé dans l'environnement seulement.
    openWeather: { cle: (env.OPENWEATHER_API_KEY ?? '').trim() },
    // ffmpeg : mixage de la musique de fond et mise en forme de la voix.
    ffmpeg: env.MONMATIN_FFMPEG?.trim() || 'ffmpeg',
    // Claude Code : MONMATIN_CLAUDE_BIN (chemin ou liste JSON), voir claude.js.
    claudeBin: lireBinClaude(env.MONMATIN_CLAUDE_BIN),
    // Commande du lanceur de bilan (défaut : node matin/lancer.mjs) ; les tests y mettent un faux lanceur.
    lanceurBilan: null,
    // Mise à jour depuis l'appli (maj.js) : unité systemd présente = mode serveur ; sinon git pull local.
    uniteMaj: '/etc/systemd/system/mon-matin-maj.path',
    dossierApp: RACINE,
    binGit: 'git',
    // fetch utilisé pour Notion, Google Agenda et le géocodage météo (les tests y mettent un faux).
    fetch: undefined,
    journal: true,
    rafraichissementIcs: true,
    rafraichissementGoogle: true,
    synchroNotion: true,
    planificateurBilan: true,
    planificateurMeteo: true,
    ...surcharges,
  };
}
