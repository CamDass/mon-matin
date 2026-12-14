// /api/notifications : réglages, appareils abonnés, notification d'essai.
import { ErreurHttp } from '../router.js';
import * as v from '../valider.js';

/**
 * Un autre site ne peut pas envoyer de JSON sans pré-requête (refusée) : exiger ce type l'empêche
 * d'abonner son propre appareil à tes notifications.
 */
function exigerJson(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new ErreurHttp(415, 'Corps JSON attendu.');
}

export function enregistrer(r) {
  r.get('/api/notifications', ({ app }) => app.notifications.etat());

  r.put('/api/notifications', ({ app, corps }) => {
    app.notifications.ecrireReglages(v.objet(corps));
    return app.notifications.etat();
  });

  r.post('/api/notifications/abonnement', ({ app, corps, req, maintenant }) => {
    exigerJson(req);
    const id = app.notifications.abonner(v.objet(corps), {
      agent: req.headers['user-agent'], origine: req.headers.origin, maintenant: maintenant(),
    });
    return { ...app.notifications.etat(), id };
  });

  r.delete('/api/notifications/appareils/:id', ({ app, params }) => {
    app.notifications.retirer(params.id);
    return app.notifications.etat();
  });

  r.post('/api/notifications/essai', async ({ app, corps, req }) => {
    exigerJson(req);
    const resultat = await app.notifications.essai(v.texte(v.objet(corps).id, 'id', { max: 64 }) ?? null);
    return { ...app.notifications.etat(), ...resultat };
  });
}
