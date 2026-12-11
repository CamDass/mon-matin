// Assistant des notes : arbre de décision (routeur → choix → paramètres) avec un faux Claude qui répond selon la ligne
// « NIVEAU: … » du prompt, et un faux Notion en mémoire. Horloge fixée au lundi 7 décembre 2026 ; données fictives.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { demarrerApp } from './aide.js';
import { bloc, fauxNotion, uuid } from './faux-notion.js';
import { extraireJson, lireReponse } from '../src/assistant/index.js';
import { construireCalendrier, semaineIso } from '../src/assistant/calendrier.js';
import { chaine, liste, nombre, objet, valider } from '../src/assistant/schema.js';
import { fournisseurAgenda } from '../src/agenda-ecriture.js';

const HORLOGE = () => new Date('2026-12-07T09:12:00+01:00');
const JETON_CLAUDE = 'sk-ant-oat01-jeton-de-test-fictif';
const PAGE_OBJECTIFS = uuid(1);
const JETON_NOTION = 'secret_notion_fictif_0123456789';

let t; // appli sans Notion
let dossier;
const reponses = () => path.join(dossier, 'reponses.json');

before(async () => {
  dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-matin-assistant-'));
  process.env.FAUX_CLAUDE_REPONSES = reponses();
  process.env.FAUX_CLAUDE_TRACE = dossier;
  t = await demarrerApp({ delaiAssistantMs: 4000, horlogeAssistant: HORLOGE });
  await t.post('/api/installation/claude/jeton', { jeton: JETON_CLAUDE });
});
after(async () => {
  for (const k of ['FAUX_CLAUDE_REPONSES', 'FAUX_CLAUDE_TRACE', 'FAUX_CLAUDE_ATTENTE_MS']) delete process.env[k];
  await t.fermer();
  fs.rmSync(dossier, { recursive: true, force: true });
});
beforeEach(() => {
  for (const f of fs.readdirSync(dossier)) if (/\.n$|^appels\.jsonl$/.test(f)) fs.rmSync(path.join(dossier, f));
});

