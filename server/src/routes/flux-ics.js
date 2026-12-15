// /api/reglages/ics : flux iCal enregistrés dans l'appli. Un flux a un type : « cours » (plages du planning avec matière et salle),
// « travail » (plages du planning) ou « evenement » (agenda). L'adresse d'un flux est secrète : seul son hôte est renvoyé.
import { ErreurHttp, reponse } from '../router.js';
import * as v from '../valider.js';
import { nouvelId } from '../db.js';
import { GENRES_FLUX, empreinte, urlNormalisee } from '../agenda.js';

export const MAX_FLUX = 10;
const NOMS_PAR_DEFAUT = { cours: 'Cours', travail: 'Travail', evenement: 'Événements' };
const err = (m) => new ErreurHttp(400, m);

function hote(url) {
  try {
    return new URL(urlNormalisee(url)).host;
  } catch {
    return null;
  }
}

/** Adresse saisie → adresse https (webcal:// accepté) ; 400 si ce n'est pas une adresse web. */
function lireUrl(texte) {
  const url = urlNormalisee(texte);
  let u;
  try {
    u = new URL(url);
  } catch {
    throw err('Cette adresse n’est pas valide : colle l’adresse complète du calendrier (https://…).');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw err('L’adresse du calendrier doit commencer par https:// ou webcal://.');
  return url;
}

/** État des flux au format de l'API : jamais l'adresse, seulement son hôte. */
export function etatIcs(app) {
  const dernier = app.etat.ics;
  return {
    flux: app.reglages.icsFlux().map((f) => {
      const r = dernier?.flux?.[f.id] ?? null;
      return {
        id: f.id,
        nom: f.nom,
        genre: f.genre,
        hote: hote(f.url),
        source: f.source,
        derniere: r ? { le: dernier.le, ok: r.ok, nombre: r.nombre, erreur: r.erreur ?? null } : null,
      };
    }),
  };
}

export function enregistrer(r) {
  r.get('/api/reglages/ics', ({ app }) => etatIcs(app));

  // Ajoute un flux et le lit tout de suite : une adresse qui ne répond pas n'est pas gardée.
  r.post('/api/reglages/ics', async ({ app, corps }) => {
    v.objet(corps);
    const url = lireUrl(v.texte(corps.url, 'url', { requis: true, max: 2000 }));
    const genre = v.choix(corps.genre ?? 'evenement', 'genre', GENRES_FLUX);
    const nom = v.texte(corps.nom, 'nom', { max: 60 }) || NOMS_PAR_DEFAUT[genre];
    const existants = app.reglages.icsFlux();
    if (existants.length >= MAX_FLUX) throw err(`${MAX_FLUX} calendriers au maximum.`);
    if (existants.some((f) => empreinte(f.url) === empreinte(url))) throw err('Ce calendrier est déjà ajouté.');

    const id = nouvelId('ics');
    const enregistres = app.reglages.icsEnregistres();
    app.reglages.ecrireIcs([...enregistres, { id, nom, url, genre }]);
    // Une lecture déjà en cours ne connaît pas le nouveau flux : on relit une fois.
    let lu = (await app.rafraichirAgenda()).parFlux.find((p) => p.id === id);
    if (!lu) lu = (await app.rafraichirAgenda()).parFlux.find((p) => p.id === id);
    if (!lu?.ok) {
      app.reglages.ecrireIcs(enregistres);
      throw err(`Impossible de lire ce calendrier : ${lu?.erreur ?? 'aucune réponse'}.`);
    }
    return reponse(201, { ...etatIcs(app), ajoute: { id, nombre: lu.nombre } });
  });

  r.delete('/api/reglages/ics/:id', ({ app, db, params }) => {
    const enregistres = app.reglages.icsEnregistres();
    const f = enregistres.find((x) => x.id === params.id);
    if (!f) {
      if (app.reglages.icsFlux().some((x) => x.id === params.id)) throw err('Ce calendrier vient de la configuration du serveur : il ne se retire pas d’ici.');
      throw new ErreurHttp(404, 'calendrier introuvable');
    }
    app.reglages.ecrireIcs(enregistres.filter((x) => x.id !== f.id));
    db.prepare("DELETE FROM evenements WHERE source = 'ics' AND flux = ?").run(empreinte(f.url));
    return etatIcs(app);
  });

  // Relit tous les flux maintenant.
  r.post('/api/reglages/ics/actualiser', async ({ app }) => {
    if (app.reglages.icsFlux().length) await app.rafraichirAgenda();
    return etatIcs(app);
  });
}
