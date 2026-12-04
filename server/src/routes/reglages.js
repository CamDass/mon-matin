// Réglages modifiables dans l'appli (personnalité, à propos de toi, bilan, météo, Too Good To Go)
// et lancement / suivi du bilan du matin par l'appli.
import { ErreurHttp } from '../router.js';
import * as v from '../valider.js';

const URL_GEOCODAGE = 'https://geocoding-api.open-meteo.com/v1/search';

/** Tous les réglages au format de GET /api/reglages. */
export function lireReglages(app) {
  const r = app.reglages;
  return {
    personnalite: r.personnalite(),
    a_propos: r.aPropos(),
    bilan: r.bilan(),
    meteo: r.meteo(),
    too_good_to_go: r.tooGoodToGo(),
  };
}

/** Géocode une ville (Open-Meteo) → { ville, lat, lon } ou null. */
async function geocoder(app, ville) {
  const lire = app.config.fetch ?? globalThis.fetch;
  let rep;
  try {
    rep = await lire(`${URL_GEOCODAGE}?${new URLSearchParams({ name: ville, count: '1', language: 'fr' })}`, { signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    throw new ErreurHttp(502, `Le service de géocodage est injoignable : ${e.message}`);
  }
  if (!rep.ok) throw new ErreurHttp(502, `Le service de géocodage a répondu HTTP ${rep.status}`);
  const json = await rep.json().catch(() => null);
  const premier = json?.results?.[0];
  if (!premier || !Number.isFinite(premier.latitude) || !Number.isFinite(premier.longitude)) return null;
  return { ville: String(premier.name ?? ville), lat: premier.latitude, lon: premier.longitude };
}

export function enregistrer(r) {
  r.get('/api/reglages', ({ app }) => lireReglages(app));

  r.put('/api/reglages/personnalite', ({ app, corps }) => {
    v.objet(corps);
    const nom = v.texte(corps.nom, 'nom', { max: 60, nul: false });
    let prompt = v.texte(corps.prompt, 'prompt', { max: 20_000 });
    if (prompt !== undefined && (prompt === null || prompt === app.reglages.personnalite().prompt_defaut)) prompt = null;
    app.reglages.ecrirePersonnalite({ nom, prompt });
    return lireReglages(app);
  });

  r.put('/api/reglages/a-propos', ({ app, corps }) => {
    v.objet(corps);
    const texte = v.texte(corps.texte, 'texte', { max: 10_000 });
    app.reglages.ecrireAPropos(texte ?? '');
    return lireReglages(app);
  });

  r.put('/api/reglages/bilan', ({ app, corps }) => {
    v.objet(corps);
    const partiel = {};
    const actif = v.booleen(corps.actif, 'actif');
    const heure = v.heure(corps.heure, 'heure');
    const modele = v.texte(corps.modele, 'modele', { max: 60, nul: false });
    if (heure === null) throw new ErreurHttp(400, '« heure » ne peut pas être vide');
    if (modele !== undefined && !/^[\w.[\]-]+$/.test(modele)) throw new ErreurHttp(400, '« modele » doit être un alias (sonnet, opus…) ou un identifiant de modèle');
    if (actif !== undefined) partiel.actif = actif;
    if (heure !== undefined) partiel.heure = heure;
    if (modele !== undefined) partiel.modele = modele;
    app.reglages.ecrireBilan(partiel);
    return lireReglages(app);
  });

  r.put('/api/reglages/meteo', async ({ app, corps }) => {
    v.objet(corps);
    const ville = v.texte(corps.ville, 'ville', { max: 100 });
    if (ville === undefined) throw new ErreurHttp(400, '« ville » est obligatoire');
    if (ville === null) {
      app.reglages.ecrireMeteo(null);
    } else {
      const trouvee = await geocoder(app, ville);
      if (!trouvee) throw new ErreurHttp(404, `Ville introuvable : « ${ville} »`);
      app.reglages.ecrireMeteo(trouvee);
    }
    return lireReglages(app);
  });

  r.put('/api/reglages/too-good-to-go', ({ app, corps }) => {
    if (corps === null || (corps && typeof corps === 'object' && !Array.isArray(corps) && (corps.lien === null || corps.lien === ''))) {
      app.reglages.ecrireTooGoodToGo(null);
      return lireReglages(app);
    }
    v.objet(corps);
    const lien = v.texte(corps.lien, 'lien', { requis: true, max: 500 });
    let adresse;
    try { adresse = new URL(lien); } catch { adresse = null; }
    if (!adresse || !/^https?:$/.test(adresse.protocol)) throw new ErreurHttp(400, '« lien » doit être une adresse http(s)');
    const libelle = v.texte(corps.libelle, 'libelle', { max: 100 });
    app.reglages.ecrireTooGoodToGo({ lien, libelle: libelle ?? null });
    return lireReglages(app);
  });

  // ------------------------------------------------------------------ Bilan du matin
  r.post('/api/bilan/lancer', ({ app }) => app.bilan.lancer());

  r.get('/api/bilan/execution', ({ app }) => app.bilan.execution());
}
