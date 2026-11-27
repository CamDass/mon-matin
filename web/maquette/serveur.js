// Serveur fictif en mémoire pour développer l'appli sans le vrai serveur (?maquette=1).
// Données de départ : les fichiers JSON de ce dossier, au format exact de docs/API.md.
// Les écritures (POST/PATCH/DELETE) modifient l'état en mémoire jusqu'au rechargement de la page.
// Test du retour arrière : tout corps de requête contenant « !refus » est refusé (400).
import { maintenantIso, aujourdhui, ajouterJours, dateDe } from '../js/ui.js';

const FICHIERS = ['accueil', 'bilans', 'bilan-2026-11-27', 'bilan-2026-11-26', 'projets', 'taches', 'idees', 'planning', 'validations'];
let etat = null;

async function charger() {
  const donnees = {};
  await Promise.all(FICHIERS.map(async (nom) => {
    const r = await fetch(new URL(`./${nom}.json`, import.meta.url), { cache: 'no-store' });
    donnees[nom] = await r.json();
  }));
  const bilans = new Map();
  for (const nom of FICHIERS.filter((n) => n.startsWith('bilan-'))) bilans.set(donnees[nom].date, donnees[nom]);
  return {
    accueil: donnees.accueil,
    liste: donnees.bilans,
    bilans,
    projets: donnees.projets,
    taches: donnees.taches,
    idees: donnees.idees,
    planning: donnees.planning,
    validations: donnees.validations,
  };
}

const copie = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
const ok = (donnees, statut = 200) => ({ statut, donnees: copie(donnees) });
const erreur = (statut, message) => ({ statut, donnees: { erreur: message } });
const hex = () => Math.random().toString(16).slice(2, 10).padEnd(8, '0');
const attendre = (ms) => new Promise((r) => setTimeout(r, ms));
const PRIO = { critique: 0, important: 1, rappel: 2 };

