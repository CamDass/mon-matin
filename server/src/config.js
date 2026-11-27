// Configuration par variables d'environnement (voir server/README.md et deploy/env.example).
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
 *   jetonAgents:string, icsUrls:string[], journal:boolean, rafraichissementIcs:boolean}}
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
    journal: true,
    rafraichissementIcs: true,
    ...surcharges,
  };
}
