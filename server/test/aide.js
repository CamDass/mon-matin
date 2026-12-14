// Outils communs aux tests : application dans un dossier temporaire, requêtes HTTP.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lireConfig } from '../src/config.js';
import { creerApp } from '../src/app.js';

export const JETON = 'jeton-de-test-0123456789';
export const FAUX_CLAUDE = fileURLToPath(new URL('./faux-claude.mjs', import.meta.url));
export const FAUX_LANCEUR = fileURLToPath(new URL('./faux-lanceur.mjs', import.meta.url));

/**
 * Démarre une application sur un port libre, base dans un dossier temporaire.
 * Par défaut : faux Claude Code, faux lanceur de bilan, ni synchro Notion ni planificateurs
 * (les tests qui les veulent les activent). `env` simule les variables d'environnement du serveur.
 */
export async function demarrerApp(surcharges = {}, env = {}) {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-matin-test-'));
  const config = lireConfig(env, {
    dossierDonnees: dossier,
    journal: false,
    rafraichissementIcs: false,
    rafraichissementGoogle: false,
    rafraichissementGoogle: false,
    synchroNotion: false,
    planificateurBilan: false,
    planificateurMeteo: false,
    claudeBin: [process.execPath, FAUX_CLAUDE],
    lanceurBilan: [process.execPath, FAUX_LANCEUR],
    jetonAgents: JETON,
    ...surcharges,
  });
  const app = creerApp(config);
  const adresse = await app.demarrer(0, '127.0.0.1');
  const base = `http://127.0.0.1:${adresse.port}`;

  async function requete(methode, chemin, { corps, enTetes = {}, brut = false } = {}) {
    const init = { method: methode, headers: { ...enTetes } };
    if (corps !== undefined) {
      init.body = typeof corps === 'string' ? corps : JSON.stringify(corps);
      init.headers['Content-Type'] = 'application/json';
    }
    const rep = await fetch(base + chemin, init);
    const texte = await rep.text();
    let json = null;
    if (!brut) {
      try { json = texte ? JSON.parse(texte) : null; } catch { json = null; }
    }
    return { statut: rep.status, corps: json, texte, enTetes: rep.headers };
  }

  return {
    app,
    db: app.db,
    dossier,
    base,
    requete,
    get: (c, o) => requete('GET', c, o),
    post: (c, corps, o = {}) => requete('POST', c, { ...o, corps }),
    patch: (c, corps, o = {}) => requete('PATCH', c, { ...o, corps }),
    put: (c, corps, o = {}) => requete('PUT', c, { ...o, corps }),
    del: (c, o) => requete('DELETE', c, o),
    agents: { Authorization: `Bearer ${JETON}` },
    async fermer() {
      await app.arreter();
      fs.rmSync(dossier, { recursive: true, force: true });
    },
  };
}
