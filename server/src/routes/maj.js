// Mise à jour de l'appli depuis Réglages (voir ../maj.js).
import { reponse } from '../router.js';

export function enregistrer(r) {
  r.get('/api/maj', ({ app }) => app.maj.lire());
  r.post('/api/maj', async ({ app }) => reponse(202, await app.maj.lancer()));
}
