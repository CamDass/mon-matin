// Écran d'arrivée : état de l'installation, connexion à Notion et à Claude, fin de l'installation.
// Aucune réponse ne contient de secret (jeton Notion, jeton ou clé Claude, jeton agents) : seulement
// « configure » et les 4 derniers caractères du jeton Notion.
import { iso } from '../dates.js';
import { ErreurHttp } from '../router.js';
import { idPage } from '../notion.js';
import { PAGES, preparerPagesNotion } from '../notion-pages.js';
import { finSecret } from '../reglages.js';
import * as v from '../valider.js';

const adressePage = (id) => `https://www.notion.so/${id.replace(/-/g, '')}`;

/** Pages Notion effectives au format de l'API (adresse et titre, sans appel réseau). */
function pagesNotion(n) {
  const f = (id, cle) => (id ? { url: adressePage(id), titre: PAGES[cle].titre } : null);
  return {
    objectifs: f(n.objectifs, 'objectifs'),
    emploi_du_temps: f(n.emploiDuTemps, 'emploiDuTemps'),
    memoire: f(n.memoire, 'memoire'),
  };
}

export function etatNotion(app) {
  const n = app.reglages.notion();
  return { configure: !!n.jeton, source: n.source, fin_jeton: finSecret(n.jeton), pages: pagesNotion(n) };
}

const MESSAGE_SANS_PAGE = "L'intégration ne voit aucune page : dans Notion, crée une page (par exemple « Mon matin »), "
  + 'ouvre ••• → Connexions et ajoute ton intégration, puis réessaie.';

export function enregistrer(r) {
  r.get('/api/installation', async ({ app }) => ({
    terminee: app.reglages.terminee(),
    notion: etatNotion(app),
    claude: await app.claude.lireEtat(),
    a_propos: { rempli: app.reglages.aPropos().trim() !== '' },
  }));

  // ------------------------------------------------------------------ Notion
  r.post('/api/installation/notion', async ({ app, corps }) => {
    v.objet(corps);
    const saisi = v.texte(corps.jeton, 'jeton', { max: 500 });
    const parentSaisi = v.texte(corps.parent, 'parent', { max: 500 });
    const actuel = app.reglages.notion();
    const jeton = saisi || actuel.jeton;
    if (!jeton) throw new ErreurHttp(400, "Colle d'abord le jeton de ton intégration Notion.");
    if (/\s/.test(jeton)) throw new ErreurHttp(400, 'Le jeton Notion ne contient pas d\'espace : colle-le en entier.');
    let parent = actuel.parent;
    if (parentSaisi) {
      parent = idPage(parentSaisi);
      if (!parent) throw new ErreurHttp(400, "L'adresse de la page parente n'est pas une adresse de page Notion.");
    }

    const client = app.clientNotion(jeton);
    try {
      await client.appel('GET', '/users/me');
    } catch (e) {
      const detail = e.message.replace(/^Notion : /, '');
      throw new ErreurHttp(e.statut ? 400 : 502, e.statut ? `Jeton Notion refusé : ${detail}` : `Notion est injoignable : ${detail}`);
    }

    let accessibles = null;
    const res = await preparerPagesNotion({
      client,
      existants: { objectifs: actuel.objectifs, emploiDuTemps: actuel.emploiDuTemps, memoire: actuel.memoire },
      parent,
      choisirParent: async (liste) => { accessibles = liste; return null; },
    });

    // Le jeton et ce qui a été trouvé ou créé sont gardés tout de suite, même s'il reste à choisir une page parente.
    const enregistre = app.reglages.notionEnregistre();
    app.reglages.ecrireNotion({
      jeton: saisi || enregistre.jeton || (actuel.source === 'env' ? null : jeton),
      objectifs: res.pages.objectifs?.id ?? enregistre.objectifs,
      emploi_du_temps: res.pages.emploiDuTemps?.id ?? enregistre.emploi_du_temps,
      memoire: res.pages.memoire?.id ?? enregistre.memoire,
      parent: res.parent ?? parent ?? enregistre.parent,
    });
    app.relancerNotion();

    if (accessibles !== null) {
      return {
        ok: false,
        besoin_parent: true,
        pages_accessibles: accessibles.map((p) => ({ id: p.id, titre: p.titre || '(sans titre)' })),
        erreurs: [accessibles.length ? 'Choisis la page où ranger Objectifs, Emploi du temps et Mémoire.' : MESSAGE_SANS_PAGE],
      };
    }
    return { ok: res.erreurs.length === 0, pages: etatNotion(app).pages, erreurs: res.erreurs };
  });

  r.delete('/api/installation/notion', ({ app }) => {
    app.reglages.oublierNotion();
    app.relancerNotion();
    return { ok: true, notion: etatNotion(app) };
  });

  // ------------------------------------------------------------------ Claude
  r.get('/api/installation/claude', ({ app }) => app.claude.lireEtat({ force: true }));

  r.post('/api/installation/claude/connexion', ({ app }) => app.claude.demarrerConnexion());

  r.post('/api/installation/claude/code', async ({ app, corps }) => {
    v.objet(corps);
    const code = v.texte(corps.code, 'code', { requis: true, max: 2000 });
    if (/[\r\n]/.test(code)) throw new ErreurHttp(400, '« code » ne doit tenir que sur une ligne');
    return app.claude.envoyerCode(code);
  });

  r.post('/api/installation/claude/jeton', async ({ app, corps }) => {
    v.objet(corps);
    const jeton = v.texte(corps.jeton, 'jeton', { requis: true, max: 500 });
    return app.claude.enregistrerJeton(jeton);
  });

  r.delete('/api/installation/claude', async ({ app }) => {
    app.claude.oublier();
    return app.claude.lireEtat({ force: true });
  });

  r.post('/api/installation/terminer', ({ app }) => {
    app.reglages.terminer(iso());
    return { terminee: true };
  });
}
