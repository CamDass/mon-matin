// Réglages modifiables dans l'appli (personnalité, à propos de toi, bilan, météo, Too Good To Go)
// et lancement / suivi du bilan du matin par l'appli.
import { ErreurHttp } from '../router.js';
import * as v from '../valider.js';
import { lireCleServiceGoogle } from '../google.js';
import { ecrireParametre, transaction } from '../db.js';
import { lireModeles, MODELES_CHOIX } from '../assistant/appel.js';
import { ecrireReglesPerso, lireReglesPerso, REGLES_PERSO_MAX } from '../assistant/regles.js';
import { idPage } from '../notion.js';
import { codePays } from '../meteo.js';
import { TAILLE_MAX_MORCEAU } from '../musique.js';

const URL_GEOCODAGE = 'https://geocoding-api.open-meteo.com/v1/search';

/** Personnalité sans le contexte du modèle (qui n'est jamais renvoyé au navigateur). */
function personnalitePublique(r) {
  const { nom, texte, prompt_defaut, personnalise, modele } = r.personnalite();
  return { nom, prompt: texte, prompt_defaut, personnalise, modele };
}

/** Tous les réglages au format de GET /api/reglages. */
export function lireReglages(app) {
  const r = app.reglages;
  return {
    personnalite: { ...personnalitePublique(r), modeles: r.modeles() },
    a_propos: r.aPropos(),
    // Assistant des notes : modèles (niveaux 1 et 2, escalade, routeur) et règles personnelles (<dossierDonnees>/assistant-regles.md).
    assistant: { ...lireModeles(app.db), modeles: MODELES_CHOIX, regles: lireReglesPerso(app.config), regles_max: REGLES_PERSO_MAX },
    bilan: { ...r.bilan(), notion: app.bilanNotion.etat() },
    meteo: r.meteo(),
    meteo_notion: app.meteoNotion.etatPublic(),
    too_good_to_go: r.tooGoodToGo(),
    voix: app.audio.etatPublic(),
    musique: app.musique.etatPublic(),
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

const AGENDAS_GOOGLE = ['principal', 'travail', 'cours'];

/** État Google au format de l'API : jamais la clé privée, seulement l'adresse du compte de service. */
export function etatGoogle(app) {
  const g = app.reglages.google();
  const d = app.etat.google;
  return {
    configure: !!(g && g.agendas.principal),
    client_email: g?.client_email ?? null,
    agendas: { principal: g?.agendas.principal ?? null, travail: g?.agendas.travail ?? null, cours: g?.agendas.cours ?? null },
    derniere: d ? { le: d.le, ok: d.ok, erreurs: d.erreurs, nombre: d.nombre } : null,
  };
}

/** Identifiant d'agenda saisi : texte court, vide = non configuré. */
function idAgenda(valeur, nom) {
  const t = v.texte(valeur, `agendas.${nom}`, { max: 300 });
  return t === undefined ? undefined : (t || null);
}

export function enregistrer(r) {
  r.get('/api/reglages', ({ app }) => lireReglages(app));

  // ------------------------------------------------------------------ Google Agenda (compte de service)
  // ------------------------------------------------------------------ Voix du podcast (Azure AI Speech)
  r.get('/api/reglages/voix', ({ app }) => app.audio.etatPublic());

  r.post('/api/reglages/voix/regenerer', async ({ app, maintenant }) => {
    await app.audio.regenerer(maintenant());
    return app.audio.etatPublic();
  });

  // ------------------------------------------------------------------ Musique de fond du podcast
  r.get('/api/reglages/musique', ({ app }) => app.musique.etatPublic());

  // Corps : le fichier MP3 lui-même. Le type « audio/mpeg » impose une pré-requête aux autres sites (refusée).
  r.post('/api/reglages/musique', async ({ app, corps, req, query, maintenant }) => {
    if (!/^audio\/(mpeg|mp3)\b/i.test(req.headers['content-type'] ?? '')) throw new ErreurHttp(415, 'Choisis un fichier MP3.');
    // eslint-disable-next-line no-control-regex
    const nom = String(query.get('nom') ?? '').replace(/[\u0000-\u001f]/g, '').trim();
    await app.musique.importer(corps, nom, maintenant());
    return app.musique.etatPublic();
  }, { brut: TAILLE_MAX_MORCEAU });

  r.put('/api/reglages/musique', ({ app, corps, maintenant }) => {
    v.objet(corps);
    app.musique.reglerVolume(corps.volume, maintenant());
    return app.musique.etatPublic();
  });

  r.delete('/api/reglages/musique', async ({ app }) => {
    await app.musique.retirer();
    return app.musique.etatPublic();
  });

  r.get('/api/reglages/google', ({ app }) => etatGoogle(app));

  r.put('/api/reglages/google', async ({ app, corps, db }) => {
    v.objet(corps);
    const actuel = app.reglages.google();
    const brute = v.texte(corps.cle_json, 'cle_json', { max: 20_000 });
    let cle = actuel ? { client_email: actuel.client_email, private_key: actuel.private_key } : null;
    if (brute) {
      try { cle = lireCleServiceGoogle(brute); } catch (e) { throw new ErreurHttp(400, e.message); }
    }
    if (!cle) throw new ErreurHttp(400, 'Colle la clé JSON du compte de service (fichier téléchargé depuis Google Cloud).');

    const demandes = corps.agendas === undefined ? {} : v.objet(corps.agendas);
    const agendas = { ...(actuel?.agendas ?? { principal: null, travail: null, cours: null }) };
    for (const nom of AGENDAS_GOOGLE) {
      const valeur = idAgenda(demandes[nom], nom);
      if (valeur !== undefined) agendas[nom] = valeur;
    }
    const remplis = AGENDAS_GOOGLE.map((n) => agendas[n]).filter(Boolean);
    if (new Set(remplis).size !== remplis.length) throw new ErreurHttp(400, 'Les agendas principal, travail et cours doivent être trois agendas différents.');

    // La clé est enregistrée même si un agenda échoue : on peut ainsi lire l'adresse à laquelle partager l'agenda.
    const ancienPrincipal = actuel?.agendas.principal ?? null;
    app.reglages.ecrireGoogle({ client_email: cle.client_email, private_key: cle.private_key, agendas });
    if (ancienPrincipal && agendas.principal && ancienPrincipal !== agendas.principal) {
      db.prepare("UPDATE evenements SET google_agenda = ? WHERE source = 'google' AND google_a_pousser = 1").run(agendas.principal);
    }

    const resultats = {};
    const client = app.clientGoogle();
    for (const nom of AGENDAS_GOOGLE) {
      if (!agendas[nom]) continue;
      try {
        await client.tester(agendas[nom]);
        resultats[nom] = { ok: true };
      } catch (e) {
        resultats[nom] = { ok: false, erreur: e.message };
      }
    }
    app.relancerGoogle();
    return { ...etatGoogle(app), resultats };
  });

  r.delete('/api/reglages/google', ({ app, db }) => {
    app.reglages.oublierGoogle();
    transaction(db, () => { db.prepare("DELETE FROM evenements WHERE source = 'google'").run(); });
    app.etat.google = null;
    app.relancerGoogle();
    return etatGoogle(app);
  });

  r.post('/api/reglages/google/synchroniser', async ({ app }) => {
    if (!app.googleConfigure()) throw new ErreurHttp(503, 'Google Agenda n’est pas configuré : colle la clé du compte de service et indique ton agenda.');
    const d = await app.synchroniserGoogle();
    return { ...etatGoogle(app), derniere: d ? { le: d.le, ok: d.ok, erreurs: d.erreurs, nombre: d.nombre } : null };
  });

  r.put('/api/reglages/personnalite', ({ app, corps }) => {
    v.objet(corps);
    const modele = v.texte(corps.modele, 'modele', { max: 60, nul: false });
    if (modele !== undefined) {
      const ids = app.reglages.modeles().map((m) => m.id);
      if (!ids.includes(modele)) throw new ErreurHttp(400, `Modèle inconnu : « ${modele} ». Modèles disponibles : ${ids.join(', ')}`);
      app.reglages.ecrirePersonnalite({ modele });
      return lireReglages(app);
    }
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

  // Assistant des notes : les trois modèles (haiku, sonnet, opus) et les règles personnelles. Tout champ est facultatif.
  r.put('/api/reglages/assistant', ({ app, corps }) => {
    v.objet(corps);
    const modeles = {};
    for (const cle of ['modele', 'modele_escalade', 'modele_routeur']) {
      const m = v.choix(corps[cle], cle, MODELES_CHOIX);
      if (m !== undefined) modeles[cle] = m;
    }
    const regles = v.texte(corps.regles, 'regles', { max: REGLES_PERSO_MAX });
    for (const [cle, m] of Object.entries(modeles)) ecrireParametre(app.db, `assistant.${cle}`, m);
    if (regles !== undefined) ecrireReglesPerso(app.config, regles ?? '');
    return lireReglages(app);
  });

  r.put('/api/reglages/bilan', async ({ app, corps }) => {
    v.objet(corps);
    const partiel = {};
    const avant = app.reglages.bilan();
    const source = v.choix(corps.source, 'source', ['appli', 'notion']);
    let page = v.texte(corps.page_bilans, 'page_bilans', { max: 500 });
    if (page && !idPage(page)) throw new ErreurHttp(400, "« page_bilans » doit être l'adresse d'une page Notion (ou son identifiant)");
    if (page) page = idPage(page);
    const actif = v.booleen(corps.actif, 'actif');
    const heure = v.heure(corps.heure, 'heure');
    const modele = v.texte(corps.modele, 'modele', { max: 60, nul: false });
    if (heure === null) throw new ErreurHttp(400, '« heure » ne peut pas être vide');
    if (modele !== undefined && !/^[\w.[\]-]+$/.test(modele)) throw new ErreurHttp(400, '« modele » doit être un alias (sonnet, opus…) ou un identifiant de modèle');
    if (actif !== undefined) partiel.actif = actif;
    if (heure !== undefined) partiel.heure = heure;
    if (modele !== undefined) partiel.modele = modele;
    if (source !== undefined) partiel.source = source;
    if (page !== undefined) partiel.page_bilans = page;
    app.reglages.ecrireBilan(partiel);
    const apres = app.reglages.bilan();
    if (apres.page_bilans !== avant.page_bilans) app.bilanNotion.oublierPage();
    // Passage à « Lu dans Notion » (ou autre page) : première récupération tout de suite.
    if (apres.source === 'notion' && (avant.source !== 'notion' || apres.page_bilans !== avant.page_bilans)) {
      await app.bilanNotion.synchroniser().catch(() => {});
    }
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

  // ------------------------------------------------------------------ Météo du jour écrite dans Notion
  r.get('/api/reglages/meteo-notion', ({ app }) => app.meteoNotion.etatPublic());

  r.put('/api/reglages/meteo-notion', ({ app, corps }) => {
    v.objet(corps);
    const partiel = {};
    const actif = v.booleen(corps.actif, 'actif');
    const ville = v.texte(corps.ville, 'ville', { max: 100 });
    const pays = v.texte(corps.pays, 'pays', { max: 100 });
    const heure = v.heure(corps.heure, 'heure');
    const page = v.texte(corps.page, 'page', { max: 500 });
    if (actif !== undefined) partiel.actif = actif;
    if (ville !== undefined) {
      if (ville?.includes(',')) throw new ErreurHttp(400, '« ville » ne doit pas contenir de virgule : le pays a son propre champ.');
      partiel.ville = ville || null;
    }
    if (pays !== undefined) {
      const code = pays ? codePays(pays) : null;
      if (pays && !code) throw new ErreurHttp(400, `Pays inconnu : « ${pays} ». Écris son nom en français ou son code à 2 lettres (par exemple France ou FR).`);
      partiel.pays = code;
    }
    if (heure === null) throw new ErreurHttp(400, '« heure » ne peut pas être vide');
    if (heure !== undefined) partiel.heure = heure;
    if (page !== undefined) {
      if (page && !idPage(page)) throw new ErreurHttp(400, "« page » doit être l'adresse d'une page Notion (ou son identifiant)");
      partiel.page = page ? idPage(page) : null;
    }
    const avant = app.reglages.meteoNotion();
    const apres = { ...avant, ...partiel };
    if (apres.actif && (!apres.ville || !apres.pays)) throw new ErreurHttp(400, 'Indique la ville et le pays avant d’activer la météo.');
    app.reglages.ecrireMeteoNotion(partiel);
    app.meteoNotion.reglagesModifies({ pageChangee: apres.page !== avant.page });
    return lireReglages(app);
  });

  r.post('/api/reglages/meteo-notion/actualiser', ({ app, maintenant }) => app.meteoNotion.actualiserMaintenant(maintenant()));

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
  r.post('/api/bilan/lancer', ({ app }) => {
    if (app.reglages.bilan().source === 'notion') {
      throw new ErreurHttp(409, "Le bilan est lu dans Notion : l'appli n'en rédige pas. Utilise « Récupérer depuis Notion », ou choisis « Rédigé par cette appli » dans les réglages.");
    }
    return app.bilan.lancer();
  });

  r.get('/api/bilan/execution', ({ app }) => app.bilan.execution());
}