// ------------------------------------------------ Calculs (mêmes règles que le serveur, simplifiées)
function majProjet(p) {
  const ts = etat.taches.filter((t) => t.projet_id === p.id);
  p.nb_taches = ts.length;
  p.nb_faites = ts.filter((t) => t.fait).length;
  p.avancement = ts.length ? Math.round((100 * p.nb_faites) / ts.length) : p.avancement_manuel ?? 0;
  return p;
}
const minutes = (hm) => {
  const [h, m] = hm.split(':').map(Number);
  return h * 60 + m;
};
const hm = (x) => `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
function calculerLibres(j) {
  const occ = [];
  for (const p of [...j.cours, ...j.travail]) occ.push([minutes(p.debut) - 30, minutes(p.fin) + 30]);
  for (const e of j.evenements) if (!e.toute_journee && e.debut) occ.push([minutes(e.debut), e.fin ? minutes(e.fin) : minutes(e.debut) + 60]);
  occ.sort((a, b) => a[0] - b[0]);
  const res = [];
  let cur = 7 * 60;
  for (const [a, b] of occ) {
    if (a - cur >= 15) res.push({ debut: hm(cur), fin: hm(Math.min(a, 22 * 60)) });
    cur = Math.max(cur, b);
  }
  if (22 * 60 - cur >= 15) res.push({ debut: hm(cur), fin: hm(22 * 60) });
  j.creneaux_libres = res;
}
const JOURS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
function jourSynthetique(date) {
  const d = dateDe(date);
  const js = d.getDay();
  const cours = js === 0 || js === 6 ? [] : js === 3 ? [{ debut: '09:00', fin: '18:00', libelle: 'Cours' }] : [{ debut: '14:00', fin: '18:00', libelle: 'Cours' }];
  const j = {
    date,
    libelle: `${JOURS[js]} ${d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}`,
    vacances: false, cours, travail_statut: 'inconnu', travail: [], evenements: [], creneaux_libres: [], charge: 'inconnue',
  };
  calculerLibres(j);
  return j;
}
function jourPlanning(date) {
  let j = etat.planning.jours.find((x) => x.date === date);
  if (!j) {
    j = jourSynthetique(date);
    etat.planning.jours.push(j);
  }
  return j;
}
const enAttente = () => etat.validations.filter((v) => v.statut === 'en_attente');

function accueil() {
  const a = copie(etat.accueil);
  const b = etat.liste.find((x) => x.date === a.bilan.date);
  if (b) Object.assign(a.bilan, { lu: !!b.lu_le, lu_le: b.lu_le });
  a.a_valider = enAttente().length;
  a.taches_du_jour = etat.taches
    .filter((t) => !t.fait && t.priorite !== 'rappel')
    .sort((x, y) => PRIO[x.priorite] - PRIO[y.priorite] || (x.echeance || '9').localeCompare(y.echeance || '9'))
    .slice(0, 5);
  a.projets_actifs = etat.projets.filter((p) => p.statut === 'en_cours').map(majProjet)
    .map(({ id, titre, avancement, priorite, prochaine_action }) => ({ id, titre, avancement, priorite, prochaine_action }));
  a.aujourdhui = jourPlanning(aujourdhui());
  a.demain = jourPlanning(ajouterJours(aujourdhui(), 1));
  return a;
}

function bilanComplet(date) {
  let b = etat.bilans.get(date);
  const item = etat.liste.find((x) => x.date === date);
  if (!b && item) {
    // Bilans plus anciens : copie du modèle d'hier avec la date et le mot du jour de la liste.
    b = copie(etat.bilans.get('2026-11-26'));
    b.date = date;
    b.genere_le = item.genere_le;
    b.mot_du_jour.mot.mot = item.mot_du_jour[0].toUpperCase() + item.mot_du_jour.slice(1);
    b.podcast.texte = `Bilan de démonstration du ${date}.\n\n${item.accroche}`;
    delete b.podcast.audio_url;
    etat.bilans.set(date, b);
  }
  if (!b) return null;
  b.lu_le = item?.lu_le ?? b.lu_le ?? null;
  return b;
}

const ORDRE_STATUT = { en_cours: 0, a_demarrer: 1, en_pause: 2, termine: 3 };
function trierProjets(l) {
  return l.sort((a, b) => (a.statut === 'termine') - (b.statut === 'termine') || PRIO[a.priorite] - PRIO[b.priorite] || (a.echeance || '9').localeCompare(b.echeance || '9') || ORDRE_STATUT[a.statut] - ORDRE_STATUT[b.statut]);
}
const garder = (src, champs) => Object.fromEntries(Object.entries(src || {}).filter(([k]) => champs.includes(k)));

// ------------------------------------------------ Routeur
export async function repondre(methode, chemin, corps) {
  etat ||= await charger();
  await attendre(methode === 'GET' ? 120 : 220);
  const url = new URL(chemin, 'http://maquette/');
  const q = url.searchParams;
  const p = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const route = `${methode} /${p.map((x, i) => (i > 0 && !['lu', 'convertir', 'dernier', 'travail', 'rafraichir'].includes(x) ? ':' : x)).join('/')}`;
  if (corps && JSON.stringify(corps).includes('!refus')) return erreur(400, 'Refusé par la maquette (test du retour arrière).');
  const maint = maintenantIso();

  switch (route) {
    case 'GET /sante':
      return ok({ ok: true, version: '1.0.0', maintenant: maint });
    case 'GET /accueil':
      return ok(accueil());
    case 'GET /widget': {
      const a = accueil();
      return ok({ statut: `${a.statut_actuel.libelle} jusqu'à 12 h 30`, prochain: 'Cours à 14 h', a_valider: a.a_valider, bilan_lu: a.bilan.lu, projets: a.projets_actifs.map(({ titre, avancement }) => ({ titre, avancement })) });
    }

    // Bilans
    case 'GET /bilans':
      return ok(etat.liste);
    case 'GET /bilans/dernier': {
      const b = bilanComplet(etat.liste[0]?.date);
      return b ? ok(b) : erreur(404, 'Aucun bilan.');
    }
    case 'GET /bilans/:': {
      const b = bilanComplet(p[1]);
      return b ? ok(b) : erreur(404, 'Aucun bilan pour cette date.');
    }
    case 'POST /bilans/:/lu': {
      const item = etat.liste.find((x) => x.date === p[1]);
      if (!item) return erreur(404, 'Aucun bilan pour cette date.');
      item.lu_le ||= maint;
      return ok({ lu_le: item.lu_le });
    }

    // Projets
    case 'GET /projets': {
      let l = etat.projets.map(majProjet);
      if (q.get('statut')) l = l.filter((x) => x.statut === q.get('statut'));
      return ok(trierProjets([...l]));
    }
    case 'POST /projets': {
      if (!corps?.titre?.trim()) return erreur(400, 'Le titre est obligatoire.');
      const pr = majProjet({
        id: `prj_${hex()}`, titre: corps.titre.trim(), description: corps.description ?? null, priorite: corps.priorite || 'important', statut: corps.statut || 'a_demarrer',
        echeance: corps.echeance ?? null, prochaine_action: corps.prochaine_action ?? null, avancement_manuel: null, avancement: 0, nb_taches: 0, nb_faites: 0, cree_le: maint, maj_le: maint,
      });
      etat.projets.push(pr);
      return ok(pr, 201);
    }
    case 'GET /projets/:': {
      const pr = etat.projets.find((x) => x.id === p[1]);
      if (!pr) return erreur(404, 'Projet introuvable.');
      return ok({ ...majProjet(pr), taches: etat.taches.filter((t) => t.projet_id === pr.id).sort((a, b) => a.ordre - b.ordre) });
    }
    case 'PATCH /projets/:': {
      const pr = etat.projets.find((x) => x.id === p[1]);
      if (!pr) return erreur(404, 'Projet introuvable.');
      if ('titre' in (corps || {}) && !String(corps.titre || '').trim()) return erreur(400, 'Le titre est obligatoire.');
      Object.assign(pr, garder(corps, ['titre', 'description', 'priorite', 'statut', 'echeance', 'prochaine_action', 'avancement_manuel']), { maj_le: maint });
      return ok(majProjet(pr));
    }
    case 'DELETE /projets/:': {
      const i = etat.projets.findIndex((x) => x.id === p[1]);
      if (i < 0) return erreur(404, 'Projet introuvable.');
      etat.projets.splice(i, 1);
      etat.taches = etat.taches.filter((t) => t.projet_id !== p[1]);
      return ok({ ok: true });
    }

    // Tâches
    case 'GET /taches': {
      let l = etat.taches;
      const pj = q.get('projet');
      if (pj === 'aucun') l = l.filter((t) => !t.projet_id);
      else if (pj) l = l.filter((t) => t.projet_id === pj);
      if (q.get('fait') === '0') l = l.filter((t) => !t.fait);
      if (q.get('fait') === '1') l = l.filter((t) => t.fait);
      return ok(l);
    }
    case 'POST /taches': {
      if (!corps?.titre?.trim()) return erreur(400, 'Le titre est obligatoire.');
      const t = {
        id: `tch_${hex()}`, titre: corps.titre.trim(), priorite: corps.priorite || 'important', fait: false, fait_le: null, projet_id: corps.projet_id ?? null,
        echeance: corps.echeance ?? null, duree_min: corps.duree_min ?? null, note: corps.note ?? null, origine: 'appli', cree_le: maint, ordre: etat.taches.length + 1,
      };
      etat.taches.push(t);
      return ok(t, 201);
    }
    case 'PATCH /taches/:': {
      const t = etat.taches.find((x) => x.id === p[1]);
      if (!t) return erreur(404, 'Tâche introuvable.');
      Object.assign(t, garder(corps, ['titre', 'priorite', 'fait', 'projet_id', 'echeance', 'duree_min', 'note', 'ordre']));
      if ('fait' in (corps || {})) t.fait_le = corps.fait ? maint : null;
      return ok(t);
    }
    case 'DELETE /taches/:': {
      const i = etat.taches.findIndex((x) => x.id === p[1]);
      if (i < 0) return erreur(404, 'Tâche introuvable.');
      etat.taches.splice(i, 1);
      return ok({ ok: true });
    }

    // Idées
    case 'GET /idees': {
      let l = etat.idees;
      if (q.get('archivee') === '0') l = l.filter((x) => !x.archivee);
      if (q.get('archivee') === '1') l = l.filter((x) => x.archivee);
      return ok(l);
    }
    case 'POST /idees': {
      if (!corps?.texte?.trim()) return erreur(400, 'Le texte est obligatoire.');
      const i = { id: `ide_${hex()}`, texte: corps.texte.trim(), tags: corps.tags || [], cree_le: maint, archivee: false, convertie_en: null };
      etat.idees.push(i);
      return ok(i, 201);
    }
    case 'PATCH /idees/:': {
      const i = etat.idees.find((x) => x.id === p[1]);
      if (!i) return erreur(404, 'Idée introuvable.');
      Object.assign(i, garder(corps, ['texte', 'tags', 'archivee']));
      return ok(i);
    }
    case 'DELETE /idees/:': {
      etat.idees = etat.idees.filter((x) => x.id !== p[1]);
      return ok({ ok: true });
    }
    case 'POST /idees/:/convertir': {
      const i = etat.idees.find((x) => x.id === p[1]);
      if (!i) return erreur(404, 'Idée introuvable.');
      if (i.convertie_en) return erreur(409, 'Idée déjà convertie.');
      const priorite = corps?.priorite || 'important';
      if (corps?.vers === 'projet') {
        const pr = majProjet({ id: `prj_${hex()}`, titre: i.texte, description: null, priorite, statut: 'a_demarrer', echeance: null, prochaine_action: null, avancement_manuel: null, avancement: 0, nb_taches: 0, nb_faites: 0, cree_le: maint, maj_le: maint });
        etat.projets.push(pr);
        Object.assign(i, { archivee: true, convertie_en: { type: 'projet', id: pr.id } });
        return ok({ idee: i, projet: pr });
      }
      if (corps?.vers === 'tache') {
        const t = { id: `tch_${hex()}`, titre: i.texte, priorite, fait: false, fait_le: null, projet_id: null, echeance: null, duree_min: null, note: null, origine: 'appli', cree_le: maint, ordre: etat.taches.length + 1 };
        etat.taches.push(t);
        Object.assign(i, { archivee: true, convertie_en: { type: 'tache', id: t.id } });
        return ok({ idee: i, tache: t });
      }
      return erreur(400, '« vers » doit valoir tache ou projet.');
    }

    // Planning et agenda
    case 'GET /planning': {
      const debut = q.get('debut') || aujourdhui();
      const nb = Math.min(31, Math.max(1, Number(q.get('jours')) || 7));
      const jours = Array.from({ length: nb }, (_, k) => jourPlanning(ajouterJours(debut, k)));
      return ok({ a_jour_jusqu_au: etat.planning.a_jour_jusqu_au, jours });
    }
    case 'POST /evenements': {
      if (!corps?.titre?.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(corps?.date || '')) return erreur(400, 'Titre et date obligatoires.');
      const e = {
        id: `evt_${hex()}`, titre: corps.titre.trim(), date: corps.date, debut: corps.debut || null, fin: corps.fin || null,
        toute_journee: !!corps.toute_journee || !corps.debut, lieu: corps.lieu || undefined, source: 'manuel',
      };
      if (!e.lieu) delete e.lieu;
      const j = jourPlanning(e.date);
      j.evenements.push(e);
      j.evenements.sort((a, b) => (a.debut || '').localeCompare(b.debut || ''));
      calculerLibres(j);
      return ok(e, 201);
    }
    case 'DELETE /evenements/:': {
      for (const j of etat.planning.jours) {
        const e = j.evenements.find((x) => x.id === p[1]);
        if (e) {
          if (e.source !== 'manuel') return erreur(400, 'Seuls les événements ajoutés ici peuvent être supprimés.');
          j.evenements = j.evenements.filter((x) => x !== e);
          calculerLibres(j);
          return ok({ ok: true });
        }
      }
      return erreur(404, 'Événement introuvable.');
    }
    case 'GET /vacances':
      return ok([{ id: 'vac_0d9e1f2a', debut: '2026-12-19', fin: '2027-01-04', libelle: 'Vacances de Noël' }]);
    case 'POST /agenda/rafraichir':
      return ok({ ok: true, evenements: 0, erreurs: ['aucun flux iCal configuré'] });

    // Validations
    case 'GET /validations': {
      const s = q.get('statut') || 'en_attente';
      let l = etat.validations;
      if (s === 'en_attente') l = l.filter((v) => v.statut === 'en_attente');
      else if (s === 'repondues') l = l.filter((v) => v.statut !== 'en_attente');
      return ok([...l].sort((a, b) => (a.date || '9').localeCompare(b.date || '9')));
    }
    case 'POST /validations/:': {
      const v = etat.validations.find((x) => x.id === p[1]);
      if (!v) return erreur(404, 'Validation introuvable.');
      if (!['oui', 'non'].includes(corps?.reponse)) return erreur(400, '« reponse » doit valoir oui ou non.');
      Object.assign(v, { statut: corps.reponse, repondu_le: maint });
      return ok(v);
    }
    default:
      return erreur(404, `Route inconnue dans la maquette : ${methode} ${url.pathname}`);
  }
}
