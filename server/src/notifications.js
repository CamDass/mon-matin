// Notifications : réglages, appareils abonnés et planificateur (heure de Paris, journée de 6 h à 6 h).
//   - motivation : au hasard dans la plage réglée
//   - échéances et retard : un résumé par jour, à partir de l'heure réglée
//   (ces trois-là attendent un moment libre : ni cours, travail, trajet ou événement, sauf si `pendant_activite`)
//   - bilan : à partir de l'heure réglée, quand l'audio est prêt (ou 20 min après l'arrivée du bilan)
import crypto from 'node:crypto';
import { ecrireParametre, lireParametre } from './db.js';
import { ajouterJours, enMinutes } from './dates.js';
import { partiesParis } from './bilan-quotidien.js';
import { calculerJours, intervallesOccupes } from './planning.js';
import { compterAValider, listerProjets } from './modeles.js';
import { fichierAudio, lireBilan } from './bilans.js';
import { ErreurHttp } from './router.js';
import * as v from './valider.js';
import { clesValides, envoyerPush, estServicePush, genererVapid } from './push.js';
import { MESSAGE_ESSAI, messageBilan, messageEcheances, messageMotivation, messageRetard } from './notifications-messages.js';

export const DEFAUT = {
  actif: true,
  pendant_activite: false, // envoyer aussi pendant un cours, le travail ou un événement
  motivation: { actif: true, par_jour: 2, debut: '09:00', fin: '21:00' },
  bilan: { actif: true, heure: '07:00' },
  echeances: { actif: true, heure: '18:00' },
  retard: { actif: true, heure: '12:00' },
};
export const PAR_JOUR_MAX = 6;
export const ECART_MINUTES = 60; // entre deux messages de motivation
const DEBUT_JOURNEE = 6 * 60; // la journée des notifications va de 6 h à 6 h
const ATTENTE_LIBRE_MINUTES = 6 * 60; // échéances et retard : au-delà, on n'envoie plus ce jour-là
const TOLERANCE_MINUTES = 10; // un moment dépassé de plus (serveur arrêté) n'est pas rattrapé
const ATTENTE_AUDIO_MS = 20 * 60_000;
const FENETRE_BILAN_MINUTES = 6 * 60;
const INTERVALLE_MS = 60_000;
const MAX_APPAREILS = 10;
const SUJET_SECOURS = 'mailto:notifications@mon-matin.local';

/** Minutes écoulées depuis 6 h pour une heure HH:MM (0 à 1439). */
export const position = (heure) => (enMinutes(heure) - DEBUT_JOURNEE + 1440) % 1440;
/** Idem pour une heure de fin : « 06:00 » veut dire la fin de la journée. */
export const positionFin = (heure) => position(heure) || 1440;

/** `nombre` minutes au hasard parmi `candidats`, espacées entre elles et des minutes `deja`. */
export function tirerMoments({ candidats, deja = [], nombre, hasard = Math.random, ecart = ECART_MINUTES }) {
  const assezLoin = (m, autres) => autres.every((x) => Math.abs(m - x) >= ecart);
  let restants = candidats.filter((m) => assezLoin(m, deja));
  const choisis = [];
  while (choisis.length < nombre && restants.length) {
    const m = restants[Math.min(restants.length - 1, Math.floor(hasard() * restants.length))];
    choisis.push(m);
    restants = restants.filter((x) => assezLoin(x, [m]));
  }
  return choisis;
}

/** Nom lisible d'un appareil d'après son navigateur. */
export function nomAppareil(agent = '') {
  const systeme = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? 'Android'
    : /Windows/.test(agent) ? 'PC Windows' : /Macintosh/.test(agent) ? 'Mac' : /Linux/.test(agent) ? 'Linux' : 'Appareil';
  const navigateur = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : null;
  return navigateur ? `${systeme} (${navigateur})` : systeme;
}

export const idAppareil = (endpoint) => crypto.createHash('sha256').update(String(endpoint)).digest('hex').slice(0, 16);

// `prevus` et `envoyes` : minutes depuis 6 h. Le bilan suit le calendrier : son suivi passe d'une journée à l'autre.
const jourNeuf = (date, avant = null) => ({
  date, echeances: false, retard: false, prevus: [], envoyes: [],
  bilan: avant?.bilan ?? null, bilan_vu: avant?.bilan_vu ?? null, recents: avant?.recents ?? [], titre: avant?.titre ?? null,
});

