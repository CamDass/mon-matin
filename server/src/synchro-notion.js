// Synchronisation avec Notion (facultative : active si MONMATIN_NOTION_TOKEN est défini).
// - page « objectif » : chaque case à cocher devient une tâche de l'appli (origine « notion ») ;
//   cocher dans l'appli coche dans Notion (poussé tout de suite, sinon à la synchro suivante).
// - page « Emploi du temps » : horaires de travail, jours de repos et inconnus, vacances.
// Notion reste la source pour ces deux pages ; les tâches créées dans l'appli restent dans l'appli.
import { nouvelId, transaction } from './db.js';
import { iso, dateLocale, ajouterJours } from './dates.js';
import { clientNotion, lireEmploiDuTemps, lireObjectifs } from './notion.js';
import { enregistrerTravail } from './planning.js';

/** Pousse vers Notion les cases cochées / décochées dans l'appli et pas encore envoyées. */
export async function pousserTaches(db, client) {
  const enAttente = db.prepare('SELECT id, notion_id, fait FROM taches WHERE notion_id IS NOT NULL AND notion_a_pousser = 1').all();
  const erreurs = [];
  for (const t of enAttente) {
    try {
      await client.cocher(t.notion_id, !!t.fait);
      db.prepare('UPDATE taches SET notion_a_pousser = 0 WHERE id = ?').run(t.id);
    } catch (e) {
      if (e.statut === 404) db.prepare('UPDATE taches SET notion_a_pousser = 0 WHERE id = ?').run(t.id);
      else erreurs.push(`case « ${t.notion_id} » : ${e.message}`);
    }
  }
  return erreurs;
}

/** Applique la liste des cases Notion aux tâches de l'appli. → { creees, maj, supprimees } */
export function appliquerObjectifs(db, objectifs, quand = iso()) {
  const stats = { creees: 0, maj: 0, supprimees: 0 };
  transaction(db, () => {
    const existantes = new Map(db.prepare('SELECT * FROM taches WHERE notion_id IS NOT NULL').all().map((t) => [t.notion_id, t]));
    const vus = new Set();
    let ordre = (db.prepare('SELECT MAX(ordre) AS m FROM taches').get().m ?? 0) + 1;
    for (const o of objectifs) {
      vus.add(o.notion_id);
      const t = existantes.get(o.notion_id);
      if (!t) {
        db.prepare(`INSERT INTO taches (id, titre, priorite, fait, fait_le, origine, cree_le, ordre, notion_id)
          VALUES (?, ?, ?, ?, ?, 'notion', ?, ?, ?)`)
          .run(nouvelId('tch'), o.titre, o.priorite, o.fait ? 1 : 0, o.fait ? quand : null, quand, ordre++, o.notion_id);
        stats.creees++;
        continue;
      }
      // Une coche faite dans l'appli et pas encore poussée l'emporte sur Notion.
      const fait = t.notion_a_pousser ? t.fait : (o.fait ? 1 : 0);
      if (t.titre !== o.titre || t.priorite !== o.priorite || t.fait !== fait) {
        const faitLe = fait ? (t.fait_le ?? quand) : null;
        db.prepare('UPDATE taches SET titre = ?, priorite = ?, fait = ?, fait_le = ? WHERE id = ?').run(o.titre, o.priorite, fait, faitLe, t.id);
        stats.maj++;
      }
    }
    for (const [nid, t] of existantes) {
      if (!vus.has(nid)) {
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
 * Synchro complète. `config.notion` = { jeton, objectifs, emploiDuTemps } (identifiants de pages).
 * → { ok, objectifs?, emploi_du_temps?, erreurs[] }. Ne lève jamais.
 */
export async function synchroniserNotion(db, notion, options = {}) {
  const res = { ok: true, erreurs: [], le: iso(options.maintenant ?? new Date()) };
  if (!notion?.jeton) return { ...res, ok: false, erreurs: ['Notion non configuré (MONMATIN_NOTION_TOKEN)'] };
  const client = options.client ?? clientNotion(notion.jeton, options);
  res.erreurs.push(...await pousserTaches(db, client));
  if (notion.objectifs) {
    try {
      const objectifs = lireObjectifs(await client.blocs(notion.objectifs));
      res.objectifs = { cases: objectifs.length, ...appliquerObjectifs(db, objectifs) };
    } catch (e) {
      res.erreurs.push(`objectifs : ${e.message}`);
    }
  }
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
