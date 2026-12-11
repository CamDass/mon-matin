// Assistant des notes : arbre de décision de petits appels Claude (Haiku), sans aucun outil.
//   Niveau 0  routeur   : la note → demandes (agenda, tâches, vacances, mémoire)
//   Niveau 1  choix     : par demande, l'opération et les cibles (en parallèle d'une demande à l'autre)
//   Niveau 2  paramètres: les valeurs exactes, avec les seuls enregistrements visés et une table de calendrier calculée par le code
//   Code      garde-fous: certitude, ids, nombre de cibles, dates, agendas externes ; puis écriture (en séquence) et journal d'annulation.
// L'assistant n'écrit pas de réponse : au plus une phrase courte quand elle est vraiment utile.
import { iso } from '../dates.js';
import { fournisseurAgenda } from '../agenda-ecriture.js';
import { ErreurHttp } from '../router.js';
import { creerAppel } from './appel.js';
import { rejouer } from './annulation.js';
import { construireCalendrier } from './calendrier.js';
import {
  contexteAgenda, contexteTaches, contexteVacances, maintenantParis,
} from './contextes.js';
import { creerNiveaux } from './niveaux.js';
import { notionPourEcrire } from './notion-taches.js';
import { traiterDemande } from './operations.js';

export { extraireJson, lireReponse } from './appel.js';

const FENETRE_ANNULATION_MS = 24 * 3600 * 1000;
/** Texte transmis aux niveaux 1 et 2 : la demande et, quand le routeur l'a donné, le passage d'origine de la note. */
const texteDemande = (d) => (d.extrait && d.extrait !== d.texte ? `${d.texte}\nExtrait original de la note : ${d.extrait}` : d.texte);
const raccourci = (s, n = 60) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

