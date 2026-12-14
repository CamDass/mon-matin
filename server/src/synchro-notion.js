// Synchronisation avec Notion (facultative : active si MONMATIN_NOTION_TOKEN est défini).
// - page « objectif » : chaque case à cocher devient une tâche de l'appli (origine « notion ») ;
//   cocher dans l'appli coche dans Notion (poussé tout de suite, sinon à la synchro suivante).
// - dans l'autre sens, tout ce qui est créé dans l'appli (tâches hors projet, projets et leurs tâches) est écrit dans cette
//   même page (envoi-notion.js) ; ces tâches deviennent liées (notion_id) et suivent ensuite les mêmes règles.
// - page « Emploi du temps » : horaires de travail, jours de repos et inconnus, vacances.
// Notion reste la source pour ces pages.
import { nouvelId, transaction } from './db.js';
import { iso, dateLocale, ajouterJours } from './dates.js';
import { analyserObjectifs, clientNotion, lireEmploiDuTemps } from './notion.js';
import { enregistrerTravail } from './planning.js';
import { COULEUR, envoyerNouveautes, exclusif, lireTexteCase, texteCase, texteProjet } from './envoi-notion.js';

/**
 * Pousse vers Notion ce qui a changé dans l'appli : cases cochées / décochées, texte et couleur des cases et titres de projets
 * de l'appli, blocs à archiver (tâches et projets supprimés). Une erreur laisse l'élément en attente pour la synchro suivante.
 */
export async function pousserTaches(db, client) {
  const erreurs = [];
  const essayer = async (libelle, fn, fin) => {
    try {
      await fn();
      fin();
    } catch (e) {
      if (e.statut === 404) fin();
      else erreurs.push(`${libelle} : ${e.message}`);
    }
  };
  for (const t of db.prepare('SELECT id, notion_id, fait FROM taches WHERE notion_id IS NOT NULL AND notion_a_pousser = 1').all()) {
    await essayer(`case « ${t.notion_id} »`, () => client.cocher(t.notion_id, !!t.fait),
      () => db.prepare('UPDATE taches SET notion_a_pousser = 0 WHERE id = ?').run(t.id));
  }
  for (const t of db.prepare("SELECT * FROM taches WHERE notion_id IS NOT NULL AND notion_a_maj = 1 AND origine <> 'notion'").all()) {
    await essayer(`case « ${t.notion_id} »`, () => client.majCase(t.notion_id, { titre: texteCase(t.titre, t.echeance), couleur: COULEUR[t.priorite] }),
      () => db.prepare('UPDATE taches SET notion_a_maj = 0 WHERE id = ? AND titre = ? AND priorite = ? AND echeance IS ?').run(t.id, t.titre, t.priorite, t.echeance));
  }
  for (const p of db.prepare('SELECT * FROM projets WHERE notion_id IS NOT NULL AND notion_a_maj = 1').all()) {
    await essayer(`projet « ${p.notion_id} »`, () => client.majTitre(p.notion_id, 'heading_3', { texte: texteProjet(p), couleur: COULEUR[p.priorite] }),
      () => db.prepare('UPDATE projets SET notion_a_maj = 0 WHERE id = ? AND titre = ? AND priorite = ? AND echeance IS ?').run(p.id, p.titre, p.priorite, p.echeance));
  }
  for (const a of db.prepare('SELECT notion_id FROM notion_a_archiver').all()) {
    await essayer(`bloc « ${a.notion_id} »`, () => client.archiver(a.notion_id, true),
      () => db.prepare('DELETE FROM notion_a_archiver WHERE notion_id = ?').run(a.notion_id));
  }
  return erreurs;
}

/** Applique la liste des cases Notion aux tâches de l'appli. `titresProjets` (ids des titres de projets présents sur la page) délie les projets dont le titre a disparu. → { creees, maj, supprimees } */
export function appliquerObjectifs(db, objectifs, quand = iso(), titresProjets = null) {
  const stats = { creees: 0, maj: 0, supprimees: 0 };
  transaction(db, () => {
    const aArchiver = new Set(db.prepare('SELECT notion_id FROM notion_a_archiver').all().map((l) => l.notion_id));
    const projets = new Map(db.prepare('SELECT id, notion_id FROM projets WHERE notion_id IS NOT NULL').all().map((p) => [p.notion_id, p.id]));
    if (titresProjets) {
      for (const [nid, id] of projets) {
        if (!titresProjets.has(nid)) { db.prepare('UPDATE projets SET notion_id = NULL WHERE id = ?').run(id); projets.delete(nid); }
      }
    }
    const existantes = new Map(db.prepare('SELECT * FROM taches WHERE notion_id IS NOT NULL').all().map((t) => [t.notion_id, t]));
    const vus = new Set();
    let ordre = (db.prepare('SELECT MAX(ordre) AS m FROM taches').get().m ?? 0) + 1;
    for (const o of objectifs) {
      if (aArchiver.has(o.notion_id)) continue;
      vus.add(o.notion_id);
      const t = existantes.get(o.notion_id);
      if (!t) {
        db.prepare(`INSERT INTO taches (id, titre, priorite, fait, fait_le, projet_id, origine, cree_le, ordre, notion_id)
          VALUES (?, ?, ?, ?, ?, ?, 'notion', ?, ?, ?)`)
          .run(nouvelId('tch'), o.titre, o.priorite, o.fait ? 1 : 0, o.fait ? quand : null, projets.get(o.parent_notion_id) ?? null, quand, ordre++, o.notion_id);
        stats.creees++;
        continue;
      }
      // Une coche faite dans l'appli et pas encore poussée l'emporte sur Notion ; de même une modification de titre, priorité ou échéance.
      const fait = t.notion_a_pousser ? t.fait : (o.fait ? 1 : 0);
      let { titre, priorite, echeance } = t;
      if (!t.notion_a_maj) {
        priorite = o.priorite;
        if (t.origine === 'notion') titre = o.titre;
        else ({ titre, echeance } = lireTexteCase(o.titre)); // case écrite par l'appli : « Titre — avant le … »
      }
      if (t.titre !== titre || t.priorite !== priorite || t.fait !== fait || (t.echeance ?? null) !== (echeance ?? null)) {
        const faitLe = fait ? (t.fait_le ?? quand) : null;
        db.prepare('UPDATE taches SET titre = ?, priorite = ?, fait = ?, fait_le = ?, echeance = ? WHERE id = ?').run(titre, priorite, fait, faitLe, echeance ?? null, t.id);
        stats.maj++;
      }
    }
    for (const [nid, t] of existantes) {
      if (!vus.has(nid) && !aArchiver.has(nid)) {
        db.prepare('DELETE FROM taches WHERE id = ?').run(t.id);
        stats.supprimees++;
      }
    }
  });
  return stats;
}