const appels = () => (fs.existsSync(path.join(dossier, 'appels.jsonl'))
  ? fs.readFileSync(path.join(dossier, 'appels.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const niveauxAppeles = () => appels().map((a) => a.niveau);

/** Envoie une note à `app`, laisse le faux Claude répondre selon `table` { niveau: réponse }, renvoie { note, etat }. */
async function confier(app, texte, table) {
  fs.writeFileSync(reponses(), JSON.stringify(table));
  const r = await app.post('/api/notes', { texte });
  assert.equal(r.statut, 201);
  assert.deepEqual(r.corps.assistant, { etat: 'en_cours' });
  await app.app.assistantNote.inactif();
  const e = await app.get(`/api/notes/${r.corps.id}/assistant`);
  assert.equal(e.statut, 200);
  return { note: r.corps, etat: e.corps };
}

const demande = (domaine, texte) => ({ domaine, texte });
const choix = (operation, cibles = [], certitude = 0.9, extra = {}) => ({ operation, cibles, certitude, ...extra });
const tache = (id) => t.db.prepare('SELECT * FROM taches WHERE id = ?').get(id);
const evenement = (id) => t.db.prepare('SELECT * FROM evenements WHERE id = ?').get(id);
const nouvelEvenement = (o) => fournisseurAgenda(t.db).creer({ date: '2026-12-10', debut: '14:00', fin: '15:00', ...o });

// ------------------------------------------------------------------ Briques

test('schéma : valide, nettoie les champs inconnus, refuse les valeurs hors cadre', () => {
  const s = objet({ op: chaine({ valeurs: ['a', 'b'] }), c: nombre({ min: 0, max: 1 }), l: liste(chaine(), { max: 2 }) }, ['op', 'c']);
  assert.deepEqual(valider({ op: 'a', c: 0.5, l: ['x'], intrus: 1 }, s), { op: 'a', c: 0.5, l: ['x'] });
  assert.throws(() => valider({ op: 'z', c: 0.5 }, s), /valeur attendue/);
  assert.throws(() => valider({ op: 'a', c: 3 }, s), /entre/);
  assert.throws(() => valider({ op: 'a' }, s), /obligatoire/);
  assert.throws(() => valider({ op: 'a', c: 1, l: ['x', 'y', 'z'] }, s), /au plus/);
});

test('calendrier : 61 jours, repères, semaine ISO calculée par le code', () => {
  const c = construireCalendrier('2026-12-07');
  assert.equal(c.length, 61);
  assert.deepEqual(c[0], { date: '2026-12-07', jour: 'lundi', repere: "aujourd'hui", semaine: 50 });
  assert.equal(c[3].jour, 'jeudi');
  assert.equal(c[1].repere, 'demain');
  assert.equal(c[60].date, '2027-02-05');
  assert.equal(semaineIso('2026-12-31'), 53);
  assert.equal(semaineIso('2027-01-01'), 53);
  assert.equal(semaineIso('2027-01-04'), 1);
});

test('lecture de la réponse : clôture ```json et texte autour', () => {
  assert.deepEqual(extraireJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(lireReponse(JSON.stringify({ type: 'result', is_error: false, result: 'Voilà :\n```json\n{"a":2}\n```' })), { a: 2 });
  assert.throws(() => lireReponse('pas du json'));
});

// ------------------------------------------------------------------ Arbre de décision

test('note à 2 demandes (événement + tâche) : 2 actions, Haiku sans outil, fin par défaut 1 h', async () => {
  const { etat } = await confier(t, 'Réunion équipe jeudi à 14h et appeler le dentiste', {
    routeur: { demandes: [demande('agenda', 'Créer une réunion d’équipe jeudi à 14h'), demande('taches', 'Appeler le dentiste, pour vendredi')] },
    'choix-agenda': choix('creer'),
    'choix-taches': choix('creer'),
    'params-agenda': { titre: 'Réunion équipe', date: '2026-12-10', debut: '14:00' },
    'params-taches': { titre: 'Appeler le dentiste', priorite: 'critique', echeance: '2026-12-11' },
  });
  assert.equal(etat.etat, 'fait');
  assert.deepEqual(etat.demandes.map((d) => d.domaine), ['agenda', 'taches']);
  assert.deepEqual(etat.actions.map((a) => [a.domaine, a.libelle]), [
    ['agenda', 'Événement ajouté : Réunion équipe → jeu. 10 déc. 14 h'],
    ['taches', 'Tâche ajoutée : Appeler le dentiste'],
  ]);
  assert.deepEqual(etat.ignorees, []);
  assert.equal(etat.peut_annuler, true);
  const e = t.db.prepare("SELECT * FROM evenements WHERE titre = 'Réunion équipe'").get();
  assert.deepEqual([e.source, e.date, e.debut, e.fin], ['manuel', '2026-12-10', '14:00', '15:00']);
  const c = t.db.prepare("SELECT * FROM taches WHERE titre = 'Appeler le dentiste'").get();
  assert.deepEqual([c.priorite, c.echeance, c.origine], ['critique', '2026-12-11', 'agents']);

  const tous = appels();
  assert.deepEqual([...new Set(tous.map((a) => a.niveau))].sort(), ['choix-agenda', 'choix-taches', 'params-agenda', 'params-taches', 'routeur']);
  for (const a of tous) {
    assert.equal(a.args[a.args.indexOf('--model') + 1], 'haiku');
    assert.equal(a.args[a.args.indexOf('--tools') + 1], '');
    assert.equal(a.args[a.args.indexOf('--max-turns') + 1], '1');
    assert.ok(a.prompt.startsWith(`NIVEAU: ${a.niveau}\n`));
    assert.match(a.prompt, /donnée/);
  }
  assert.match(tous.find((a) => a.niveau === 'routeur').prompt, /<note>\nRéunion équipe jeudi/);
  // Le niveau 2 reçoit la table du calendrier (le modèle ne calcule aucune date).
  assert.match(tous.find((a) => a.niveau === 'params-agenda').prompt, /2026-12-10 \| jeudi \| - \| semaine 50/);
});

test('déplacer un événement : date prise dans la table, seuls les enregistrements visés au niveau 2 ; annulation', async () => {
  const cible = await nouvelEvenement({ titre: 'Point projet' });
  const autre = await nouvelEvenement({ titre: 'Autre rendez-vous', date: '2026-12-12' });
  const { note, etat } = await confier(t, 'Décale le point projet à vendredi 15h30', {
    routeur: { demandes: [demande('agenda', 'Déplacer le point projet de jeudi à vendredi 15h30')] },
    'choix-agenda': choix('deplacer', [cible.id], 0.95),
    'params-agenda': { date: '2026-12-11', debut: '15:30' },
  });
  assert.equal(etat.actions[0].libelle, 'Événement déplacé : Point projet → ven. 11 déc. 15 h 30');
  assert.deepEqual([evenement(cible.id).date, evenement(cible.id).debut, evenement(cible.id).fin], ['2026-12-11', '15:30', '16:30']);
  const niveau1 = appels().find((a) => a.niveau === 'choix-agenda').prompt;
  assert.ok(niveau1.includes(cible.id) && niveau1.includes(autre.id));
  const niveau2 = appels().find((a) => a.niveau === 'params-agenda').prompt;
  assert.ok(niveau2.includes(cible.id) && !niveau2.includes(autre.id), 'le niveau 2 ne voit que la cible');

  const r = await t.post(`/api/notes/${note.id}/annuler`, {});
  assert.equal(r.statut, 200);
  assert.deepEqual([evenement(cible.id).date, evenement(cible.id).debut, evenement(cible.id).fin], ['2026-12-10', '14:00', '15:00']);
  assert.equal((await t.post(`/api/notes/${note.id}/annuler`, {})).statut, 409, 'annulation une seule fois');
});

test('certitude 0,5 : rien n’est fait, « pas sûr » avec la phrase', async () => {
  const a = await nouvelEvenement({ titre: 'Réunion A', date: '2026-12-10' });
  const b = await nouvelEvenement({ titre: 'Réunion B', date: '2026-12-10', debut: '16:00', fin: '17:00' });
  const { etat } = await confier(t, 'Supprime la réunion de jeudi', {
    routeur: { demandes: [demande('agenda', 'Supprimer la réunion de jeudi')] },
    'choix-agenda': choix('supprimer', [a.id], 0.5, { phrase: 'Il y a deux réunions jeudi.' }),
  });
  assert.equal(etat.etat, 'fait');
  assert.deepEqual(etat.actions, []);
  assert.deepEqual(etat.ignorees, [{ type: 'supprimer_evenement', domaine: 'agenda', raison: 'pas sûr' }]);
  assert.equal(etat.phrase, 'Il y a deux réunions jeudi.');
  assert.ok(evenement(a.id) && evenement(b.id));
  assert.ok(!niveauxAppeles().includes('params-agenda'));
});

test('événement d’un agenda externe (ICS) visé : refusé, intact', async () => {
  t.db.prepare("INSERT INTO evenements (id, titre, date, debut, fin, source, flux, uid) VALUES ('evt_ics00001', 'Concert fictif', '2026-12-09', '20:00', '22:00', 'ics', 'flux1', 'u1')").run();
  const { etat } = await confier(t, 'Supprime le concert', {
    routeur: { demandes: [demande('agenda', 'Supprimer le concert de mercredi')] },
    'choix-agenda': choix('supprimer', ['evt_ics00001']),
  });
  assert.equal(etat.actions.length, 0);
  assert.match(etat.ignorees[0].raison, /agenda externe/);
  assert.ok(evenement('evt_ics00001'));
  assert.match(appels().find((a) => a.niveau === 'choix-agenda').prompt, /"modifiable":"non"/);
});

test('suppression de 4 cibles : refusée en bloc ; id inconnu : signalé', async () => {
  const ids = ['lot0001', 'lot0002', 'lot0003', 'lot0004'].map((id, i) => {
    t.db.prepare("INSERT INTO taches (id, titre, priorite, origine, cree_le) VALUES (?, ?, 'rappel', 'appli', '2026-12-01T08:00:00+01:00')").run(`tch_${id}`, `Tâche du lot ${i + 1}`);
    return `tch_${id}`;
  });
  const { etat } = await confier(t, 'Supprime tout le lot', {
    routeur: { demandes: [demande('taches', 'Supprimer les quatre tâches du lot')] },
    'choix-taches': choix('supprimer', ids),
  });
  assert.equal(etat.actions.length, 0);
  assert.match(etat.ignorees[0].raison, /trop de suppressions/);
  for (const id of ids) assert.ok(tache(id));

  const inconnu = await confier(t, 'Termine la tâche fantôme', {
    routeur: { demandes: [demande('taches', 'Terminer la tâche fantôme')] },
    'choix-taches': choix('terminer', ['tch_inventee']),
  });
  assert.match(inconnu.etat.ignorees[0].raison, /id inconnu/);
});

test('note de mémoire : aucune action, un seul appel', async () => {
  const { etat } = await confier(t, 'J’étais en retard ce matin', { routeur: { demandes: [demande('memoire', 'Il était en retard ce matin')] } });
  assert.equal(etat.etat, 'fait');
  assert.deepEqual(etat.actions, []);
  assert.equal(etat.peut_annuler, false);
  assert.deepEqual(niveauxAppeles(), ['routeur']);
});

test('niveau 1 non JSON : cette demande échoue, les autres continuent', async () => {
  const { etat } = await confier(t, 'Réunion vendredi et acheter du pain', {
    routeur: { demandes: [demande('agenda', 'Réunion vendredi'), demande('taches', 'Acheter du pain')] },
    'choix-agenda': 'Désolé, je ne peux pas répondre en JSON.',
    'choix-taches': choix('creer'),
    'params-taches': { titre: 'Acheter du pain', priorite: 'rappel' },
  });
  assert.equal(etat.etat, 'fait');
  assert.deepEqual(etat.actions.map((a) => a.libelle), ['Tâche ajoutée : Acheter du pain']);
  assert.equal(etat.ignorees.length, 1);
  assert.equal(etat.ignorees[0].domaine, 'agenda');
  assert.match(etat.ignorees[0].raison, /demande non traitée/);

  // Une seule demande et elle échoue : la note passe en erreur, elle reste gardée pour le bilan.
  const seule = await confier(t, 'Quelque chose', {
    routeur: { demandes: [demande('taches', 'Quelque chose')] },
    'choix-taches': 'Désolé, je ne peux pas.',
  });
  assert.equal(seule.etat.etat, 'erreur');
  assert.match(seule.etat.erreur, /JSON/);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM notes WHERE id = ?').get(seule.note.id).n, 1);
});

test('routeur non JSON ou schéma invalide : état erreur', async () => {
  const a = await confier(t, 'Une note', { routeur: 'pas de JSON ici' });
  assert.equal(a.etat.etat, 'erreur');
  const b = await confier(t, 'Une autre note', { routeur: { demandes: [{ domaine: 'cuisine', texte: 'x' }] } });
  assert.equal(b.etat.etat, 'erreur');
  assert.match(b.etat.erreur, /invalide/);
});

test('niveau 2 : date hors table ou invalide refusée ; champs null ignorés', async () => {
  const hors = await confier(t, 'Dîner en mars', {
    routeur: { demandes: [demande('agenda', 'Dîner le 1er mars')] },
    'choix-agenda': choix('creer'),
    'params-agenda': { titre: 'Dîner', date: '2027-03-01' },
  });
  assert.equal(hors.etat.actions.length, 0);
  assert.match(hors.etat.ignorees[0].raison, /hors du calendrier/);
  const invalide = await confier(t, 'Dîner le 31 février', {
    routeur: { demandes: [demande('agenda', 'Dîner')] },
    'choix-agenda': choix('creer'),
    'params-agenda': { titre: 'Dîner', date: '2026-02-31' },
  });
  assert.match(invalide.etat.ignorees[0].raison, /paramètres illisibles/);
  const nuls = await confier(t, 'Idée', {
    routeur: { demandes: [demande('taches', 'Ranger le bureau')] },
    'choix-taches': choix('creer'),
    'params-taches': { titre: 'Ranger le bureau', priorite: null, echeance: null, projet_id: null },
  });
  assert.equal(nuls.etat.actions.length, 1);
  assert.equal(t.db.prepare("SELECT priorite FROM taches WHERE titre = 'Ranger le bureau'").get().priorite, 'important');
});

test('tâches locales : terminer, modifier, supprimer puis annuler toute la note', async () => {
  const projet = (await t.post('/api/projets', { titre: 'Projet fictif' })).corps;
  const a = (await t.post('/api/taches', { titre: 'Rendre le dossier test', projet_id: projet.id })).corps;
  const b = (await t.post('/api/taches', { titre: 'Trier les photos', echeance: '2026-12-20' })).corps;
  const c = (await t.post('/api/taches', { titre: 'Vieux brouillon' })).corps;
  const { note, etat } = await confier(t, 'Dossier rendu, photos en critique pour lundi, laisse tomber le brouillon', {
    routeur: { demandes: [demande('taches', 'Terminer le dossier'), demande('taches', 'Photos en critique pour lundi'), demande('taches', 'Supprimer le brouillon')] },
    // Appels parallèles d'un même niveau : le faux choisit la réponse d'après le texte de la demande.
    'choix-taches': [
      { si: '<demande>\nTerminer le dossier', reponse: choix('terminer', [a.id]) },
      { si: '<demande>\nPhotos en critique', reponse: choix('modifier', [b.id]) },
      { si: '<demande>\nSupprimer le brouillon', reponse: choix('supprimer', [c.id]) },
    ],
    'params-taches': { priorite: 'critique', echeance: '2026-12-14' },
  });
  assert.equal(etat.etat, 'fait');
  assert.equal(etat.actions.length, 3);
  const types = etat.actions.map((x) => x.type).sort();
  assert.deepEqual(types, ['modifier_tache', 'supprimer_tache', 'terminer_tache']);
  assert.equal(tache(a.id).fait, 1);
  assert.equal(tache(c.id), undefined);
  const r = await t.post(`/api/notes/${note.id}/annuler`, {});
  assert.equal(r.statut, 200);
  assert.equal(tache(a.id).fait, 0);
  assert.equal(tache(c.id).titre, 'Vieux brouillon');
  assert.equal(tache(b.id).priorite, 'important');
  assert.equal(tache(b.id).echeance, '2026-12-20');
});

test('vacances : ajouter puis supprimer ; vacances de Notion protégées', async () => {
  const ajout = await confier(t, 'Je suis en congé du 24 au 27 décembre', {
    routeur: { demandes: [demande('vacances', 'Congé du 24 au 27 décembre')] },
    'choix-vacances': choix('ajouter'),
    'params-vacances': { debut: '2026-12-24', fin: '2026-12-27', libelle: 'Noël' },
  });
  assert.match(ajout.etat.actions[0].libelle, /^Vacances ajoutées : du /);
  const v = t.db.prepare("SELECT * FROM vacances WHERE libelle = 'Noël'").get();
  t.db.prepare("INSERT INTO vacances (id, debut, fin, libelle) VALUES ('vac_notion_1', '2026-12-30', '2026-12-31', 'Fin d’année')").run();
  const sup = await confier(t, 'Finalement je travaille à Noël, et retire la fin d’année', {
    routeur: { demandes: [demande('vacances', 'Retirer le congé de Noël'), demande('vacances', 'Retirer la fin d’année')] },
    'choix-vacances': [
      { si: '<demande>\nRetirer le congé de Noël', reponse: choix('supprimer', [v.id]) },
      { si: '<demande>\nRetirer la fin d’année', reponse: choix('supprimer', ['vac_notion_1']) },
    ],
  });
  assert.equal(sup.etat.actions.length, 1);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM vacances WHERE id = ?').get(v.id).n, 0);
  assert.match(sup.etat.ignorees[0].raison, /Notion/);
  await t.post(`/api/notes/${sup.note.id}/annuler`, {});
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM vacances WHERE id = ?').get(v.id).n, 1);
});

test('réglage assistant.modele : le modèle des appels change', async () => {
  t.db.prepare("INSERT INTO parametres (cle, valeur) VALUES ('assistant.modele', ?)").run(JSON.stringify('sonnet'));
  try {
    await confier(t, 'Note pour le modèle', { routeur: { demandes: [demande('memoire', 'rien')] } });
    const a = appels()[0];
    assert.equal(a.args[a.args.indexOf('--model') + 1], 'sonnet');
  } finally {
    t.db.prepare("DELETE FROM parametres WHERE cle = 'assistant.modele'").run();
  }
});

test('annulation refusée après 24 h', async () => {
  const { note } = await confier(t, 'Ajoute une tâche vieille', {
    routeur: { demandes: [demande('taches', 'Ajouter une tâche vieille')] },
    'choix-taches': choix('creer'),
    'params-taches': { titre: 'Vieille tâche' },
  });
  t.db.prepare('UPDATE assistant_notes SET fin_le = ? WHERE note_id = ?').run('2020-01-01T00:00:00+01:00', note.id);
  assert.equal((await t.post(`/api/notes/${note.id}/annuler`, {})).statut, 409);
});

test('délai dépassé : état erreur, la note est gardée', async () => {
  process.env.FAUX_CLAUDE_ATTENTE_MS = '20000';
  const app = await demarrerApp({ delaiAssistantMs: 400, horlogeAssistant: HORLOGE });
  try {
    await app.post('/api/installation/claude/jeton', { jeton: JETON_CLAUDE });
    const r = await app.post('/api/notes', { texte: 'Une note lente' });
    assert.equal(r.corps.assistant.etat, 'en_cours');
    await app.app.assistantNote.inactif();
    const e = (await app.get(`/api/notes/${r.corps.id}/assistant`)).corps;
    assert.equal(e.etat, 'erreur');
    assert.match(e.erreur, /délai/);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 1);
  } finally {
    delete process.env.FAUX_CLAUDE_ATTENTE_MS;
    await app.fermer();
  }
});

// ------------------------------------------------------------------ Corrections après essai réel

test('création peu sûre : raison claire, jamais « je le crée » ; le prompt explique la certitude d’une création', async () => {
  const { etat } = await confier(t, 'Dentiste jeudi à 15h', {
    routeur: { demandes: [demande('agenda', 'Créer un rendez-vous dentiste jeudi à 15h')] },
    'choix-agenda': choix('creer', [], 0.4, { phrase: 'Aucun rendez-vous de dentiste n’apparaît jeudi, je le crée.' }),
  });
  assert.deepEqual(etat.actions, []);
  assert.deepEqual(etat.ignorees, [{ type: 'creer_evenement', domaine: 'agenda', raison: 'Pas sûr de la date : rien créé' }]);
  assert.equal(etat.phrase, undefined);
  for (const niveau of ['choix-agenda']) {
    assert.match(appels().find((a) => a.niveau === niveau).prompt, /l'absence de cible est normale/);
  }
  // Création sûre avec « cibles » absentes ou parasites : acceptée, les cibles sont ignorées.
  const ok = await confier(t, 'Dentiste jeudi à 15h', {
    routeur: { demandes: [demande('agenda', 'Créer un rendez-vous dentiste jeudi à 15h')] },
    'choix-agenda': { operation: 'creer', certitude: 0.9 },
    'params-agenda': { titre: 'Dentiste', date: '2026-12-10', debut: '15:00' },
  });
  assert.equal(ok.etat.actions.length, 1);
  const p = appels().map((a) => a.niveau);
  assert.ok(p.includes('params-agenda'));
});

test('tâche Notion « Salle de sport » : candidats en tête même au-delà de la limite, correspondance tolérante', async () => {
  for (let i = 0; i < 130; i++) {
    t.db.prepare("INSERT INTO taches (id, titre, priorite, origine, cree_le, ordre) VALUES (?, ?, 'rappel', 'appli', '2026-12-01T08:00:00+01:00', 1)").run(`tch_rempl${i}`, `Remplissage ${i}`);
  }
  t.db.prepare("INSERT INTO taches (id, titre, priorite, origine, cree_le, ordre, notion_id) VALUES ('tch_sport001', 'Salle de sport', 'rappel', 'notion', '2026-12-01T08:00:00+01:00', 9999, 'nid-sport')").run();
  try {
    const { etat } = await confier(t, 'J’ai fini la salle de sport', {
      routeur: { demandes: [demande('taches', 'Terminer la tâche « la salle de sport »')] },
      'choix-taches': choix('terminer', ['tch_sport001']),
    });
    const prompt = appels().find((a) => a.niveau === 'choix-taches').prompt;
    assert.match(prompt, /Tâches les plus proches de la demande :\n\[\{"id":"tch_sport001"/);
    assert.match(prompt, /casse, des accents/);
    assert.equal(etat.actions[0].libelle, 'Tâche terminée : Salle de sport');
    assert.equal(tache('tch_sport001').fait, 1);
  } finally {
    t.db.prepare("DELETE FROM taches WHERE id LIKE 'tch_rempl%' OR id = 'tch_sport001'").run();
  }
});

test('vacances qui chevauchent une période : prolongée (22 déc. → 10 janv.), l’annulation remet les anciennes bornes', async () => {
  t.db.prepare('DELETE FROM vacances').run();
  t.db.prepare("INSERT INTO vacances (id, debut, fin, libelle) VALUES ('vac_loc00001', '2026-12-26', '2027-01-10', 'Noël')").run();
  const { note, etat } = await confier(t, 'En vacances du 22 au 31 décembre', {
    routeur: { demandes: [demande('vacances', 'Vacances du 22 au 31 décembre')] },
    'choix-vacances': choix('ajouter', [], 0.9, { phrase: 'Les deux périodes ne se chevauchent pas.' }),
    'params-vacances': { debut: '2026-12-22', fin: '2026-12-31' },
  });
  assert.match(etat.actions[0].libelle, /^Vacances prolongées : du .*22 déc\. au .*10 janv\./);
  const lignes = t.db.prepare('SELECT * FROM vacances').all();
  assert.equal(lignes.length, 1);
  assert.deepEqual([lignes[0].id, lignes[0].debut, lignes[0].fin, lignes[0].libelle], ['vac_loc00001', '2026-12-22', '2027-01-10', 'Noël']);
  assert.match(appels().find((a) => a.niveau === 'choix-vacances').prompt, /le programme fusionne/);

  await t.post(`/api/notes/${note.id}/annuler`, {});
  const apres = t.db.prepare('SELECT * FROM vacances').all();
  assert.deepEqual(apres.map((v) => [v.id, v.debut, v.fin]), [['vac_loc00001', '2026-12-26', '2027-01-10']]);

  // Période entièrement couverte : refusée.
  const couvert = await confier(t, 'En vacances du 28 au 30 décembre', {
    routeur: { demandes: [demande('vacances', 'Vacances du 28 au 30 décembre')] },
    'choix-vacances': choix('ajouter'),
    'params-vacances': { debut: '2026-12-28', fin: '2026-12-30' },
  });
  assert.equal(couvert.etat.actions.length, 0);
  assert.match(couvert.etat.ignorees[0].raison, /déjà en vacances/);
  t.db.prepare('DELETE FROM vacances').run();
});

test('supprimer « tout l’agenda » : 2 événements supprimés (sous le plafond de 3)', async () => {
  t.db.prepare("DELETE FROM evenements WHERE source = 'manuel'").run();
  const a = await nouvelEvenement({ titre: 'Premier' });
  const b = await nouvelEvenement({ titre: 'Second', date: '2026-12-11' });
  const { etat } = await confier(t, 'Supprime tout ce qui est dans mon agenda', {
    routeur: { demandes: [demande('agenda', 'Supprimer tous les événements de l’agenda')] },
    'choix-agenda': choix('supprimer', [a.id, b.id]),
  });
  assert.equal(etat.actions.length, 2);
  assert.ok(!evenement(a.id) && !evenement(b.id));
});

test('routeur : extrait original transmis aux niveaux suivants ; few-shots et consigne « reformuler le moins possible »', async () => {
  const extrait = 'rajoute une tâche important : envoyer le dossier CAF avant vendredi';
  const { etat } = await confier(t, `Dentiste jeudi à 15h, et ${extrait}`, {
    routeur: { demandes: [{ domaine: 'taches', texte: 'rajoute une tâche important : envoyer le dossier CAF', extrait }] },
    'choix-taches': choix('creer'),
    'params-taches': { titre: 'Envoyer le dossier CAF', priorite: 'important', echeance: '2026-12-11' },
  });
  assert.equal(etat.actions[0].libelle, 'Tâche ajoutée : Envoyer le dossier CAF');
  assert.equal(etat.demandes[0].extrait, extrait);
  const tous = appels();
  assert.match(tous.find((a) => a.niveau === 'routeur').prompt, /reformulant le moins possible/);
  assert.match(tous.find((a) => a.niveau === 'routeur').prompt, /"extrait"/);
  const n1 = tous.find((a) => a.niveau === 'choix-taches').prompt;
  assert.match(n1, /Extrait original de la note : rajoute une tâche important/);
  assert.match(n1, /« ajoute \/ rajoute \/ note \/ pense à envoyer le dossier CAF » → \{"operation":"creer"/);
  assert.match(n1, /« j'ai fini \/ c'est fait/);
  assert.match(n1, /« vire \/ supprime \/ enlève/);
  assert.match(n1, /« renomme/);
  assert.match(tous.find((a) => a.niveau === 'params-taches').prompt, /Extrait original de la note/);
});

test('agenda : candidats par ressemblance de titre sur toute la fenêtre, montrés en premier ; « en fait c’est vendredi » déplace', async () => {
  t.db.prepare("DELETE FROM evenements WHERE source = 'manuel'").run();
  const dentiste = await nouvelEvenement({ titre: 'Dentiste', date: '2027-01-20', debut: '15:00', fin: '16:00' }); // hors de J+30
  for (let i = 0; i < 6; i++) await nouvelEvenement({ titre: `Bruit ${i}`, date: '2026-12-09', debut: `0${i + 1}:00`, fin: `0${i + 1}:30` });
  const { etat } = await confier(t, 'En fait le dentiste c’est vendredi à 10h30', {
    routeur: { demandes: [{ domaine: 'agenda', texte: 'en fait le dentiste c’est vendredi à 10h30', extrait: 'En fait le dentiste c’est vendredi à 10h30' }] },
    'choix-agenda': choix('deplacer', [dentiste.id]),
    'params-agenda': { date: '2026-12-11', debut: '10:30' },
  });
  const prompt = appels().find((a) => a.niveau === 'choix-agenda').prompt;
  assert.match(prompt, new RegExp(`Événements les plus proches de la demande :\\n\\[\\{"id":"${dentiste.id}"`));
  assert.match(prompt, /« en fait le dentiste c'est vendredi à 10h30 » avec un événement « Dentiste » existant/);
  assert.match(prompt, /decale|décale/);
  assert.equal(etat.actions[0].type, 'deplacer_evenement');
  assert.deepEqual([evenement(dentiste.id).date, evenement(dentiste.id).debut], ['2026-12-11', '10:30']);
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM evenements WHERE titre = 'Dentiste'").get().n, 1);
});

// ------------------------------------------------------------------ Notion

/** Appli avec un faux Notion : page objectifs « Critique / Important / S'en rappeler » synchronisée dans l'appli. */
async function appliNotion() {
  const faux = fauxNotion([{
    id: PAGE_OBJECTIFS,
    titre: 'Objectifs',
    blocs: [
      bloc(uuid(11), 'heading_2', 'Critique'),
      bloc(uuid(12), 'to_do', 'Déclarer les impôts fictifs', { checked: false }),
      bloc(uuid(13), 'heading_2', 'Important'),
      bloc(uuid(14), 'to_do', 'Réviser le chapitre trois', { checked: false }),
      bloc(uuid(15), 'to_do', 'Appeler le garage fictif', { checked: false }),
      bloc(uuid(16), 'heading_2', 'S’en rappeler'),
      bloc(uuid(17), 'to_do', 'Arroser les plantes', { checked: false }),
    ],
  }]);
  const app = await demarrerApp({
    delaiAssistantMs: 4000, horlogeAssistant: HORLOGE, fetch: faux.fetch,
    notion: { jeton: JETON_NOTION, objectifs: PAGE_OBJECTIFS, emploiDuTemps: null, memoire: null },
  });
  await app.post('/api/installation/claude/jeton', { jeton: JETON_CLAUDE });
  const sync = await app.app.synchroniserNotion();
  assert.equal(sync.erreurs.length, 0, sync.erreurs.join(' ; '));
  return { app, faux, bloc: (id) => faux.pages.get(PAGE_OBJECTIFS).blocs.find((b) => b.id === id) };
}
const parNotion = (app, nid) => app.db.prepare('SELECT * FROM taches WHERE notion_id = ?').get(nid);

test('Notion : supprimer une tâche archive le bloc et la ligne ; Annuler restaure les deux', async () => {
  const { app, faux, bloc: b } = await appliNotion();
  try {
    const cible = parNotion(app, uuid(14));
    assert.equal(cible.titre, 'Réviser le chapitre trois');
    const { note, etat } = await confier(app, 'Laisse tomber la révision du chapitre trois', {
      routeur: { demandes: [demande('taches', 'Supprimer la tâche de révision du chapitre trois')] },
      'choix-taches': choix('supprimer', [cible.id]),
    });
    assert.equal(etat.actions[0].libelle, 'Tâche supprimée : Réviser le chapitre trois (Notion)');
    assert.equal(b(uuid(14)).archived, true);
    assert.equal(app.db.prepare('SELECT * FROM taches WHERE id = ?').get(cible.id), undefined);
    assert.ok(faux.appels.includes(`PATCH /blocks/${uuid(14)}`));
    // La synchro suivante ne ressuscite pas la ligne : le bloc archivé n'est plus listé.
    await app.app.synchroniserNotion();
    assert.equal(parNotion(app, uuid(14)), undefined);

    const r = await app.post(`/api/notes/${note.id}/annuler`, {});
    assert.equal(r.statut, 200);
    assert.equal(b(uuid(14)).archived, false);
    assert.equal(parNotion(app, uuid(14)).titre, 'Réviser le chapitre trois');
  } finally { await app.fermer(); }
});

test('Notion : créer une tâche « important » l’ajoute sous son intitulé ; Annuler l’archive', async () => {
  const { app, faux, bloc: b } = await appliNotion();
  try {
    const { note, etat } = await confier(app, 'Il faut que je prenne rendez-vous chez le médecin', {
      routeur: { demandes: [demande('taches', 'Prendre rendez-vous chez le médecin')] },
      'choix-taches': choix('creer'),
      'params-taches': { titre: 'Prendre rendez-vous chez le médecin', priorite: 'important' },
    });
    assert.equal(etat.etat, 'fait');
    assert.equal(etat.actions[0].libelle, 'Tâche ajoutée : Prendre rendez-vous chez le médecin (Notion)');
    const blocs = faux.pages.get(PAGE_OBJECTIFS).blocs;
    const i = blocs.findIndex((x) => x.to_do?.rich_text[0].plain_text === 'Prendre rendez-vous chez le médecin');
    assert.equal(blocs[i - 1].id, uuid(15), 'juste après la dernière case de la section Important');
    assert.equal(blocs[i + 1].id, uuid(16), 'avant l’intitulé suivant');
    const ligne = parNotion(app, blocs[i].id);
    assert.deepEqual([ligne.origine, ligne.priorite], ['notion', 'important']);
    // La synchro garde une seule ligne et la même priorité (lue d'après l'intitulé).
    await app.app.synchroniserNotion();
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM taches WHERE titre = 'Prendre rendez-vous chez le médecin'").get().n, 1);
    assert.equal(parNotion(app, blocs[i].id).priorite, 'important');

    await app.post(`/api/notes/${note.id}/annuler`, {});
    assert.equal(b(blocs[i].id).archived, true);
    assert.equal(parNotion(app, blocs[i].id), undefined);
  } finally { await app.fermer(); }
});

test('Notion : terminer coche la case, renommer change le texte, changer la priorité déplace la case ; Annuler remet tout', async () => {
  const { app, faux, bloc: b } = await appliNotion();
  try {
    const garage = parNotion(app, uuid(15));
    const plantes = parNotion(app, uuid(17));
    const impots = parNotion(app, uuid(12));
    const { note, etat } = await confier(app, 'Garage fait, plantes renommées, impôts en rappel', {
      routeur: { demandes: [demande('taches', 'Terminer le garage'), demande('taches', 'Renommer les plantes'), demande('taches', 'Impôts en rappel')] },
      'choix-taches': [
        { si: '<demande>\nTerminer le garage', reponse: choix('terminer', [garage.id]) },
        { si: '<demande>\nRenommer les plantes', reponse: choix('modifier', [plantes.id]) },
        { si: '<demande>\nImpôts en rappel', reponse: choix('modifier', [impots.id]) },
      ],
      'params-taches': [{ titre: 'Arroser les plantes du salon' }, { priorite: 'rappel' }],
    });
    assert.equal(etat.actions.length, 3, JSON.stringify(etat));
    assert.equal(b(uuid(15)).to_do.checked, true, 'coche poussée vers Notion');
    assert.equal(b(uuid(17)).to_do.rich_text[0].plain_text, 'Arroser les plantes du salon');
    assert.equal(b(uuid(12)).archived, true, 'ancienne case archivée');
    const nouvelle = faux.pages.get(PAGE_OBJECTIFS).blocs.find((x) => x.to_do?.rich_text[0].plain_text === 'Déclarer les impôts fictifs' && !x.archived);
    assert.ok(nouvelle, 'case recréée sous « S’en rappeler »');
    assert.equal(parNotion(app, nouvelle.id).priorite, 'rappel');

    await app.post(`/api/notes/${note.id}/annuler`, {});
    assert.equal(b(uuid(15)).to_do.checked, false);
    assert.equal(b(uuid(17)).to_do.rich_text[0].plain_text, 'Arroser les plantes');
    assert.equal(b(uuid(12)).archived, false);
    assert.equal(b(nouvelle.id).archived, true);
    assert.equal(parNotion(app, uuid(12)).priorite, 'critique');
    assert.equal(parNotion(app, nouvelle.id), undefined);
  } finally { await app.fermer(); }
});

// ------------------------------------------------------------------ Liste des notes en attente et suppression

test('GET /api/notes?en_attente=1 : notes non lues par ordre chronologique, avec le résumé de l’assistant', async () => {
  t.db.prepare('DELETE FROM notes').run();
  const { note } = await confier(t, 'Ajoute une tâche liste', {
    routeur: { demandes: [demande('taches', 'Ajouter une tâche liste')] },
    'choix-taches': choix('creer'),
    'params-taches': { titre: 'Tâche liste' },
  });
  const { note: memo } = await confier(t, 'Rien de spécial', { routeur: { demandes: [demande('memoire', 'Rien')] } });
  const sans = (await t.post('/api/notes', { texte: 'Note sans traitement' })).corps;
  t.db.prepare('DELETE FROM assistant_notes WHERE note_id = ?').run(sans.id);
  t.db.prepare('UPDATE notes SET cree_le = ? WHERE id = ?').run('2026-12-07T08:00:00+01:00', note.id);
  t.db.prepare('UPDATE notes SET cree_le = ? WHERE id = ?').run('2026-12-07T08:10:00+01:00', memo.id);
  t.db.prepare('UPDATE notes SET cree_le = ? WHERE id = ?').run('2026-12-07T08:20:00+01:00', sans.id);
  t.db.prepare('UPDATE notes SET lue_le = ? WHERE id = ?').run('2026-12-07T09:00:00+01:00', memo.id);

  const r = await t.get('/api/notes?en_attente=1');
  assert.equal(r.statut, 200);
  assert.deepEqual(r.corps.map((n) => n.id), [note.id, sans.id]);
  assert.deepEqual(r.corps[0].assistant, { etat: 'fait', phrase: 'L’assistant a fait 1 changement', nb_actions: 1, peut_annuler: true });
  assert.equal(r.corps[1].assistant, null);
  // Sans le filtre : toutes les notes, les plus récentes d'abord.
  assert.deepEqual((await t.get('/api/notes')).corps.map((n) => n.id), [sans.id, memo.id, note.id]);
});

test('résumé assistant : rien à faire, pas sûr', async () => {
  t.db.prepare('DELETE FROM notes').run();
  const { note: a } = await confier(t, 'Juste pour info', { routeur: { demandes: [demande('memoire', 'Info')] } });
  const ev = await nouvelEvenement({ titre: 'Réunion X', date: '2026-12-10' });
  const { note: b } = await confier(t, 'Supprime la réunion', {
    routeur: { demandes: [demande('agenda', 'Supprimer la réunion')] },
    'choix-agenda': choix('supprimer', [ev.id], 0.5),
  });
  const r = (await t.get('/api/notes?en_attente=1')).corps;
  assert.equal(r.find((n) => n.id === a.id).assistant.phrase, 'Rien à faire');
  assert.equal(r.find((n) => n.id === b.id).assistant.phrase, 'Pas sûr, laissé au bilan');
});

test('DELETE /api/notes/:id : 409 si l’assistant traite encore la note, la note reste', async () => {
  const id = 'nte_encours01';
  t.db.prepare("INSERT INTO notes (id, texte, cree_le) VALUES (?, 'Note en cours', ?)").run(id, '2026-12-07T09:00:00+01:00');
  t.db.prepare("INSERT INTO assistant_notes (note_id, etat, debut_le) VALUES (?, 'en_cours', ?)").run(id, '2026-12-07T09:00:00+01:00');
  assert.equal((await t.del(`/api/notes/${id}`)).statut, 409);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM notes WHERE id = ?').get(id).n, 1);
  t.db.prepare("UPDATE assistant_notes SET etat = 'fait', fin_le = ? WHERE note_id = ?").run('2026-12-07T09:01:00+01:00', id);
  assert.equal((await t.del(`/api/notes/${id}`)).statut, 200);
});

test('DELETE /api/notes/:id : supprime la note et ses lignes assistant, les changements déjà faits restent', async () => {
  const { note } = await confier(t, 'Ajoute une tâche à garder', {
    routeur: { demandes: [demande('taches', 'Ajouter une tâche à garder')] },
    'choix-taches': choix('creer'),
    'params-taches': { titre: 'Tâche à garder' },
  });
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM assistant_actions WHERE note_id = ?').get(note.id).n, 1);
  const r = await t.del(`/api/notes/${note.id}`);
  assert.equal(r.statut, 200);
  assert.deepEqual(r.corps, { ok: true });
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM notes WHERE id = ?').get(note.id).n, 0);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM assistant_notes WHERE note_id = ?').get(note.id).n, 0);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM assistant_actions WHERE note_id = ?').get(note.id).n, 0);
  assert.ok(t.db.prepare("SELECT 1 FROM taches WHERE titre = 'Tâche à garder'").get());
  assert.equal((await t.del(`/api/notes/${note.id}`)).statut, 404);
});

test('DELETE /api/notes/:id : note déjà lue par le bilan → 404, la note reste', async () => {
  const id = 'nte_deja_lue01';
  t.db.prepare("INSERT INTO notes (id, texte, cree_le, lue_le) VALUES (?, 'Déjà lue', ?, ?)").run(id, '2026-12-06T09:00:00+01:00', '2026-12-07T07:00:00+01:00');
  assert.equal((await t.del(`/api/notes/${id}`)).statut, 404);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM notes WHERE id = ?').get(id).n, 1);
});

// ------------------------------------------------------------------ Claude non connecté

test('Claude non connecté : assistant null, note stockée, pas de traitement', async () => {
  await t.del('/api/installation/claude');
  const r = await t.post('/api/notes', { texte: 'Note sans assistant' });
  assert.equal(r.statut, 201);
  assert.equal(r.corps.assistant, null);
  assert.equal((await t.get(`/api/notes/${r.corps.id}/assistant`)).statut, 404);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM notes WHERE id = ?').get(r.corps.id).n, 1);
});
