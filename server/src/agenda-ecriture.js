// Écriture dans l'agenda, derrière une interface de « fournisseur » (toutes les méthodes sont ASYNCHRONES) :
//   { id, nom, lister(debut, fin), lire(id), instantane(id), creer(params), deplacer(id, params), modifier(id, params),
//     supprimer(id), restaurer(ligne), retirer(id) }
// Deux fournisseurs :
//   « appli » : table `evenements` de l'appli, source « manuel » ; les flux ICS sont lisibles mais non modifiables.
//   « google » : Google Agenda via un compte de service (google.js). Choisi automatiquement quand Google est configuré
//     avec un agenda principal. Les événements de l'agenda principal s'écrivent dans Google d'abord, puis en local ;
//     les anciens événements locaux « manuel » restent locaux et modifiables comme avant.
// L'assistant ne connaît que cette interface et enregistre `fournisseur` dans son journal d'annulation.
import { lireParametre, nouvelId, transaction } from './db.js';
import { ErreurHttp } from './router.js';
import { enHeure, enMinutes } from './dates.js';
import { majPartielle } from './modeles.js';
import {
  creerEvenement, deplacerEvenement, DUREE_EVENEMENT_DEFAUT, evenementSortie, horaireDeplace, horaireEvenement,
  SQL_PAS_UNE_PLAGE, SQL_SANS_DOUBLON_ICS, supprimerEvenement,
} from './planning.js';
import { clientGoogle, corpsEvenement, ErreurGoogle, nouvelIdGoogle } from './google.js';
import { ecrireGoogle } from './synchro-google.js';

const err400 = (m) => new ErreurHttp(400, m);

/** Fournisseur « appli » : les événements ajoutés à la main dans l'appli. */
export function fournisseurAppli(db) {
  const ligne = (id) => db.prepare('SELECT * FROM evenements WHERE id = ?').get(id);
  const modifiableOuErreur = (id, verbe) => {
    const l = ligne(id);
    if (!l) throw new ErreurHttp(404, 'événement introuvable');
    if (l.source !== 'manuel') throw err400(`événement d'un agenda externe : il ne peut pas être ${verbe}`);
    return l;
  };
  return {
    id: 'appli',
    nom: "Agenda de l'appli",

    /** Tous les événements des jours [debut, fin] (AAAA-MM-JJ), y compris ceux des flux ICS. */
    async lister(debut, fin) {
      return db.prepare(`SELECT * FROM evenements WHERE date BETWEEN ? AND ? AND ${SQL_PAS_UNE_PLAGE} AND ${SQL_SANS_DOUBLON_ICS}
        ORDER BY date, toute_journee DESC, debut, titre`)
        .all(debut, fin)
        .map((l) => ({ ...evenementSortie(l), fournisseur: 'appli', modifiable: l.source === 'manuel' }));
    },

    async lire(id) {
      const l = ligne(id);
      return l ? { ...evenementSortie(l), fournisseur: 'appli', modifiable: l.source === 'manuel' } : null;
    },

    /** Ligne brute (instantané) d'un événement, de quoi le `restaurer` plus tard ; null s'il n'existe pas. */
    async instantane(id) {
      return ligne(id) ?? null;
    },

    /** Crée un événement. Sans fin, un événement horaire dure 1 h (règle du code, pas du modèle). */
    async creer({ titre, date, debut = null, fin = null, toute_journee, lieu = null, duree_defaut = true }) {
      if (duree_defaut && debut && !fin && !toute_journee) {
        const f = enMinutes(debut) + DUREE_EVENEMENT_DEFAUT;
        if (f <= 23 * 60 + 59) fin = enHeure(f);
      }
      return creerEvenement(db, { titre, date, debut, fin, toute_journee, lieu });
    },

    /** Nouvelle date et/ou nouvel horaire ; la durée est conservée si seul le début change. */
    async deplacer(id, { date, debut, fin }) {
      modifiableOuErreur(id, 'déplacé');
      return deplacerEvenement(db, id, { date, debut, fin });
    },

    /** Titre et lieu (null efface le lieu). */
    async modifier(id, { titre, lieu }) {
      modifiableOuErreur(id, 'modifié');
      majPartielle(db, 'evenements', id, { titre, lieu });
      return evenementSortie(ligne(id));
    },

    /** Supprime et renvoie la ligne d'origine (pour `restaurer`). */
    async supprimer(id) {
      const avant = modifiableOuErreur(id, 'supprimé');
      supprimerEvenement(db, id);
      return avant;
    },

    /** Remet un événement dans l'état d'une ligne enregistrée (annulation d'une création, d'un déplacement, d'une suppression). */
    async restaurer(avant) {
      const cles = Object.keys(avant);
      db.prepare(`INSERT OR REPLACE INTO evenements (${cles.join(', ')}) VALUES (${cles.map(() => '?').join(', ')})`)
        .run(...cles.map((k) => avant[k]));
    },

    /** Retire un événement créé par l'assistant (inverse d'une création), sans erreur s'il n'existe plus. */
    async retirer(id) {
      db.prepare('DELETE FROM evenements WHERE id = ?').run(id);
    },
  };
}

