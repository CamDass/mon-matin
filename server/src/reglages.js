// Réglages effectifs : table `parametres` (écrite par l'écran d'installation et les Réglages),
// avec priorité aux variables d'environnement quand elles sont définies (installations serveur existantes).
// Les valeurs sont relues à chaque appel : un réglage change sans redémarrage.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ecrireParametre, lireParametre } from './db.js';
import { RACINE } from './config.js';
import { idPage } from './notion.js';
import { GENRES_FLUX } from './agenda.js';

export const BILAN_DEFAUT = { actif: true, heure: '05:00', modele: 'sonnet' };
export const NOM_DEFAUT = 'Assistant';
export const HEURE_METEO_DEFAUT = '06:00';

/** Prompt de personnalité fourni avec l'appli (agents/personnalite.md), vide s'il manque. */
export function promptParDefaut(dossierAgents = path.join(RACINE, 'agents')) {
  try {
    return fs.readFileSync(path.join(dossierAgents, 'personnalite.md'), 'utf8').trim();
  } catch {
    return '';
  }
}

const lireTexte = (fichier) => {
  try {
    return fs.readFileSync(fichier, 'utf8').trim();
  } catch {
    return null;
  }
};

/** Nom d'un modèle : le titre « # Nom, … » avant la première virgule, ou le titre entier. */
const nomDuTitre = (texte, repli) => texte?.match(/^#\s+([^,\r\n]+)/m)?.[1]?.trim() || repli;

/** Modèles de personnalité : Aube (dépôt) puis ceux de agents/personnalites/<id>.local.md (cette machine seulement). */
export function listerModeles(dossierAgents = path.join(RACINE, 'agents')) {
  const modeles = [{ id: 'aube', nom: 'Aube', local: false }];
  let fichiers = [];
  try {
    fichiers = fs.readdirSync(path.join(dossierAgents, 'personnalites'));
  } catch { /* pas de dossier : seulement Aube */ }
  for (const f of fichiers.sort()) {
    if (!f.endsWith('.local.md') || f.endsWith('-contexte.local.md')) continue;
    const id = f.slice(0, -'.local.md'.length);
    const texte = lireTexte(path.join(dossierAgents, 'personnalites', f));
    if (texte === null) continue;
    modeles.push({ id, nom: nomDuTitre(texte, id), local: true });
  }
  return modeles;
}

/** Fin d'un secret (4 derniers caractères), jamais plus. */
export const finSecret = (s) => (s && String(s).length >= 8 ? String(s).slice(-4) : null);

const objet = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

export function creerReglages(db, config) {
  const env = config.env ?? {};
  const dossierAgents = config.dossierAgents ?? path.join(RACINE, 'agents');
  const lire = (cle) => objet(lireParametre(db, cle, {}));

  const api = {
    /** { jeton, objectifs, emploiDuTemps, memoire, parent, source } : l'environnement prime, champ par champ. */
    notion() {
      const b = lire('notion');
      const e = config.notion ?? {};
      const jeton = e.jeton || (typeof b.jeton === 'string' ? b.jeton : '');
      return {
        jeton,
        objectifs: e.objectifs || idPage(b.objectifs) || null,
        emploiDuTemps: e.emploiDuTemps || idPage(b.emploi_du_temps) || null,
        memoire: e.memoire || idPage(b.memoire) || null,
        parent: idPage(b.parent) || null,
        source: e.jeton ? 'env' : (b.jeton ? 'appli' : null),
      };
    },
    /** Ce qui est enregistré dans l'appli, sans l'environnement. */
    notionEnregistre() {
      const b = lire('notion');
      return { jeton: b.jeton || null, objectifs: b.objectifs || null, emploi_du_temps: b.emploi_du_temps || null, memoire: b.memoire || null, parent: b.parent || null };
    },
    ecrireNotion(partiel) {
      ecrireParametre(db, 'notion', { ...api.notionEnregistre(), ...partiel });
    },
    oublierNotion() {
      ecrireParametre(db, 'notion', { jeton: null, objectifs: null, emploi_du_temps: null, memoire: null, parent: null });
    },

    /**
     * Google Agenda (compte de service) : { client_email, private_key, agendas: { principal, travail, cours } } ou null
     * si aucune clé n'est enregistrée. La clé privée ne quitte jamais le serveur.
     */
    google() {
      const b = lire('google');
      if (typeof b.client_email !== 'string' || typeof b.private_key !== 'string' || !b.client_email || !b.private_key) return null;
      const a = objet(b.agendas);
      const id = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
      return { client_email: b.client_email, private_key: b.private_key, agendas: { principal: id(a.principal), travail: id(a.travail), cours: id(a.cours) } };
    },
    ecrireGoogle(valeur) {
      ecrireParametre(db, 'google', valeur);
    },
    oublierGoogle() {
      ecrireParametre(db, 'google', null);
    },

    /**
     * Google Agenda (compte de service) : { client_email, private_key, agendas: { principal, travail, cours } } ou null
     * si aucune clé n'est enregistrée. La clé privée ne quitte jamais le serveur.
     */
    google() {
      const b = lire('google');
      if (typeof b.client_email !== 'string' || typeof b.private_key !== 'string' || !b.client_email || !b.private_key) return null;
      const a = objet(b.agendas);
      const id = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
      return { client_email: b.client_email, private_key: b.private_key, agendas: { principal: id(a.principal), travail: id(a.travail), cours: id(a.cours) } };
    },
    ecrireGoogle(valeur) {
      ecrireParametre(db, 'google', valeur);
    },
    oublierGoogle() {
      ecrireParametre(db, 'google', null);
    },

    /** Flux iCal enregistrés dans l'appli : [{ id, nom, url, genre }]. L'adresse est secrète : elle ne quitte jamais le serveur. */
    icsEnregistres() {
      const l = lireParametre(db, 'ics', []);
      if (!Array.isArray(l)) return [];
      return l
        .filter((f) => f && typeof f.id === 'string' && typeof f.url === 'string' && f.url)
        .map((f) => ({ id: f.id, nom: typeof f.nom === 'string' && f.nom ? f.nom : 'Calendrier', url: f.url, genre: GENRES_FLUX.includes(f.genre) ? f.genre : 'evenement' }));
    },
    ecrireIcs(liste) {
      ecrireParametre(db, 'ics', liste);
    },
    /** Tous les flux à lire : ceux du serveur (MONMATIN_ICS_URLS, type « événements ») puis ceux de l'appli. */
    icsFlux() {
      const serveur = (config.icsUrls ?? []).map((url, i) => ({ id: `env_${i + 1}`, nom: `Flux du serveur ${i + 1}`, url, genre: 'evenement', source: 'env' }));
      return [...serveur, ...api.icsEnregistres().map((f) => ({ ...f, source: 'appli' }))];
    },

    /** { methode: 'compte'|'jeton'|'cle'|null, jeton?, cle?, source } */
    claude() {
      const oauth = (env.CLAUDE_CODE_OAUTH_TOKEN ?? '').trim();
      const cle = (env.ANTHROPIC_API_KEY ?? '').trim();
      if (oauth) return { methode: 'jeton', jeton: oauth, source: 'env' };
      if (cle) return { methode: 'cle', cle, source: 'env' };
      const b = lire('claude');
      if (b.methode === 'jeton' && b.jeton) return { methode: 'jeton', jeton: b.jeton, source: 'appli' };
      if (b.methode === 'cle' && b.cle) return { methode: 'cle', cle: b.cle, source: 'appli' };
      return { methode: b.methode === 'compte' ? 'compte' : null, source: null };
    },
    ecrireClaude(valeur) {
      ecrireParametre(db, 'claude', valeur);
    },

    /** Modèles disponibles sur cette machine. */
    modeles() {
      return listerModeles(dossierAgents);
    },
    /**
     * { nom, prompt (effectif, avec le contexte du modèle local), prompt_defaut (texte du modèle, sans contexte),
     *   texte (prompt sans contexte), personnalise, modele }. Fichiers relus à chaque appel ; modèle introuvable : retour à Aube.
     */
    personnalite() {
      const b = lire('personnalite');
      const demande = typeof b.modele === 'string' && b.modele ? b.modele : 'aube';
      const trouve = api.modeles().find((m) => m.id === demande);
      const modele = trouve ?? { id: 'aube', nom: 'Aube', local: false };
      let defaut;
      let contexte = null;
      if (modele.local) {
        defaut = lireTexte(path.join(dossierAgents, 'personnalites', `${modele.id}.local.md`)) ?? '';
        contexte = lireTexte(path.join(dossierAgents, 'personnalites', `${modele.id}-contexte.local.md`)) || null;
      } else {
        defaut = promptParDefaut(dossierAgents);
      }
      const perso = typeof b.prompt === 'string' && b.prompt.trim() ? b.prompt : null;
      const base = perso ?? defaut;
      return {
        texte: base,
        nom: typeof b.nom === 'string' && b.nom.trim() ? b.nom.trim() : (modele.local ? modele.nom : (nomDuTitre(defaut, '') || NOM_DEFAUT)),
        prompt: contexte && modele.local ? `${base}\n\n## Ce que ${modele.nom} sait de l'utilisateur\n\n${contexte}` : base,
        prompt_defaut: defaut,
        personnalise: perso !== null,
        modele: modele.id,
      };
    },
    ecrirePersonnalite({ nom, prompt, modele }) {
      const b = lire('personnalite');
      // Changer de modèle repart de zéro : ni nom ni prompt personnalisés.
      if (modele !== undefined) {
        ecrireParametre(db, 'personnalite', { modele, nom: null, prompt: null });
        return;
      }
      ecrireParametre(db, 'personnalite', {
        modele: b.modele ?? 'aube',
        nom: nom === undefined ? (b.nom ?? null) : nom,
        prompt: prompt === undefined ? (b.prompt ?? null) : prompt,
      });
    },

    aPropos() {
      const v = lireParametre(db, 'a_propos', '');
      return typeof v === 'string' ? v : '';
    },
    ecrireAPropos(texte) {
      ecrireParametre(db, 'a_propos', texte);
    },

    /** { actif, heure, modele, source, page_bilans } : MONMATIN_CLAUDE_MODELE prime sur le modèle enregistré. */
    bilan() {
      const b = lire('bilan');
      return {
        actif: typeof b.actif === 'boolean' ? b.actif : BILAN_DEFAUT.actif,
        heure: typeof b.heure === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(b.heure) ? b.heure : BILAN_DEFAUT.heure,
        modele: (env.MONMATIN_CLAUDE_MODELE ?? '').trim() || (typeof b.modele === 'string' && b.modele ? b.modele : BILAN_DEFAUT.modele),
        // 'appli' : l'appli rédige son bilan ; 'notion' : elle affiche ceux de la page Notion (page_bilans : id mémorisé ou null = recherche).
        source: b.source === 'notion' ? 'notion' : 'appli',
        page_bilans: idPage(b.page_bilans) || null,
      };
    },
    /** Vrai si l'utilisateur (ou la détection automatique) a enregistré une source : elle ne change alors plus toute seule. */
    sourceChoisie() {
      const s = lire('bilan').source;
      return s === 'appli' || s === 'notion';
    },
    ecrireBilan(partiel) {
      const b = lire('bilan');
      // La source n'est enregistrée que si elle a été choisie : enregistrer l'heure ne vaut pas choisir « appli ».
      ecrireParametre(db, 'bilan', {
        actif: b.actif ?? BILAN_DEFAUT.actif, heure: b.heure ?? BILAN_DEFAUT.heure, modele: b.modele ?? BILAN_DEFAUT.modele,
        ...(b.source === 'appli' || b.source === 'notion' ? { source: b.source } : {}),
        page_bilans: b.page_bilans ?? null, ...partiel,
      });
    },

    /** { ville, lat, lon } ou null ; MONMATIN_VILLE / MONMATIN_METEO_LAT / MONMATIN_METEO_LON priment. */
    meteo() {
      const lat = Number(env.MONMATIN_METEO_LAT);
      const lon = Number(env.MONMATIN_METEO_LON);
      if (env.MONMATIN_METEO_LAT && env.MONMATIN_METEO_LON && Number.isFinite(lat) && Number.isFinite(lon)) {
        return { ville: (env.MONMATIN_VILLE ?? '').trim() || null, lat, lon };
      }
      const b = lireParametre(db, 'meteo', null);
      if (b && Number.isFinite(b.lat) && Number.isFinite(b.lon)) return { ville: b.ville ?? null, lat: b.lat, lon: b.lon };
      return null;
    },
    ecrireMeteo(valeur) {
      ecrireParametre(db, 'meteo', valeur);
    },

    /** Météo du jour écrite dans Notion : { actif, ville, pays (code ISO), heure (Paris), page (id ou null) }. */
    meteoNotion() {
      const b = lire('meteo_notion');
      return {
        actif: b.actif === true,
        ville: typeof b.ville === 'string' && b.ville ? b.ville : null,
        pays: typeof b.pays === 'string' && /^[A-Z]{2}$/.test(b.pays) ? b.pays : null,
        heure: typeof b.heure === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(b.heure) ? b.heure : HEURE_METEO_DEFAUT,
        page: idPage(b.page) || null,
      };
    },
    ecrireMeteoNotion(partiel) {
      ecrireParametre(db, 'meteo_notion', { ...api.meteoNotion(), ...partiel });
    },

    /** { lien, libelle } ou null ; MONMATIN_TGTG_LIEN / MONMATIN_TGTG_LIBELLE priment. */
    tooGoodToGo() {
      if ((env.MONMATIN_TGTG_LIEN ?? '').trim()) return { lien: env.MONMATIN_TGTG_LIEN.trim(), libelle: (env.MONMATIN_TGTG_LIBELLE ?? '').trim() || null };
      const b = lireParametre(db, 'too_good_to_go', null);
      return b && typeof b.lien === 'string' && b.lien ? { lien: b.lien, libelle: b.libelle ?? null } : null;
    },
    ecrireTooGoodToGo(valeur) {
      ecrireParametre(db, 'too_good_to_go', valeur);
    },

    terminee() {
      return !!lire('installation').terminee_le;
    },
    terminer(quand) {
      ecrireParametre(db, 'installation', { terminee_le: quand });
    },

    /** Jeton des agents : l'environnement, sinon celui généré et gardé en base (créé au premier appel). */
    jetonAgents() {
      if (config.jetonAgents) return config.jetonAgents;
      const stocke = lireParametre(db, 'jeton_agents', null);
      if (typeof stocke === 'string' && stocke.length >= 32) return stocke;
      const nouveau = crypto.randomBytes(32).toString('hex');
      ecrireParametre(db, 'jeton_agents', nouveau);
      return nouveau;
    },

    /** Tous les secrets connus (pour les masquer dans les journaux renvoyés). */
    secrets() {
      const n = api.notion();
      const c = api.claude();
      return [api.jetonAgents(), n.jeton, c.jeton, c.cle, api.google()?.private_key, config.azure?.cle, config.openWeather?.cle,
        ...api.icsFlux().map((f) => f.url)].filter((s) => s && s.length >= 8);
    },
  };
  api.jetonAgents(); // génère le jeton dès l'ouverture si besoin
  return api;
}
