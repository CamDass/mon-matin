// Mise en place des pages Notion (deploy/notion-init.mjs) : retrouver, créer, et relire ce qui a été créé.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clientNotion, lireEmploiDuTemps, lireObjectifs } from '../src/notion.js';
import { normaliser, preparerPagesNotion } from '../src/notion-pages.js';
import { PARENT, fauxNotion, uuid } from './faux-notion.js';

const MAINTENANT = new Date('2026-12-04T09:00:00+01:00'); // vendredi

test('normaliser : accents, casse, ponctuation', () => {
  assert.equal(normaliser('  Mémoire de KRON !'), 'memoire de kron');
  assert.equal(normaliser("S'en rappeler"), 's en rappeler');
});

test('ancien titre « Mémoire de Kron » : page reprise à la reprise', async () => {
  const faux = fauxNotion([{ id: PARENT, titre: 'Mon matin' }, { id: uuid(7), titre: 'Mémoire de Kron', parent: PARENT }]);
  const client = clientNotion('jeton', { fetch: faux.fetch });
  const r = await preparerPagesNotion({ client, parent: PARENT, maintenant: MAINTENANT });
  assert.equal(r.pages.memoire.etat, 'trouvee');
  assert.equal(r.pages.memoire.id, uuid(7));
});

test('création des trois pages sous la page parente, au format relu par l\'appli', async () => {
  const faux = fauxNotion([{ id: PARENT, titre: 'Mon matin' }]);
  const client = clientNotion('jeton', { fetch: faux.fetch });
  const r = await preparerPagesNotion({ client, parent: `https://www.notion.so/Mon-matin-${PARENT.replace(/-/g, '')}`, maintenant: MAINTENANT });
  assert.deepEqual(r.erreurs, []);
  assert.equal(r.parent, PARENT);
  assert.deepEqual(Object.values(r.pages).map((p) => p.etat), ['creee', 'creee', 'creee']);
  assert.deepEqual(Object.values(r.pages).map((p) => p.titre), ['Objectifs', 'Emploi du temps', 'Mémoire']);

  // Objectifs : aucune tâche au départ ; des cases ajoutées sous chaque section prennent la bonne priorité.
  const obj = faux.pages.get(r.pages.objectifs.id);
  assert.deepEqual(lireObjectifs(obj.blocs), []);
  const caseA = (t) => ({ id: `c-${t}`, type: 'to_do', to_do: { rich_text: [{ type: 'text', text: { content: t } }], checked: false } });
  const apres = (titre) => obj.blocs.findIndex((b) => b.type === 'heading_2' && b.heading_2.rich_text[0].text.content === titre) + 2; // titre + aide
  const blocs = [...obj.blocs];
  blocs.splice(apres("S'en rappeler"), 0, caseA('Vlog'));
  blocs.splice(apres('Important'), 0, caseA('Lettre de motivation'));
  blocs.splice(apres('Critique'), 0, caseA('Rendu du dossier'));
  assert.deepEqual(lireObjectifs(blocs).map((o) => [o.titre, o.priorite]), [
    ['Rendu du dossier', 'critique'], ['Lettre de motivation', 'important'], ['Vlog', 'rappel'],
  ]);

  // Emploi du temps : semaine du lundi 30 novembre au dimanche 6 décembre, tout « inconnu », sans erreur.
  const edt = lireEmploiDuTemps(faux.pages.get(r.pages.emploiDuTemps.id).blocs, { anneeParDefaut: 2026 });
  assert.deepEqual(edt.erreurs, []);
  assert.equal(edt.a_jour_jusqu_au, '2026-12-06');
  assert.deepEqual(edt.inconnus, ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
  assert.deepEqual([edt.plages, edt.repos, edt.vacances], [[], [], []]);
});

test('relance : rien n\'est recréé ; pages du même nom reprises ; page configurée vérifiée', async () => {
  const faux = fauxNotion([
    { id: PARENT, titre: 'Mon matin' },
    { id: uuid(1), titre: 'objectif', parent: PARENT },
    { id: uuid(2), titre: 'Planning perso', parent: PARENT },
  ]);
  const client = clientNotion('jeton', { fetch: faux.fetch });
  const r1 = await preparerPagesNotion({ client, parent: PARENT, existants: { emploiDuTemps: uuid(2) }, maintenant: MAINTENANT });
  assert.deepEqual(r1.erreurs, []);
  assert.equal(r1.pages.objectifs.etat, 'trouvee');
  assert.equal(r1.pages.objectifs.id, uuid(1));
  assert.equal(r1.pages.emploiDuTemps.etat, 'configuree');
  assert.equal(r1.pages.memoire.etat, 'creee');
  const creations = faux.appels.filter((a) => a === 'POST /pages').length;
  assert.equal(creations, 1);

  const r2 = await preparerPagesNotion({ client, parent: PARENT, existants: { emploiDuTemps: uuid(2) }, maintenant: MAINTENANT });
  assert.equal(r2.pages.memoire.etat, 'trouvee');
  assert.equal(faux.appels.filter((a) => a === 'POST /pages').length, creations);
});

test('page configurée mais non partagée : erreur claire, pas de doublon créé', async () => {
  const faux = fauxNotion([{ id: PARENT, titre: 'Mon matin' }]);
  const client = clientNotion('jeton', { fetch: faux.fetch });
  const r = await preparerPagesNotion({ client, parent: PARENT, existants: { objectifs: uuid(9) }, maintenant: MAINTENANT });
  assert.equal(r.pages.objectifs, null);
  assert.match(r.erreurs[0], /pas partagée avec l'intégration/);
  assert.equal(faux.appels.filter((a) => a === 'POST /pages').length, 2);
});

test('sans page parente : reprend les pages du même nom, sinon explique quoi faire', async () => {
  const faux = fauxNotion([{ id: uuid(3), titre: 'Emploi du temps' }]);
  const client = clientNotion('jeton', { fetch: faux.fetch });
  const r = await preparerPagesNotion({ client, maintenant: MAINTENANT });
  assert.equal(r.pages.emploiDuTemps.etat, 'trouvee');
  assert.equal(r.pages.objectifs, undefined);
  assert.match(r.erreurs[0], /--parent/);
  assert.equal(faux.appels.filter((a) => a === 'POST /pages').length, 0);

  const vide = fauxNotion([]);
  const r2 = await preparerPagesNotion({ client: clientNotion('jeton', { fetch: vide.fetch }), maintenant: MAINTENANT });
  assert.match(r2.erreurs[0], /ne voit aucune page/);

  // Choix interactif du parent (simulé).
  const r3 = await preparerPagesNotion({ client, maintenant: MAINTENANT, choisirParent: async (liste) => liste[0].id });
  assert.deepEqual(r3.erreurs, []);
  assert.equal(r3.pages.objectifs.etat, 'creee');
});