export function creerNotifications({ db, config, app, hasard = Math.random }) {
  let minuterie = null;
  let enCours = false;
  const journal = (m) => { if (config.journal) console.log(`notifications : ${m}`); };

  // ---------------------------------------------------------------- réglages
  function reglages() {
    const b = lireParametre(db, 'notifications', {}) ?? {};
    return {
      actif: b.actif ?? DEFAUT.actif,
      pendant_activite: b.pendant_activite ?? DEFAUT.pendant_activite,
      motivation: { ...DEFAUT.motivation, ...b.motivation },
      bilan: { ...DEFAUT.bilan, ...b.bilan },
      echeances: { ...DEFAUT.echeances, ...b.echeances },
      retard: { ...DEFAUT.retard, ...b.retard },
    };
  }

  const heureReglee = (valeur, champ) => (valeur === undefined ? undefined : v.heure(valeur, champ, { requis: true }));

  /** Enregistre les champs fournis (les autres ne changent pas). */
  function ecrireReglages(corps) {
    const r = reglages();
    const actif = v.booleen(corps.actif, 'actif');
    if (actif !== undefined) r.actif = actif;
    const pendant = v.booleen(corps.pendant_activite, 'pendant_activite');
    if (pendant !== undefined) r.pendant_activite = pendant;
    for (const type of ['motivation', 'bilan', 'echeances', 'retard']) {
      if (corps[type] === undefined) continue;
      const o = v.objet(corps[type]);
      const partiel = { actif: v.booleen(o.actif, `${type}.actif`) };
      if (type === 'motivation') {
        const n = v.entier(o.par_jour, 'motivation.par_jour', { min: 1, max: PAR_JOUR_MAX });
        partiel.par_jour = n ?? undefined;
        partiel.debut = heureReglee(o.debut, 'motivation.debut');
        partiel.fin = heureReglee(o.fin, 'motivation.fin');
      } else {
        partiel.heure = heureReglee(o.heure, `${type}.heure`);
      }
      for (const [cle, valeur] of Object.entries(partiel)) if (valeur !== undefined) r[type][cle] = valeur;
    }
    if (position(r.motivation.debut) >= positionFin(r.motivation.fin)) {
      throw new ErreurHttp(400, 'La plage de motivation doit commencer avant de finir, la journée allant de 6 h à 6 h.');
    }
    ecrireParametre(db, 'notifications', r);
  }

  // ---------------------------------------------------------------- clés et appareils
  function vapid() {
    let cles = lireParametre(db, 'push_vapid', null);
    if (!cles?.publique || !cles?.privee) {
      cles = genererVapid();
      ecrireParametre(db, 'push_vapid', cles);
    }
    return cles;
  }

  const appareils = () => {
    const liste = lireParametre(db, 'push_abonnements', []);
    return Array.isArray(liste) ? liste : [];
  };
  const ecrireAppareils = (liste) => ecrireParametre(db, 'push_abonnements', liste);

  function abonner({ endpoint, keys } = {}, { agent, origine, maintenant = new Date() } = {}) {
    if (typeof endpoint !== 'string' || endpoint.length > 2000 || !estServicePush(endpoint)) {
      throw new ErreurHttp(400, 'Adresse de notification refusée : ce n’est pas un service de push connu.');
    }
    if (!clesValides(keys)) throw new ErreurHttp(400, 'Clés d’abonnement invalides.');
    const id = idAppareil(endpoint);
    const autres = appareils().filter((a) => a.id !== id);
    if (autres.length >= MAX_APPAREILS) throw new ErreurHttp(409, `${MAX_APPAREILS} appareils au maximum : retires-en un.`);
    ecrireAppareils([...autres, {
      id, endpoint, p256dh: keys.p256dh, auth: keys.auth, nom: nomAppareil(agent),
      origine: /^https:\/\/[^/]+$/.test(origine ?? '') ? origine : null,
      cree_le: maintenant.toISOString(), erreur: null,
    }]);
    return id;
  }

  function retirer(id) {
    const liste = appareils();
    if (!liste.some((a) => a.id === id)) throw new ErreurHttp(404, 'appareil introuvable');
    ecrireAppareils(liste.filter((a) => a.id !== id));
  }

  /** État public : jamais la clé privée ni les adresses d'abonnement. */
  const etat = () => ({
    cle_publique: vapid().publique,
    reglages: reglages(),
    appareils: appareils().map(({ id, nom, cree_le, erreur }) => ({ id, nom, cree_le, erreur: erreur ?? null })),
  });

  // ---------------------------------------------------------------- envoi
  /** Envoie un message à tous les appareils (ou à ceux de `ids`). → { envoyes, erreurs } ; ne rejette jamais. */
  async function envoyer(message, ids = null) {
    const cles = vapid();
    const cibles = appareils().filter((a) => !ids || ids.includes(a.id));
    const { titre, corps, url, tag } = message;
    const charge = JSON.stringify({ titre, corps, url, tag });
    const resultats = await Promise.all(cibles.map(async (a) => {
      try {
        const statut = await envoyerPush(a, charge, { vapid: cles, sujet: a.origine ?? SUJET_SECOURS, fetch: config.fetch });
        if (statut >= 200 && statut < 300) return { id: a.id, nom: a.nom, erreur: null };
        return { id: a.id, nom: a.nom, erreur: `réponse ${statut} du service de push`, perime: statut === 404 || statut === 410 };
      } catch (e) {
        return { id: a.id, nom: a.nom, erreur: `service de push injoignable (${e.message})` };
      }
    }));
    const parId = new Map(resultats.map((r) => [r.id, r]));
    // Relu après l'envoi : un appareil ajouté ou retiré entre-temps n'est pas écrasé.
    ecrireAppareils(appareils()
      .filter((a) => !parId.get(a.id)?.perime)
      .map((a) => (parId.has(a.id) ? { ...a, erreur: parId.get(a.id).erreur } : a)));
    const erreurs = resultats.filter((r) => r.erreur).map((r) => `${r.nom} : ${r.erreur}`);
    for (const e of erreurs) journal(e);
    return { envoyes: resultats.length - erreurs.length, erreurs };
  }

  async function essai(id = null) {
    if (!appareils().some((a) => !id || a.id === id)) throw new ErreurHttp(409, 'Active d’abord les notifications sur cet appareil.');
    return envoyer(MESSAGE_ESSAI, id ? [id] : null);
  }

  // ---------------------------------------------------------------- planificateur
  const aFaire = () => db.prepare(`SELECT t.id, t.titre, t.priorite, t.echeance FROM taches t LEFT JOIN projets p ON p.id = t.projet_id
    WHERE t.fait = 0 AND (p.id IS NULL OR p.statut IN ('en_cours', 'a_demarrer'))`).all();
  const aEcheance = () => [
    ...aFaire(),
    ...db.prepare("SELECT id, titre, priorite, echeance FROM projets WHERE statut IN ('en_cours', 'a_demarrer')").all(),
  ].filter((e) => e.echeance);

  /**
   * Ce qui est à envoyer à cet instant, d'après l'état du jour (modifié sur place). `t` : minutes depuis 6 h
   * le jour `jour.date` ; `civil` : date et minute du calendrier. → liste de messages
   */
  function decider(r, jour, t, civil, maintenant) {
    // La journée déborde sur le lendemain (jusqu'à 6 h) : les deux plannings comptent.
    const { jours } = calculerJours(db, jour.date, 2, jour.date);
    const occupes = jours.flatMap((j, i) => intervallesOccupes(j.cours, j.travail, j.evenements)
      .map(([a, b]) => [a + i * 1440 - DEBUT_JOURNEE, b + i * 1440 - DEBUT_JOURNEE]));
    const libre = (m) => r.pendant_activite || !occupes.some(([a, b]) => m >= a && m < b);
    const aPartirDe = (heure) => {
      const attente = t - position(heure);
      return attente >= 0 && attente < ATTENTE_LIBRE_MINUTES && libre(t);
    };
    const messages = [];

    // Le bilan suit le calendrier : c'est celui du matin.
    const ligne = lireBilan(db, civil.date);
    if (ligne && jour.bilan_vu?.date !== civil.date) jour.bilan_vu = { date: civil.date, t: maintenant.getTime() };
    const depuis = civil.minutes - enMinutes(r.bilan.heure);
    if (r.bilan.actif && jour.bilan !== civil.date && ligne && !ligne.lu_le && depuis >= 0 && depuis < FENETRE_BILAN_MINUTES) {
      const audio = !!fichierAudio(config.dossierDonnees, civil.date);
      const attendre = !audio && app.audio.etatAudio(null, civil.date, maintenant) === 'en_preparation'
        && maintenant.getTime() - jour.bilan_vu.t < ATTENTE_AUDIO_MS;
      if (!attendre) {
        jour.bilan = civil.date;
        messages.push(messageBilan({ audio, aValider: compterAValider(db) }));
      }
    }

    if (r.echeances.actif && !jour.echeances && aPartirDe(r.echeances.heure)) {
      const liste = aEcheance();
      const demain = ajouterJours(jour.date, 1);
      const m = messageEcheances({ aujourdhui: liste.filter((e) => e.echeance === jour.date), demain: liste.filter((e) => e.echeance === demain) });
      if (m) {
        jour.echeances = true;
        messages.push(m);
      }
    }

    if (r.retard.actif && !jour.retard && aPartirDe(r.retard.heure)) {
      const retards = aEcheance()
        .filter((e) => e.echeance < jour.date)
        .sort((a, b) => a.echeance.localeCompare(b.echeance))
        .map((e) => ({ titre: e.titre, jours: Math.round((Date.parse(jour.date) - Date.parse(e.echeance)) / 86_400_000) }));
      const m = messageRetard(retards);
      if (m) {
        jour.retard = true;
        messages.push(m);
      }
    }

    const motivation = motiver(r.motivation, jour, t, libre, maintenant);
    if (motivation) messages.push(motivation);
    return messages;
  }

  /** Tient à jour les moments tirés au sort du jour ; renvoie le message si l'un d'eux vient d'arriver. */
  function motiver(regle, jour, t, libre, maintenant) {
    if (!regle.actif) {
      jour.prevus = [];
      return null;
    }
    const debut = position(regle.debut);
    const fin = positionFin(regle.fin);
    const du = jour.prevus.some((x) => x <= t && t - x <= TOLERANCE_MINUTES);
    jour.prevus = jour.prevus.filter((x) => x > t && x >= debut && x < fin).slice(0, Math.max(0, regle.par_jour - jour.envoyes.length));

    let message = null;
    if (du && jour.envoyes.length < regle.par_jour && t >= debut && t < fin && libre(t)) {
      const priorites = aFaire().filter((x) => x.priorite === 'critique' || x.priorite === 'important');
      message = messageMotivation({
        projets: listerProjets(db, { statut: 'en_cours' }),
        taches: priorites.length ? priorites : aFaire(),
        recents: jour.recents, dernierTitre: jour.titre, maintenant, hasard,
      });
      if (message) {
        jour.envoyes.push(t);
        jour.recents = [message.cle, ...jour.recents].slice(0, 3);
        jour.titre = message.titre;
      }
    }

    // Ce qui manque (début de journée, moment devenu occupé) est tiré parmi les minutes libres à venir.
    const manque = regle.par_jour - jour.envoyes.length - jour.prevus.length;
    if (manque > 0) {
      const candidats = [];
      for (let m = Math.max(t + 1, debut); m < fin; m++) if (libre(m)) candidats.push(m);
      const nouveaux = tirerMoments({ candidats, deja: [...jour.envoyes, ...jour.prevus], nombre: manque, hasard });
      jour.prevus = [...jour.prevus, ...nouveaux].sort((a, b) => a - b);
    }
    return message;
  }

  /** Un passage du planificateur. → messages envoyés */
  async function verifier(maintenant = new Date()) {
    if (enCours) return [];
    const r = reglages();
    if (!r.actif || !appareils().length) return [];
    enCours = true;
    try {
      const { date, heure } = partiesParis(maintenant);
      const minutes = enMinutes(heure);
      const journee = minutes < DEBUT_JOURNEE ? ajouterJours(date, -1) : date;
      const enregistre = lireParametre(db, 'notifications_journee', null);
      const jour = enregistre?.date === journee ? enregistre : jourNeuf(journee, enregistre);
      const messages = decider(r, jour, position(heure), { date, minutes }, maintenant);
      ecrireParametre(db, 'notifications_journee', jour); // avant l'envoi : jamais deux fois le même
      for (const m of messages) await envoyer(m);
      return messages;
    } finally {
      enCours = false;
    }
  }

  function demarrer() {
    minuterie = setInterval(() => verifier().catch((e) => journal(e.message)), INTERVALLE_MS);
    minuterie.unref();
  }

  function arreter() {
    if (minuterie) clearInterval(minuterie);
    minuterie = null;
  }

  return { reglages, ecrireReglages, abonner, retirer, etat, envoyer, essai, verifier, demarrer, arreter };
}
