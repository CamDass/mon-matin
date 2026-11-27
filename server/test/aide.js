// Outils communs aux tests : application dans un dossier temporaire, requêtes HTTP.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lireConfig } from '../src/config.js';
import { creerApp } from '../src/app.js';

export const JETON = 'jeton-de-test-0123456789';

/** Démarre une application sur un port libre, base dans un dossier temporaire. */
export async function demarrerApp(surcharges = {}) {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-matin-test-'));
  const config = lireConfig({}, {
    dossierDonnees: dossier,
    journal: false,
    rafraichissementIcs: false,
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