/** Applique l'emploi du temps lu dans Notion (travail + vacances). */
export function appliquerEmploiDuTemps(db, edt, maintenant = new Date()) {
  // On ne réécrit pas le passé lointain : seulement à partir d'il y a 14 jours.
  const depuis = ajouterJours(dateLocale(maintenant), -14);
  const garde = (d) => d >= depuis;
  enregistrerTravail(db, {
    plages: edt.plages.filter((p) => garde(p.date)),
    repos: edt.repos.filter(garde),
    inconnus: edt.inconnus.filter(garde),
    aJour: edt.a_jour_jusqu_au,
  });
  transaction(db, () => {
    db.prepare("DELETE FROM vacances WHERE id LIKE 'vac_notion_%'").run();
    const ins = db.prepare('INSERT INTO vacances (id, debut, fin, libelle) VALUES (?, ?, ?, ?)');
    edt.vacances.forEach((v, i) => ins.run(`vac_notion_${i + 1}`, v.debut, v.fin, v.libelle));
  });
}

/**
 * Envoi immédiat (en arrière-plan côté appli) : pousse coches, mises à jour et archivages, puis envoie les tâches et projets pas encore liés.
 * `notion` = { jeton, objectifs }. → liste d'erreurs. Ne lève jamais.
 */
export async function envoyerVersNotion(db, notion, options = {}) {
  if (!notion?.jeton) return [];
  const client = options.client ?? clientNotion(notion.jeton, options);
  return exclusif(db, async () => {
    const erreurs = await pousserTaches(db, client);
    if (notion.objectifs) erreurs.push(...(await envoyerNouveautes(db, client, notion.objectifs, { delaiMs: options.delaiMs ?? (options.fetch ? 0 : 340) })).erreurs);
    return erreurs;
  }).catch((e) => [`envoi : ${e.message}`]);
}

/**
 * Synchro complète. `config.notion` = { jeton, objectifs, emploiDuTemps } (identifiants de pages).
 * → { ok, objectifs?, envoi?, emploi_du_temps?, erreurs[] }. Ne lève jamais.
 * Envoi, lecture et application de la page Objectifs se font sous le même verrou : une case que l'appli vient d'écrire n'est jamais prise pour une nouvelle tâche.
 */
export async function synchroniserNotion(db, notion, options = {}) {
  const res = { ok: true, erreurs: [], le: iso(options.maintenant ?? new Date()) };
  if (!notion?.jeton) return { ...res, ok: false, erreurs: ['Notion non configuré (MONMATIN_NOTION_TOKEN)'] };
  const client = options.client ?? clientNotion(notion.jeton, options);
  await exclusif(db, async () => {
    res.erreurs.push(...await pousserTaches(db, client));
    if (!notion.objectifs) return;
    let bloquer = false;
    try {
      const envoi = await envoyerNouveautes(db, client, notion.objectifs, { delaiMs: options.delaiMs ?? (options.fetch ? 0 : 340) });
      res.erreurs.push(...envoi.erreurs);
      if (envoi.taches || envoi.projets || envoi.reprises) res.envoi = { taches: envoi.taches, projets: envoi.projets, reprises: envoi.reprises };
      bloquer = envoi.bloquer;
    } catch (e) {
      res.erreurs.push(`envoi : ${e.message}`);
    }
    if (bloquer) return;
    try {
      const { cases, projets } = analyserObjectifs(await client.blocs(notion.objectifs));
      res.objectifs = { cases: cases.length, ...appliquerObjectifs(db, cases, iso(), new Set(projets.map((p) => p.notion_id))) };
    } catch (e) {
      res.erreurs.push(`objectifs : ${e.message}`);
    }
  }).catch((e) => res.erreurs.push(`notion : ${e.message}`));
  if (notion.emploiDuTemps) {
    try {
      const edt = lireEmploiDuTemps(await client.blocs(notion.emploiDuTemps), { anneeParDefaut: (options.maintenant ?? new Date()).getFullYear() });
      appliquerEmploiDuTemps(db, edt, options.maintenant);
      res.emploi_du_temps = {
        a_jour_jusqu_au: edt.a_jour_jusqu_au, plages: edt.plages.length, repos: edt.repos.length,
        inconnus: edt.inconnus.length, vacances: edt.vacances.length,
      };
      res.erreurs.push(...edt.erreurs.map((e) => `emploi du temps : ${e}`));
    } catch (e) {
      res.erreurs.push(`emploi du temps : ${e.message}`);
    }
  }
  res.ok = res.erreurs.length === 0;
  return res;
}
