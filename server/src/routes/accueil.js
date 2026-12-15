// /api/sante, /api/accueil, /api/widget
import { VERSION } from '../config.js';
import { ajouterJours, dateLocale, iso, libelleDate } from '../dates.js';
import { calculerJours, prochainCourt, prochainsElements, statutActuel, statutCourt } from '../planning.js';
import { compterAValider, listerProjets, tachesDuJour } from '../modeles.js';
import { accroche, lectureNotion, lireBilan, nombreMots } from '../bilans.js';
import { fourchetteMeteo } from '../bilan-rubriques.js';
import { lireParametre } from '../db.js';

function salutation(maintenant) {
  const h = maintenant.getHours();
  if (h < 5) return 'Bonne nuit';
  if (h < 18) return 'Bonjour';
  return 'Bonsoir';
}

/** Demande de capture du planning de travail (vraie si à jour au plus tard jusqu'à demain). */
export function capturePlanning(aJour, aujourdhui) {
  const demain = ajouterJours(aujourdhui, 1);
  if (aJour && aJour > demain) return { demandee: false, message: null };
  let message;
  if (!aJour) message = "Aucun planning de travail n'est saisi.";
  else if (aJour === demain) message = `Ton planning de travail s'arrête demain, ${libelleDate(aJour)}.`;
  else if (aJour === aujourdhui) message = `Ton planning de travail s'arrête aujourd'hui, ${libelleDate(aJour)}.`;
  else message = `Ton planning de travail s'est arrêté le ${libelleDate(aJour)}.`;
  return { demandee: true, message };
}

function projetsActifs(db) {
  return listerProjets(db, { statut: 'en_cours' });
}

/** Météo de l'accueil : celle du bilan, sinon le relevé OpenWeather du jour, sinon la fourchette lue dans un bilan Notion. */
function meteoDuJour(db, contenu, aujourdhui) {
  const m = contenu.meteo;
  if (m && typeof m === 'object') {
    return { min_c: m.min_c ?? null, max_c: m.max_c ?? null, conditions: m.conditions ?? null, conseil: m.conseil ?? null };
  }
  const releve = lireParametre(db, 'meteo_notion_etat', null)?.releve;
  if (releve?.date === aujourdhui) {
    return { min_c: releve.min_c, max_c: releve.max_c, conditions: releve.conditions, conseil: null };
  }
  const lue = fourchetteMeteo(lectureNotion(contenu)?.rubriques);
  return lue ? { ...lue, conditions: null, conseil: null } : null;
}

/** Données communes à l'accueil et au widget. */
function etatDuMoment(db, maintenant) {
  const aujourdhui = dateLocale(maintenant);
  const { aJour, jours } = calculerJours(db, aujourdhui, 7, aujourdhui);
  const statut = statutActuel(jours[0], jours[1], maintenant);
  const prochains = prochainsElements(jours, maintenant, 6);
  return { aujourdhui, aJour, jours, statut, prochains };
}

export function enregistrer(r) {
  r.get('/api/sante', () => ({ ok: true, version: VERSION, maintenant: iso() }));

  r.get('/api/accueil', (ctx) => {
    const maintenant = ctx.maintenant();
    const { db } = ctx;
    const { aujourdhui, aJour, jours, statut, prochains } = etatDuMoment(db, maintenant);

    const ligne = lireBilan(db, aujourdhui);
    let bilan = { date: aujourdhui, disponible: false, lu: false, lu_le: null, accroche: null, mots: null, avec_texte: false, source: null };
    let contenu = {};
    if (ligne) {
      try { contenu = JSON.parse(ligne.contenu); } catch { /* illisible */ }
      bilan = {
        date: aujourdhui,
        disponible: true,
        lu: !!ligne.lu_le,
        lu_le: ligne.lu_le ?? null,
        accroche: accroche(contenu),
        mots: nombreMots(contenu),
        // Sans texte de podcast (bilan lu dans Notion avant que le texte n'y soit) : pas de bouton « Écouter ».
        avec_texte: !!contenu.podcast?.texte,
        source: contenu.source ?? null,
      };
    }

    return {
      maintenant: iso(maintenant),
      salutation: salutation(maintenant),
      date_libelle: libelleDate(aujourdhui),
      statut_actuel: statut,
      bilan,
      // Relevé en direct (OpenWeather) s'il est récent, sinon la météo du bilan, du relevé du jour ou du texte Notion.
      meteo: ctx.app.meteoNotion.meteoEnCache(maintenant) ?? meteoDuJour(db, contenu, aujourdhui),
      prochains,
      aujourdhui: jours[0],
      demain: jours[1],
      apres_demain: jours[2],
      a_valider: compterAValider(db),
      taches_du_jour: tachesDuJour(db),
      projets_actifs: projetsActifs(db).map((p) => ({
        id: p.id, titre: p.titre, avancement: p.avancement, priorite: p.priorite, prochaine_action: p.prochaine_action,
      })),
      capture_planning: capturePlanning(aJour, aujourdhui),
      notes_en_attente: db.prepare('SELECT COUNT(*) AS n FROM notes WHERE lue_le IS NULL').get().n,
      installation_terminee: ctx.app.reglages.terminee(),
    };
  });

  // Relevé météo en direct pour l'accueil : appelé à l'ouverture de la page (relevé de moins de 5 min réutilisé). Jamais d'erreur HTTP.
  r.get('/api/meteo', async (ctx) => ({ meteo: await ctx.app.meteoNotion.meteoAccueil(ctx.maintenant()) }));

  r.get('/api/widget', (ctx) => {
    const maintenant = ctx.maintenant();
    const { db } = ctx;
    const { aujourdhui, statut, prochains } = etatDuMoment(db, maintenant);
    const ligne = lireBilan(db, aujourdhui);
    return {
      statut: statutCourt(statut),
      prochain: prochainCourt(prochains[0], maintenant),
      a_valider: compterAValider(db),
      bilan_lu: !!ligne?.lu_le,
      projets: projetsActifs(db).map((p) => ({ titre: p.titre, avancement: p.avancement })),
    };
  });
}
