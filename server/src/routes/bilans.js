// /api/bilans
import { estDate } from '../dates.js';
import { ErreurHttp, reponse } from '../router.js';
import { bilanSortie, dernierBilan, ingererBilan, lireBilan, listerBilans, marquerLu } from '../bilans.js';

function dateParam(v) {
  if (!estDate(v)) throw new ErreurHttp(400, 'date invalide (AAAA-MM-JJ attendu)');
  return v;
}

/** Options de bilanSortie : état de l'audio Azure quand le fichier n'existe pas encore, version avec musique. */
const etatAudioPour = (app, maintenant) => ({
  etatAudio: (bilan, date) => app.audio.etatAudio(bilan, date, maintenant),
  musique: (date) => app.musique.version(date),
});

export function enregistrer(r) {
  r.get('/api/bilans', ({ db }) => listerBilans(db));

  r.get('/api/bilans/dernier', ({ db, config, app, maintenant }) => {
    const l = dernierBilan(db);
    if (!l) throw new ErreurHttp(404, 'aucun bilan disponible');
    return bilanSortie(l, config.dossierDonnees, etatAudioPour(app, maintenant()));
  });

  // Récupère maintenant les bilans de la page Notion (mode « Lu dans Notion » seulement).
  r.post('/api/bilans/notion', async ({ app }) => {
    if (app.reglages.bilan().source !== 'notion') {
      throw new ErreurHttp(409, "Le bilan est rédigé par l'appli : choisis « Lu dans Notion » dans les réglages pour récupérer ceux de Notion.");
    }
    return app.bilanNotion.synchroniser();
  });

  r.get('/api/bilans/:date', ({ db, config, params, app, maintenant }) => {
    const l = lireBilan(db, dateParam(params.date));
    if (!l) throw new ErreurHttp(404, `aucun bilan pour le ${params.date}`);
    return bilanSortie(l, config.dossierDonnees, etatAudioPour(app, maintenant()));
  });

  r.post('/api/bilans/:date/lu', ({ db, params }) => {
    const luLe = marquerLu(db, dateParam(params.date));
    if (!luLe) throw new ErreurHttp(404, `aucun bilan pour le ${params.date}`);
    return { lu_le: luLe };
  });

  r.post('/api/bilans', ({ db, config, corps, app, maintenant }) => {
    const res = ingererBilan(db, config.dossierDonnees, corps);
    app.audio.demander(maintenant()).catch(() => {}); // audio du podcast en arrière-plan (si SPEECH_KEY)
    return reponse(200, { ok: true, date: res.date, validations_creees: res.validations_creees });
  }, { agents: true });
}
