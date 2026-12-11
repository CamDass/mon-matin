// Configuration par variables d'environnement (voir server/README.md et deploy/env.example).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { idPage } from './notion.js';
import { lireBinClaude } from './claude.js';

/** Racine du projet (dossier qui contient package.json, server/, web/). */
export const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const VERSION = '1.0.0';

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
 *   journal:boolean, rafraichissementIcs:boolean, rafraichissementGoogle:boolean, rafraichissementGoogle:boolean, synchroNotion:boolean, planificateurBilan:boolean,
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
    rafraichissementGoogle: true,
    synchroNotion: true,
    planificateurBilan: true,
    ...surcharges,
  };
}
