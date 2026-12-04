// Réglages effectifs : table `parametres` (écrite par l'écran d'installation et les Réglages),
// avec priorité aux variables d'environnement quand elles sont définies (installations serveur existantes).
// Les valeurs sont relues à chaque appel : un réglage change sans redémarrage.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ecrireParametre, lireParametre } from './db.js';
import { RACINE } from './config.js';
import { idPage } from './notion.js';

export const BILAN_DEFAUT = { actif: true, heure: '05:00', modele: 'sonnet' };
export const NOM_DEFAUT = 'Assistant';

/** Prompt de personnalité fourni avec l'appli (agents/personnalite.md), vide s'il manque. */
export function promptParDefaut() {
  try {
    return fs.readFileSync(path.join(RACINE, 'agents', 'personnalite.md'), 'utf8').trim();
  } catch {
    return '';
  }
}

/** Fin d'un secret (4 derniers caractères), jamais plus. */
export const finSecret = (s) => (s && String(s).length >= 8 ? String(s).slice(-4) : null);

const objet = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

export function creerReglages(db, config) {
  const env = config.env ?? {};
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

    /** { nom, prompt (effectif), prompt_defaut, personnalise } */
    personnalite() {
      const b = lire('personnalite');
      const defaut = promptParDefaut();
      const perso = typeof b.prompt === 'string' && b.prompt.trim() ? b.prompt : null;
      return {
        nom: typeof b.nom === 'string' && b.nom.trim() ? b.nom.trim() : NOM_DEFAUT,
        prompt: perso ?? defaut,
        prompt_defaut: defaut,
        personnalise: perso !== null,
      };
    },
    ecrirePersonnalite({ nom, prompt }) {
      const b = lire('personnalite');
      ecrireParametre(db, 'personnalite', {
        nom: nom === undefined ? (b.nom ?? NOM_DEFAUT) : nom,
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

    /** { actif, heure, modele } : MONMATIN_CLAUDE_MODELE prime sur le modèle enregistré. */
    bilan() {
      const b = lire('bilan');
      return {
        actif: typeof b.actif === 'boolean' ? b.actif : BILAN_DEFAUT.actif,
        heure: typeof b.heure === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(b.heure) ? b.heure : BILAN_DEFAUT.heure,
        modele: (env.MONMATIN_CLAUDE_MODELE ?? '').trim() || (typeof b.modele === 'string' && b.modele ? b.modele : BILAN_DEFAUT.modele),
      };
    },
    ecrireBilan(partiel) {
      const b = lire('bilan');
      ecrireParametre(db, 'bilan', { actif: b.actif ?? BILAN_DEFAUT.actif, heure: b.heure ?? BILAN_DEFAUT.heure, modele: b.modele ?? BILAN_DEFAUT.modele, ...partiel });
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
      return [api.jetonAgents(), n.jeton, c.jeton, c.cle].filter((s) => s && s.length >= 8);
    },
  };
  api.jetonAgents(); // génère le jeton dès l'ouverture si besoin
  return api;
}