/** Une erreur Google devient une erreur HTTP 502 au message clair ; les autres erreurs passent telles quelles. */
const versHttp = (e) => (e instanceof ErreurGoogle ? new ErreurHttp(502, e.message) : e);

/**
 * Fournisseur « google ». `deps` : { google?: () => client Google | null (client partagé de l'appli, jeton en mémoire), fetch? }.
 * Les événements `manuel` sont délégués au fournisseur « appli » (ils restent locaux).
 */
export function fournisseurGoogle(db, deps = {}) {
  const appli = fournisseurAppli(db);
  const params = () => lireParametre(db, 'google', null);
  const principal = () => params()?.agendas?.principal ?? null;
  let client = null;
  const api = () => {
    client ??= deps.google?.() ?? (params()?.client_email && params()?.private_key ? clientGoogle(params(), { fetch: deps.fetch }) : null);
    if (!client) throw new ErreurHttp(503, "Google Agenda n'est pas configuré");
    return client;
  };
  const ligne = (id) => db.prepare('SELECT * FROM evenements WHERE id = ?').get(id);
  const surPlusieursJours = (l) => db.prepare('SELECT COUNT(*) AS n FROM evenements WHERE google_agenda = ? AND google_id = ?')
    .get(l.google_agenda, l.google_id).n > 1;
  /** Raison pour laquelle on ne peut pas toucher à un événement Google, ou null. */
  const refus = (l) => {
    if (l.genre !== 'evenement') return 'de ton planning (agenda Travail ou Cours)';
    if (l.google_agenda !== principal()) return 'd\'un agenda externe';
    if (surPlusieursJours(l)) return 'sur plusieurs jours';
    return null;
  };
  const modifiable = (l) => l.source === 'manuel' || (l.source === 'google' && !refus(l));
  const sortie = (l) => ({ ...evenementSortie(l), fournisseur: 'google', modifiable: modifiable(l) });
  const modifiableOuErreur = (id, verbe) => {
    const l = ligne(id);
    if (!l) throw new ErreurHttp(404, 'événement introuvable');
    if (l.source === 'google') {
      const r = refus(l);
      if (r) throw err400(`événement ${r} : il ne peut pas être ${verbe}`);
    } else if (l.source !== 'manuel') {
      throw err400(`événement d'un agenda externe : il ne peut pas être ${verbe}`);
    }
    return l;
  };

  return {
    id: 'google',
    nom: 'Google Agenda',

    async lister(debut, fin) {
      return db.prepare(`SELECT * FROM evenements WHERE date BETWEEN ? AND ? AND ${SQL_PAS_UNE_PLAGE} AND ${SQL_SANS_DOUBLON_ICS}
        ORDER BY date, toute_journee DESC, debut, titre`).all(debut, fin).map(sortie);
    },

    async lire(id) {
      const l = ligne(id);
      return l ? sortie(l) : null;
    },

    async instantane(id) {
      return ligne(id) ?? null;
    },

    /**
     * Écrit dans Google puis en local. Si Google est en panne passagère (réseau, 5xx, quota), l'événement est gardé en local
     * avec `google_a_pousser = 1` (id Google choisi d'avance : le renvoi ne crée pas de doublon) et le résultat porte
     * `pas_encore_dans_google: true`.
     */
    async creer({ titre, date, debut = null, fin = null, toute_journee, lieu = null }) {
      const h = horaireEvenement({ debut, fin, toute_journee });
      if (h.debut && !h.fin) {
        const f = enMinutes(h.debut) + DUREE_EVENEMENT_DEFAUT;
        if (f <= 23 * 60 + 59) h.fin = enHeure(f);
        else if (enMinutes(h.debut) >= 23 * 60 + 59) throw err400('heure de début trop tardive');
        else h.fin = '23:59';
      }
      const calendrier = principal();
      if (!calendrier) throw new ErreurHttp(503, "Google Agenda n'est pas configuré");
      const gid = nouvelIdGoogle();
      let enAttente = false;
      let uid = null;
      const id = await ecrireGoogle(db, async () => {
        try {
          const ev = await api().creer(calendrier, { id: gid, ...corpsEvenement({ titre, date, debut: h.debut, fin: h.fin, toute_journee: h.touteJournee, lieu }) });
          uid = ev?.iCalUID ?? null;
        } catch (e) {
          if (e instanceof ErreurGoogle && e.nature === 'conflit') { /* déjà créé */ } else if (e instanceof ErreurGoogle && e.temporaire) enAttente = true;
          else throw versHttp(e);
        }
        // La synchro a pu lire l'événement avant nous : on complète sa ligne au lieu d'en créer une seconde.
        const connue = enAttente ? null : db.prepare('SELECT id FROM evenements WHERE google_agenda = ? AND google_id = ? AND date = ?').get(calendrier, gid, date);
        if (connue) {
          db.prepare('UPDATE evenements SET titre = ?, debut = ?, fin = ?, toute_journee = ?, lieu = ? WHERE id = ?')
            .run(titre, h.debut, h.fin, h.touteJournee ? 1 : 0, lieu, connue.id);
          return connue.id;
        }
        const nouveau = nouvelId('evt');
        db.prepare(`INSERT INTO evenements (id, titre, date, debut, fin, toute_journee, lieu, source, uid, google_id, google_agenda, genre, google_a_pousser)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'google', ?, ?, ?, 'evenement', ?)`)
          .run(nouveau, titre, date, h.debut, h.fin, h.touteJournee ? 1 : 0, lieu, uid, gid, calendrier, enAttente ? 1 : 0);
        return nouveau;
      });
      return { ...evenementSortie(ligne(id)), ...(enAttente ? { pas_encore_dans_google: true } : {}) };
    },

    /** Google d'abord, puis local ; si Google échoue, refus clair et rien ne change. */
    async deplacer(id, { date, debut, fin }) {
      const l = modifiableOuErreur(id, 'déplacé');
      if (l.source === 'manuel') return appli.deplacer(id, { date, debut, fin });
      const n = horaireDeplace(l, { date, debut, fin });
      await ecrireGoogle(db, async () => {
        if (!l.google_a_pousser) {
          try {
            await api().modifier(l.google_agenda, l.google_id, corpsEvenement({ date: n.date, debut: n.debut, fin: n.fin, toute_journee: !!n.toute_journee }, { remplacer: true }));
          } catch (e) { throw versHttp(e); }
        }
        db.prepare('UPDATE evenements SET date = ?, debut = ?, fin = ?, toute_journee = ? WHERE id = ?')
          .run(n.date, n.debut, n.fin, n.toute_journee ? 1 : 0, id);
      });
      return evenementSortie(ligne(id));
    },

    async modifier(id, { titre, lieu }) {
      const l = modifiableOuErreur(id, 'modifié');
      if (l.source === 'manuel') return appli.modifier(id, { titre, lieu });
      await ecrireGoogle(db, async () => {
        if (!l.google_a_pousser) {
          try {
            await api().modifier(l.google_agenda, l.google_id, corpsEvenement({ titre, lieu }));
          } catch (e) { throw versHttp(e); }
        }
        majPartielle(db, 'evenements', id, { titre, lieu });
      });
      return evenementSortie(ligne(id));
    },

    /** Supprime (Google puis local) et renvoie la ligne d'origine pour `restaurer`. 404 / 410 chez Google = déjà supprimé. */
    async supprimer(id) {
      const l = modifiableOuErreur(id, 'supprimé');
      if (l.source === 'manuel') return appli.supprimer(id);
      await ecrireGoogle(db, async () => {
        if (!l.google_a_pousser) {
          try { await api().supprimer(l.google_agenda, l.google_id); } catch (e) { throw versHttp(e); }
        }
        db.prepare('DELETE FROM evenements WHERE id = ?').run(id);
      });
      return l;
    },

    /** Remet un événement dans l'état d'une ligne enregistrée ; Google : PATCH « confirmed », sinon recréation. */
    async restaurer(avant) {
      if (avant.source !== 'google') return appli.restaurer(avant);
      const finale = { ...avant };
      await ecrireGoogle(db, async () => {
        if (!avant.google_a_pousser) {
          try {
            const ev = await api().restaurer(avant.google_agenda, avant.google_id, corpsEvenement({
              titre: avant.titre, date: avant.date, debut: avant.debut, fin: avant.fin, toute_journee: !!avant.toute_journee, lieu: avant.lieu,
            }, { remplacer: true }));
            if (ev?.id) finale.google_id = ev.id;
          } catch (e) { throw versHttp(e); }
        }
        transaction(db, () => {
          // Une synchro a pu recréer l'événement sous un autre id local : on ne garde qu'une ligne.
          db.prepare('DELETE FROM evenements WHERE google_agenda = ? AND google_id = ? AND date = ? AND id <> ?')
            .run(finale.google_agenda, finale.google_id, finale.date, finale.id);
          const cles = Object.keys(finale);
          db.prepare(`INSERT OR REPLACE INTO evenements (${cles.join(', ')}) VALUES (${cles.map(() => '?').join(', ')})`)
            .run(...cles.map((k) => finale[k]));
        });
      });
    },

    /** Inverse d'une création : supprime l'événement (Google puis local), sans erreur s'il n'existe plus. */
    async retirer(id) {
      const l = ligne(id);
      if (!l) return;
      if (l.source !== 'google') return appli.retirer(id);
      await ecrireGoogle(db, async () => {
        if (!l.google_a_pousser) {
          try { await api().supprimer(l.google_agenda, l.google_id); } catch (e) { throw versHttp(e); }
        }
        db.prepare('DELETE FROM evenements WHERE id = ?').run(id);
      });
    },
  };
}

export const FOURNISSEURS = { appli: (db) => fournisseurAppli(db), google: fournisseurGoogle };

/** Vrai si Google est configuré avec un agenda principal (alors c'est lui qui reçoit les créations). */
export function googleConfigure(db) {
  const g = lireParametre(db, 'google', null);
  return !!(g?.client_email && g?.private_key && g?.agendas?.principal);
}

/** Fournisseur d'écriture : `id` explicite (annulation : celui enregistré dans l'action) ou, par défaut, google si configuré, sinon appli. */
export function fournisseurAgenda(db, id, deps = {}) {
  const choisi = id ?? (googleConfigure(db) ? 'google' : 'appli');
  const f = FOURNISSEURS[choisi];
  if (!f) throw new Error(`fournisseur d'agenda inconnu : ${choisi}`);
  if (choisi === 'google' && !googleConfigure(db)) throw new Error("Google Agenda n'est plus configuré");
  return f(db, deps);
}