export function creerAssistantNote({ db, config, reglages, claude, app }) {
  const niveaux = creerNiveaux(creerAppel({ db, config, reglages }));
  const horloge = () => config.horlogeAssistant?.() ?? new Date();
  const enAnnulation = new Set();
  let file = Promise.resolve();

  // Un traitement resté « en cours » appartient à un processus précédent (redémarrage) : il ne reprendra pas.
  db.prepare("UPDATE assistant_notes SET etat = 'erreur', erreur = 'interrompu par un redémarrage du serveur', fin_le = ? WHERE etat = 'en_cours'")
    .run(iso());

  const dependancesAgenda = { google: () => app?.clientGoogle?.() ?? null };

  /** Accès en écriture : Notion si configuré (sinon tout reste local) et fournisseur d'agenda. */
  const contexteEcriture = () => ({
    db,
    notion: app?.clientNotion ? notionPourEcrire(reglages, (jeton) => app.clientNotion(jeton)) : null,
    agenda: fournisseurAgenda(db, undefined, dependancesAgenda),
    /** Fournisseur enregistré dans une action (l'annulation s'en sert, même si le choix par défaut a changé depuis). */
    fournisseur: (id) => fournisseurAgenda(db, id, dependancesAgenda),
  });

  function fin(noteId, etat, { erreur = null, ignorees = [], phrase = null } = {}) {
    db.prepare('UPDATE assistant_notes SET etat = ?, erreur = ?, ignorees = ?, phrase = ?, fin_le = ? WHERE note_id = ?')
      .run(etat, erreur, JSON.stringify(ignorees), phrase, iso(), noteId);
  }

  function journaliser(noteId, a) {
    const json = (x) => (x ? JSON.stringify(x) : null);
    db.prepare(`INSERT INTO assistant_actions (note_id, type, libelle, inverse, domaine, fournisseur, notion_id, avant, apres)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(noteId, a.type, a.libelle, JSON.stringify(a.inverse), a.domaine, a.fournisseur ?? null, a.notion_id ?? null, json(a.avant), json(a.apres));
  }

  async function traiter(note) {
    try {
      const m = maintenantParis(horloge());
      const ctx = { ...contexteEcriture(), m, calendrier: construireCalendrier(m.date) };

      // Niveau 0
      const demandes = await niveaux.router(m, note.texte);
      db.prepare('UPDATE assistant_notes SET demandes = ? WHERE note_id = ?')
        .run(JSON.stringify(demandes.map((d) => ({ domaine: d.domaine, texte: d.texte, ...(d.extrait ? { extrait: d.extrait } : {}) }))), note.id);

      // Niveau 1 : une décision par demande, en parallèle (lecture seule), sur le même instantané des données.
      const contextes = {};
      const connus = {};
      for (const d of demandes) {
        if (d.domaine === 'memoire' || contextes[d.domaine]) continue;
        if (d.domaine === 'agenda' || d.domaine === 'taches') {
          continue; // contexte propre à chaque demande (candidats d'après son texte), construit plus bas
        } else {
          contextes.vacances = contexteVacances(db, m);
          connus.vacances = new Set(contextes.vacances.vacances.map((v) => v.id));
        }
      }
      const connusDemande = demandes.map((d) => connus[d.domaine]);
      const choix = await Promise.all(demandes.map(async (d, i) => {
        if (d.domaine === 'memoire') return null;
        try {
          let contexte = contextes[d.domaine];
          if (d.domaine === 'taches') {
            contexte = contexteTaches(db, m, texteDemande(d));
            connusDemande[i] = new Set([...contexte.taches_ouvertes, ...contexte.taches_terminees_recemment].map((t) => t.id));
          } else if (d.domaine === 'agenda') {
            contexte = await contexteAgenda(ctx.agenda, m, texteDemande(d));
            connusDemande[i] = new Set(contexte.evenements.map((e) => e.id));
          }
          return { decision: await niveaux.choisir(d.domaine, contexte, texteDemande(d)) };
        } catch (e) {
          return { erreur: raccourci(e.message, 120) };
        }
      }));

      // Niveau 2 et écriture : en séquence, dans l'ordre de la note.
      const ignorees = [];
      const phrases = [];
      let notion = false;
      let echecs = 0;
      let premiereErreur = null;
      let agissantes = 0;
      for (let i = 0; i < demandes.length; i++) {
        const d = demandes[i];
        const c = choix[i];
        if (!c) continue;
        agissantes++;
        if (c.erreur) {
          echecs++;
          premiereErreur ??= c.erreur;
          ignorees.push({ type: 'demande', domaine: d.domaine, raison: `demande non traitée (${c.erreur})` });
          continue;
        }
        let r;
        try {
          r = await traiterDemande({ ctx, niveaux, domaine: d.domaine, demande: texteDemande(d), decision: c.decision, connus: connusDemande[i] });
        } catch (e) {
          ignorees.push({ type: 'demande', domaine: d.domaine, raison: 'demande non traitée (erreur interne)' });
          continue;
        }
        for (const a of r.actions) {
          try { journaliser(note.id, a); } catch { /* journal impossible : l'action reste appliquée */ }
          if (a.notion) notion = true;
        }
        ignorees.push(...r.ignorees);
        if (r.phrase && !phrases.includes(r.phrase)) phrases.push(r.phrase);
      }
      if (notion) await app?.pousserNotion?.();
      if (agissantes > 0 && echecs === agissantes) throw new Error(premiereErreur);
      fin(note.id, 'fait', { ignorees, phrase: phrases.length ? raccourci(phrases.join(' '), 240) : null });
    } catch (e) {
      try { fin(note.id, 'erreur', { erreur: raccourci(e.message, 160) }); } catch { /* base fermée */ }
    }
  }

  return {
    /** Lance le traitement en arrière-plan (une note à la fois). → { etat: 'en_cours' } ou null si Claude n'est pas connecté. */
    async demarrer(note) {
      let etat = null;
      try { etat = await claude.lireEtat(); } catch { /* indisponible */ }
      if (!etat?.connecte) return null;
      db.prepare("INSERT OR REPLACE INTO assistant_notes (note_id, etat, debut_le) VALUES (?, 'en_cours', ?)")
        .run(note.id, iso());
      file = file.then(() => traiter(note)).catch(() => {});
      return { etat: 'en_cours' };
    },

    /** Résout quand tout ce qui est en file est traité (tests). */
    inactif: () => file,

    /** État public d'un traitement ; null si la note n'a pas été confiée à l'assistant. */
    etat(noteId) {
      const t = db.prepare('SELECT * FROM assistant_notes WHERE note_id = ?').get(noteId);
      if (!t) return null;
      const toutes = db.prepare('SELECT type, libelle, domaine, annule_le FROM assistant_actions WHERE note_id = ? ORDER BY id').all(noteId);
      const actives = toutes.filter((x) => !x.annule_le);
      const visibles = t.etat === 'annule' ? toutes : actives;
      const recent = t.fin_le && Date.now() - Date.parse(t.fin_le) < FENETRE_ANNULATION_MS;
      return {
        etat: t.etat,
        demandes: JSON.parse(t.demandes),
        actions: visibles.map((x) => ({ type: x.type, libelle: x.libelle, domaine: x.domaine })),
        ignorees: JSON.parse(t.ignorees),
        ...(t.phrase ? { phrase: t.phrase } : {}),
        ...(t.erreur ? { erreur: t.erreur } : {}),
        peut_annuler: t.etat === 'fait' && actives.length > 0 && !!recent,
      };
    },

    /** Défait toutes les actions d'une note, dans l'ordre inverse. Une seule fois, dans les 24 h. */
    async annuler(noteId) {
      const t = db.prepare('SELECT * FROM assistant_notes WHERE note_id = ?').get(noteId);
      if (!t) throw new ErreurHttp(404, 'aucun traitement pour cette note');
      if (t.etat === 'annule') throw new ErreurHttp(409, 'déjà annulé');
      if (t.etat !== 'fait') throw new ErreurHttp(409, 'rien à annuler pour l’instant');
      if (Date.now() - Date.parse(t.fin_le) > FENETRE_ANNULATION_MS) throw new ErreurHttp(409, 'trop tard : l’annulation n’est possible que pendant 24 h');
      if (enAnnulation.has(noteId)) throw new ErreurHttp(409, 'annulation déjà en cours');
      const lignes = db.prepare('SELECT id, inverse FROM assistant_actions WHERE note_id = ? AND annule_le IS NULL ORDER BY id DESC').all(noteId);
      if (!lignes.length) throw new ErreurHttp(409, 'rien à annuler');
      enAnnulation.add(noteId);
      let notion = false;
      try {
        const ctx = contexteEcriture();
        for (const l of lignes) {
          if (await rejouer(ctx, JSON.parse(l.inverse))) notion = true;
          db.prepare('UPDATE assistant_actions SET annule_le = ? WHERE id = ?').run(iso(), l.id);
        }
        db.prepare("UPDATE assistant_notes SET etat = 'annule', annule_le = ? WHERE note_id = ?").run(iso(), noteId);
      } catch (e) {
        throw new ErreurHttp(409, `annulation impossible (${raccourci(e.message, 100)})`);
      } finally {
        enAnnulation.delete(noteId);
      }
      if (notion) await app?.pousserNotion?.();
      return this.etat(noteId);
    },
  };
}
