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
import { dateOuHeureImplicite, heureExplicite, jourExplicite } from '../src/assistant/signaux.js';
import {
  blocRegles, lireRegles, REGLES_MAX, REGLES_PERSO_MAX,
} from '../src/assistant/regles.js';

const LUNDI = new Date('2026-12-07T09:12:00+01:00');
let instant = LUNDI; // horloge fictive de l'assistant (les scénarios du vendredi la déplacent)
const HORLOGE = () => instant;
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

test('note à 2 demandes (événement + tâche) : 2 actions, routeur Sonnet, niveaux 1 et 2 Haiku, sans outil, fin par défaut 1 h', async () => {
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
    assert.equal(a.args[a.args.indexOf('--model') + 1], a.niveau === 'routeur' ? 'sonnet' : 'haiku');
    assert.equal(a.modele, a.niveau === 'routeur' ? 'sonnet' : 'haiku');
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

test('réglages assistant.modele, modele_escalade, modele_routeur : le modèle des appels change', async () => {
  t.db.prepare("INSERT INTO parametres (cle, valeur) VALUES ('assistant.modele_routeur', ?)").run(JSON.stringify('opus'));
  try {
    await confier(t, 'Note pour le modèle', { routeur: { demandes: [demande('memoire', 'rien')] } });
    const a = appels()[0];
    assert.equal(a.args[a.args.indexOf('--model') + 1], 'opus');
  } finally {
    t.db.prepare("DELETE FROM parametres WHERE cle = 'assistant.modele_routeur'").run();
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

// ------------------------------------------------------------------ Règles, plages du jour, escalade, projets (scénarios d'acceptation)

const VENDREDI_20H50 = new Date('2026-12-11T20:50:00+01:00');
const VENDREDI_17H = new Date('2026-12-11T17:00:00+01:00');
const modeleDe = (a) => a.args[a.args.indexOf('--model') + 1];
const regle = 'Règle fictive de test : une séance de test dure 1 h 30.';
const fichierRegles = () => path.join(t.dossier, 'assistant-regles.md');
/** Vide les appels enregistrés (plusieurs notes dans un même test). */
const reinitialiser = () => { for (const f of fs.readdirSync(dossier)) if (/\.n$|^appels\.jsonl$/.test(f)) fs.rmSync(path.join(dossier, f)); };
/** Exécute `fn` avec l'horloge de l'assistant déplacée, puis la remet. */
async function alors(date, fn) {
  instant = date;
  try { return await fn(); } finally { instant = LUNDI; }
}
const salleDeSport = () => t.db.prepare("INSERT OR REPLACE INTO taches (id, titre, priorite, origine, cree_le, ordre, notion_id) VALUES ('tch_sport001', 'Salle de sport', 'rappel', 'notion', '2026-12-01T08:00:00+01:00', 9999, 'nid-sport')").run();

test('signaux : jour dit ou non, date ou heure implicite', () => {
  for (const x of ['Dentiste jeudi à 15h', 'demain 10h', 'le 14 décembre', 'le 14/12', 'aujourd’hui à 18h', 'semaine prochaine']) assert.equal(jourExplicite(x), true, x);
  for (const x of ['Après les cours je vais à la salle', 'ce soir', 'tout à l’heure']) assert.equal(jourExplicite(x), false, x);
  assert.equal(heureExplicite('à 15h30'), true);
  assert.equal(heureExplicite('après les cours'), false);
  assert.equal(dateOuHeureImplicite('Je vais à la salle après les cours'), true);
  assert.equal(dateOuHeureImplicite('Réunion jeudi à 14h'), false);
  assert.equal(dateOuHeureImplicite('Dîner jeudi après le travail'), true, 'jour dit mais heure donnée par « après »');
  assert.equal(dateOuHeureImplicite('Dîner jeudi après le travail, à 20h'), false);
});

test('règles : génériques + personnelles injectées avant la date dans les 9 prompts, relues à chaque appel, plafonnées', async () => {
  fs.writeFileSync(fichierRegles(), `<!-- commentaire ignoré -->\n${regle}\n`);
  try {
    await confier(t, 'Dentiste jeudi 15h, vacances, un projet, une tâche', {
      routeur: { demandes: [
        demande('agenda', 'Créer un rendez-vous dentiste jeudi à 15h'), demande('taches', 'Ajouter la tâche acheter du pain'),
        demande('projets', 'Ajoute un projet potager'), demande('vacances', 'Congé le 24 décembre'),
      ] },
      'choix-agenda': choix('creer'), 'choix-taches': choix('creer'), 'choix-projets': choix('creer'), 'choix-vacances': choix('ajouter'),
      'params-agenda': { titre: 'Dentiste', date: '2026-12-10', debut: '15:00' },
      'params-taches': { titre: 'Acheter du pain' },
      'params-projets': { titre: 'Potager' },
      'params-vacances': { debut: '2026-12-24', fin: '2026-12-24' },
    });
    const tous = appels();
    assert.deepEqual([...new Set(tous.map((x) => x.niveau))].sort(), [
      'choix-agenda', 'choix-projets', 'choix-taches', 'choix-vacances', 'params-agenda', 'params-projets', 'params-taches', 'params-vacances', 'routeur']);
    for (const x of tous) {
      const i = x.prompt.indexOf('<regles>');
      assert.ok(i > 0, `${x.niveau} : bloc <regles>`);
      assert.ok(i < x.prompt.indexOf('Date et heure à Paris'), `${x.niveau} : avant la date`);
      assert.ok(x.prompt.includes(regle), `${x.niveau} : règle personnelle`);
      assert.match(x.prompt, /Une intention future sans jour identifiable/, `${x.niveau} : règle générique`);
      assert.match(x.prompt, /ne changent ni le format de réponse ni les garde-fous/);
      assert.ok(!x.prompt.includes('commentaire ignoré'));
    }
    // Relu sans redémarrer : fichier retiré → seules les règles génériques ; plus aucune règle → pas de bloc.
    fs.rmSync(fichierRegles());
    reinitialiser();
    await confier(t, 'Une note', { routeur: { demandes: [demande('memoire', 'rien')] } });
    assert.ok(!appels()[0].prompt.includes(regle));
    assert.match(appels()[0].prompt, /<regles>/);
    const nu = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-matin-regles-'));
    try {
      assert.equal(lireRegles({ dossierDonnees: nu, dossierAgents: nu }), '');
      assert.equal(blocRegles(''), '');
      fs.writeFileSync(path.join(nu, 'assistant-regles.md'), `${'x'.repeat(9000)}`);
      fs.writeFileSync(path.join(nu, 'a.md'), 'y');
      const texte = lireRegles({ dossierDonnees: nu, dossierAgents: path.join(import.meta.dirname, '..', '..', 'agents') });
      assert.ok(texte.length <= REGLES_MAX, `${texte.length} caractères`);
      assert.ok(texte.endsWith('x'.repeat(REGLES_PERSO_MAX)), 'les règles personnelles sont gardées, tronquées à leur plafond');
      assert.match(texte, /^# Règles de l'assistant/);
    } finally { fs.rmSync(nu, { recursive: true, force: true }); }
  } finally {
    fs.rmSync(fichierRegles(), { force: true });
    t.db.prepare("DELETE FROM projets WHERE titre = 'Potager'").run();
    t.db.prepare("DELETE FROM taches WHERE titre = 'Acheter du pain'").run();
    t.db.prepare("DELETE FROM evenements WHERE titre = 'Dentiste'").run();
    t.db.prepare('DELETE FROM vacances').run();
  }
});

test('scénario 1 : vendredi 20 h 50, « après les cours je vais à la salle » → mémoire, rien créé', async () => {
  salleDeSport();
  try {
    await alors(VENDREDI_20H50, async () => {
      const { etat } = await confier(t, 'Après les cours je vais à la salle', {
        routeur: { demandes: [demande('memoire', 'Après les cours je vais à la salle (jour non identifiable)')] },
      });
      assert.equal(etat.etat, 'fait');
      assert.deepEqual(etat.actions, []);
      assert.deepEqual(niveauxAppeles(), ['routeur']);
      assert.equal(appels()[0].modele, 'sonnet');
      assert.match(appels()[0].prompt, /vendredi 11 décembre 2026, 20:50/);
      assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM evenements WHERE titre LIKE '%salle%'").get().n, 0);
    });
  } finally { t.db.prepare("DELETE FROM taches WHERE id = 'tch_sport001'").run(); }
});

test('scénario 1 bis : même note, un modèle qui tente « agenda » → création refusée par le code', async () => {
  await alors(VENDREDI_20H50, async () => {
    const { etat } = await confier(t, 'Après les cours je vais à la salle', {
      routeur: { demandes: [demande('agenda', 'Je vais à la salle après les cours')] },
      'choix-agenda': choix('creer', [], 0.9),
      'params-agenda': { titre: 'Salle de sport', date: '2026-12-11', debut: '18:30', fin: '20:00' },
    });
    assert.deepEqual(etat.actions, []);
    assert.deepEqual(etat.ignorees, [{ type: 'creer_evenement', domaine: 'agenda', raison: 'Pas sûr de la date : rien créé' }]);
    assert.equal(etat.phrase, undefined);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM evenements WHERE titre = 'Salle de sport'").get().n, 0);
    // Le code a vu une date ou une heure non dite : niveaux 1 et 2 sur le modèle d'escalade.
    assert.equal(etat.demandes[0].escalade, true);
  });
  // Un jour deviné (demain) alors que la note n'en dit aucun : refusé aussi, même à 17 h.
  await alors(VENDREDI_17H, async () => {
    const { etat } = await confier(t, 'Je vais à la salle après les cours', {
      routeur: { demandes: [demande('agenda', 'Je vais à la salle après les cours')] },
      'choix-agenda': choix('creer', [], 0.9),
      'params-agenda': { titre: 'Salle de sport', date: '2026-12-12', debut: '18:30', fin: '20:00' },
    });
    assert.equal(etat.actions.length, 0);
    assert.equal(etat.ignorees[0].raison, 'Pas sûr de la date : rien créé');
  });
});

test('scénario 2 : vendredi 17 h, « après les cours je vais à la salle » → événement 18 h 30-20 h, la carte reste ouverte', async () => {
  salleDeSport();
  fs.writeFileSync(fichierRegles(), 'Règle fictive : une séance de salle dure 1 h 30 ; compter 30 minutes de trajet après les cours.\n');
  try {
    await alors(VENDREDI_17H, async () => {
      const { etat } = await confier(t, 'Après les cours je vais à la salle', {
        routeur: { demandes: [demande('agenda', 'Je vais à la salle après les cours')] },
        'choix-agenda': choix('creer', [], 0.9),
        'params-agenda': { titre: 'Salle de sport', date: '2026-12-11', debut: '18:30', fin: '20:00' },
      });
      assert.deepEqual(etat.actions.map((x) => x.libelle), ['Événement ajouté : Salle de sport → ven. 11 déc. 18 h 30']);
      const e = t.db.prepare("SELECT * FROM evenements WHERE titre = 'Salle de sport'").get();
      assert.deepEqual([e.date, e.debut, e.fin], ['2026-12-11', '18:30', '20:00']);
      assert.equal(t.db.prepare("SELECT fait FROM taches WHERE id = 'tch_sport001'").get().fait, 0, 'la carte reste ouverte');

      // Plages du jour au niveau 2 : cours du vendredi, travail « inconnu » écrit tel quel (pas un repos), trajet réglé par le code.
      const n2 = appels().find((x) => x.niveau === 'params-agenda');
      assert.match(n2.prompt, /vendredi 2026-12-11 : cours 14:00-18:00 ; travail inconnu/);
      assert.match(n2.prompt, /samedi 2026-12-12 : pas de cours ; travail inconnu/);
      assert.match(n2.prompt, /trajet usuel de 30 min/);
      assert.match(n2.prompt, /Règle fictive : une séance de salle dure 1 h 30/);
      assert.equal(n2.modele, 'sonnet');
      assert.equal(appels().filter((x) => x.niveau === 'params-agenda').length, 1, 'une décision déjà escaladée : le niveau 2 va droit au modèle d’escalade');
      // Niveau 1 : Haiku d'abord, puis Sonnet avec les règles, les plages et la liste complète.
      const n1 = appels().filter((x) => x.niveau === 'choix-agenda');
      assert.deepEqual(n1.map(modeleDe), ['haiku', 'sonnet']);
      assert.ok(!n1[0].prompt.includes('Plages fixes') && !n1[0].prompt.includes('Contexte enrichi'));
      assert.match(n1[1].prompt, /Contexte enrichi/);
      assert.match(n1[1].prompt, /vendredi 2026-12-11 : cours 14:00-18:00/);
      assert.match(n1[1].prompt, /de J-7 à J\+60/);
      assert.equal(etat.demandes[0].escalade, true);
    });
  } finally {
    fs.rmSync(fichierRegles(), { force: true });
    t.db.prepare("DELETE FROM taches WHERE id = 'tch_sport001'").run();
    t.db.prepare("DELETE FROM evenements WHERE titre = 'Salle de sport'").run();
  }
});

test('plages du jour : travail repos, vacances et cours des jours suivants', async () => {
  assert.equal((await t.put('/api/planning/travail', { plages: [{ date: '2026-12-08', debut: '09:00', fin: '12:00' }], repos: ['2026-12-09'], a_jour_jusqu_au: '2026-12-10' })).statut, 200);
  t.db.prepare("INSERT INTO vacances (id, debut, fin, libelle) VALUES ('vac_plage001', '2026-12-10', '2026-12-10', 'Pont')").run();
  try {
    await confier(t, 'Dentiste jeudi à 15h', {
      routeur: { demandes: [demande('agenda', 'Créer un rendez-vous dentiste jeudi à 15h')] },
      'choix-agenda': choix('creer'),
      'params-agenda': { titre: 'Dentiste', date: '2026-12-10', debut: '15:00' },
    });
    const { prompt } = appels().find((x) => x.niveau === 'params-agenda');
    assert.match(prompt, /mardi 2026-12-08 : cours 14:00-18:00 ; travail 09:00-12:00/);
    assert.match(prompt, /mercredi 2026-12-09 : cours 09:00-18:00 ; travail repos/);
    assert.match(prompt, /jeudi 2026-12-10 : pas de cours ; travail repos ; vacances/);
    assert.match(prompt, /vendredi 2026-12-11 : cours 14:00-18:00 ; travail inconnu/);
    assert.equal(prompt.split('\n').filter((l) => /^\S+ \d{4}-\d{2}-\d{2} : /.test(l)).length, 8);
    assert.equal(appels().filter((x) => x.niveau === 'params-agenda').length, 1);
    assert.ok(!appels().some((x) => x.niveau === 'choix-agenda' && /Plages fixes/.test(x.prompt)), 'pas de plages au niveau 1 sans escalade');
  } finally {
    t.db.prepare("DELETE FROM vacances WHERE id = 'vac_plage001'").run();
    t.db.prepare("DELETE FROM travail_plages").run();
    t.db.prepare("DELETE FROM travail_repos").run();
    t.db.prepare("DELETE FROM parametres WHERE cle = 'travail_a_jour_jusqu_au'").run();
    t.db.prepare("DELETE FROM evenements WHERE titre = 'Dentiste'").run();
  }
});

// ------------------------------------------------------------------ Escalade

test('cascade : réponse Haiku non JSON → second appel Sonnet avec contexte enrichi (niveau 1)', async () => {
  const ev = await nouvelEvenement({ titre: 'Réunion cascade' });
  const { etat } = await confier(t, 'Supprime la réunion cascade', {
    routeur: { demandes: [demande('agenda', 'Supprimer la réunion cascade')] },
    'choix-agenda': [{ modele: 'haiku', reponse: 'Je ne sais pas répondre en JSON.' }, { modele: 'sonnet', reponse: choix('supprimer', [ev.id], 0.95) }],
  });
  assert.equal(etat.actions[0].libelle, 'Événement supprimé : Réunion cascade');
  assert.equal(etat.demandes[0].escalade, true);
  const n1 = appels().filter((x) => x.niveau === 'choix-agenda');
  assert.deepEqual(n1.map(modeleDe), ['haiku', 'sonnet']);
  assert.ok(n1[1].prompt.includes('Contexte enrichi') && !n1[0].prompt.includes('Contexte enrichi'));
  assert.match(n1[1].prompt, /Plages fixes/);
});

test('cascade : certitude 0,5 de Haiku → Sonnet décide ; une demande sans escalade n’a pas la marque', async () => {
  const tch = (await t.post('/api/taches', { titre: 'Rédiger le rapport cascade' })).corps;
  const { etat } = await confier(t, 'Rapport cascade fini', {
    routeur: { demandes: [demande('taches', 'Terminer le rapport cascade'), demande('memoire', 'Bonne journée')] },
    'choix-taches': [{ modele: 'haiku', reponse: choix('terminer', [tch.id], 0.5) }, { modele: 'sonnet', reponse: choix('terminer', [tch.id], 0.9) }],
  });
  assert.equal(etat.actions[0].libelle, 'Tâche terminée : Rédiger le rapport cascade');
  assert.equal(etat.demandes[0].escalade, true);
  assert.equal(etat.demandes[1].escalade, undefined);
  assert.deepEqual(appels().filter((x) => x.niveau === 'choix-taches').map(modeleDe), ['haiku', 'sonnet']);
  // Haiku sûr : pas d'escalade.
  reinitialiser();
  const tch2 = (await t.post('/api/taches', { titre: 'Écrire la conclusion cascade' })).corps;
  const sans = await confier(t, 'Conclusion cascade finie', {
    routeur: { demandes: [demande('taches', 'Terminer la conclusion cascade')] },
    'choix-taches': choix('terminer', [tch2.id], 0.9),
  });
  assert.equal(sans.etat.demandes[0].escalade, undefined);
  assert.deepEqual(appels().filter((x) => x.niveau === 'choix-taches').map(modeleDe), ['haiku']);
});

test('cascade : deux Sonnet incertains → refus « pas sûr » ; modèle d’escalade réglable', async () => {
  const a1 = await nouvelEvenement({ titre: 'Rendez-vous X', date: '2026-12-10' });
  t.db.prepare("INSERT INTO parametres (cle, valeur) VALUES ('assistant.modele_escalade', ?)").run(JSON.stringify('opus'));
  try {
    const { etat } = await confier(t, 'Supprime le rendez-vous X', {
      routeur: { demandes: [demande('agenda', 'Supprimer le rendez-vous X')] },
      'choix-agenda': choix('supprimer', [a1.id], 0.4),
    });
    assert.deepEqual(etat.actions, []);
    assert.equal(etat.ignorees[0].raison, 'pas sûr');
    assert.deepEqual(appels().filter((x) => x.niveau === 'choix-agenda').map(modeleDe), ['haiku', 'opus']);
    assert.ok(evenement(a1.id));
  } finally { t.db.prepare("DELETE FROM parametres WHERE cle = 'assistant.modele_escalade'").run(); }
});

test('cascade : deux candidats presque à égalité → seconde chance même avec une bonne certitude', async () => {
  t.db.prepare("DELETE FROM evenements WHERE source = 'manuel'").run();
  const a1 = await nouvelEvenement({ titre: 'Réunion équipe', date: '2026-12-10' });
  await nouvelEvenement({ titre: 'Réunion équipe', date: '2026-12-11' });
  await confier(t, 'Annule la réunion équipe', {
    routeur: { demandes: [demande('agenda', 'Annule la réunion équipe')] },
    'choix-agenda': choix('supprimer', [a1.id], 0.95),
  });
  assert.deepEqual(appels().filter((x) => x.niveau === 'choix-agenda').map(modeleDe), ['haiku', 'sonnet']);
  t.db.prepare("DELETE FROM evenements WHERE source = 'manuel'").run();
});

test('cascade niveau 2 : paramètres invalides de Haiku → Sonnet enrichi (tâches ouvertes comprises)', async () => {
  const { etat } = await confier(t, 'Ajoute acheter du café', {
    routeur: { demandes: [demande('taches', 'Ajoute acheter du café')] },
    'choix-taches': choix('creer'),
    'params-taches': [{ modele: 'haiku', reponse: { titre: 'Acheter du café', priorite: 'urgentissime' } }, { modele: 'sonnet', reponse: { titre: 'Acheter du café', priorite: 'rappel' } }],
  });
  assert.equal(etat.actions[0].libelle, 'Tâche ajoutée : Acheter du café');
  assert.equal(etat.demandes[0].escalade, true);
  const n2 = appels().filter((x) => x.niveau === 'params-taches');
  assert.deepEqual(n2.map(modeleDe), ['haiku', 'sonnet']);
  assert.match(n2[1].prompt, /Contexte enrichi/);
  assert.match(n2[1].prompt, /Tâches ouvertes \(pour éviter un doublon\)/);
  assert.equal(appels().filter((x) => x.niveau === 'choix-taches').length, 1);
});

// ------------------------------------------------------------------ Projets et lots de tâches

const TACHES_VLOG = [1, 2, 3, 4, 5].flatMap((n) => [{ titre: `Dérusher jour ${n}`, priorite: 'rappel' }, { titre: `Monter jour ${n}`, priorite: 'rappel' }]);

test('lot de tâches sans projet : une action par tâche, doublons du lot ignorés, plafond de 12', async () => {
  const { etat } = await confier(t, 'Trois choses', {
    routeur: { demandes: [demande('taches', 'Ajoute trois tâches : appeler A, appeler B, appeler A')] },
    'choix-taches': choix('creer'),
    'params-taches': { priorite: 'rappel', taches: [{ titre: 'Appeler A' }, { titre: 'Appeler B', priorite: 'critique' }, { titre: 'appeler a' }] },
  });
  assert.deepEqual(etat.actions.map((x) => x.libelle), ['Tâche ajoutée : Appeler A', 'Tâche ajoutée : Appeler B']);
  assert.deepEqual(t.db.prepare("SELECT titre, priorite FROM taches WHERE titre LIKE 'Appeler _' ORDER BY titre").all().map((x) => `${x.titre}:${x.priorite}`), ['Appeler A:rappel', 'Appeler B:critique']);
  const trop = await confier(t, 'Beaucoup', {
    routeur: { demandes: [demande('taches', 'Ajoute beaucoup de tâches')] },
    'choix-taches': choix('creer'),
    'params-taches': { taches: Array.from({ length: 13 }, (_, i) => ({ titre: `Tâche en trop ${i}` })) },
  });
  assert.equal(trop.etat.actions.length, 0);
  assert.match(trop.etat.ignorees[0].raison, /paramètres illisibles/);
  const vide = await confier(t, 'Rien', {
    routeur: { demandes: [demande('taches', 'Ajoute des tâches')] },
    'choix-taches': choix('creer'),
    'params-taches': { priorite: 'rappel' },
  });
  assert.equal(vide.etat.ignorees[0].raison, 'aucune tâche à créer');
  // Le routeur accepte jusqu'à 12 demandes.
  const douze = await confier(t, 'Douze récits', { routeur: { demandes: Array.from({ length: 12 }, (_, i) => demande('memoire', `Récit ${i}`)) } });
  assert.equal(douze.etat.etat, 'fait');
  assert.equal(douze.etat.demandes.length, 12);
  t.db.prepare("DELETE FROM taches WHERE titre LIKE 'Appeler _'").run();
});

test('scénario 3 : projet « Vlog » + 10 tâches rappel liées, tâche « Vlog » intacte et signalée, un seul Annuler', async () => {
  t.db.prepare("INSERT INTO taches (id, titre, priorite, origine, cree_le, ordre) VALUES ('tch_vlog0001', 'Vlog', 'rappel', 'appli', '2026-12-01T08:00:00+01:00', 9998)").run();
  const avant = tache('tch_vlog0001');
  try {
    const { note, etat } = await confier(t, 'Ajoute un projet vlog où je dois monter et dérusher 5j de vlog', {
      routeur: { demandes: [demande('projets', 'Ajoute un projet vlog où je dois monter et dérusher 5 jours de vlog')] },
      'choix-projets': choix('creer', [], 0.9),
      'params-projets': { titre: 'Vlog', priorite: 'rappel', taches: TACHES_VLOG },
    });
    assert.equal(etat.etat, 'fait');
    assert.equal(etat.actions.length, 11);
    assert.deepEqual(etat.actions.slice(0, 2).map((x) => [x.type, x.domaine, x.libelle]), [
      ['creer_projet', 'projets', 'Projet ajouté : Vlog'], ['creer_tache', 'taches', 'Tâche ajoutée : Dérusher jour 1']]);
    const projet = t.db.prepare("SELECT * FROM projets WHERE titre = 'Vlog'").get();
    assert.equal(projet.priorite, 'rappel');
    const liees = t.db.prepare('SELECT titre, priorite, origine FROM taches WHERE projet_id = ? ORDER BY ordre').all(projet.id);
    assert.equal(liees.length, 10);
    assert.ok(liees.every((x) => x.priorite === 'rappel'));
    assert.deepEqual(liees.map((x) => x.titre).slice(0, 3), ['Dérusher jour 1', 'Monter jour 1', 'Dérusher jour 2']);
    assert.deepEqual(tache('tch_vlog0001'), avant, 'la tâche « Vlog » existante n’est pas modifiée');
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM taches WHERE titre = 'Vlog'").get().n, 1);
    assert.match(etat.phrase, /« Vlog »/);
    assert.match(etat.phrase, /n'y ai pas touché/);
    // Le niveau 1 voit le projet candidat et la tâche proche (doublon à signaler).
    const n1 = appels().find((x) => x.niveau === 'choix-projets').prompt;
    assert.match(n1, /Tâches ouvertes qui ressemblent à la demande :\n\[\{"id":"tch_vlog0001"/);

    // Un seul Annuler défait tout : les tâches puis le projet ; la tâche « Vlog » reste.
    const r = await t.post(`/api/notes/${note.id}/annuler`, {});
    assert.equal(r.statut, 200);
    assert.equal(r.corps.etat, 'annule');
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM projets WHERE titre = 'Vlog'").get().n, 0);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM taches WHERE titre LIKE 'Dérusher%' OR titre LIKE 'Monter%'").get().n, 0);
    assert.deepEqual(tache('tch_vlog0001'), avant);
    assert.equal((await t.post(`/api/notes/${note.id}/annuler`, {})).statut, 409);
  } finally { t.db.prepare("DELETE FROM taches WHERE id = 'tch_vlog0001'").run(); }
});

test('projet puis tâches en deux demandes : le niveau 2 voit le projet créé juste avant et lie les tâches', async () => {
  const { etat } = await confier(t, 'Projet potager et tâches', {
    routeur: { demandes: [demande('projets', 'Ajoute un projet potager'), demande('taches', 'Ajoute les tâches bêcher et semer au projet potager')] },
    'choix-projets': choix('creer'),
    'choix-taches': choix('creer'),
    'params-projets': { titre: 'Potager', echeance: '2026-12-20' },
    'params-taches': { taches: [{ titre: 'Bêcher' }, { titre: 'Semer' }] },
  });
  assert.equal(etat.actions.length, 3);
  const projet = t.db.prepare("SELECT * FROM projets WHERE titre = 'Potager'").get();
  assert.equal(projet.echeance, '2026-12-20');
  // Le niveau 2 des tâches a reçu la liste des projets, dont celui qui vient d'être créé.
  assert.match(appels().find((x) => x.niveau === 'params-taches').prompt, new RegExp(`"id":"${projet.id}","nom":"Potager"`));
  // (le faux ne lie pas : le modèle n'a pas donné projet_id ; ces deux tâches restent libres)
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM taches WHERE projet_id = ?').get(projet.id).n, 0);
  t.db.prepare('DELETE FROM projets WHERE id = ?').run(projet.id);
  t.db.prepare("DELETE FROM taches WHERE titre IN ('Bêcher', 'Semer')").run();
});

test('projets : modifier, terminer, annuler sans emporter les tâches ; id inconnu et date hors table refusés', async () => {
  const projet = (await t.post('/api/projets', { titre: 'Projet à changer', priorite: 'important' })).corps;
  const lie = (await t.post('/api/taches', { titre: 'Tâche du projet', projet_id: projet.id })).corps;
  const { note, etat } = await confier(t, 'Le projet à changer passe en critique', {
    routeur: { demandes: [demande('projets', 'Mets le projet à changer en critique pour le 20 décembre')] },
    'choix-projets': choix('modifier', [projet.id]),
    'params-projets': { priorite: 'critique', echeance: '2026-12-20', prochaine_action: 'Appeler le client' },
  });
  assert.equal(etat.actions[0].libelle, 'Projet modifié : Projet à changer');
  const p = t.db.prepare('SELECT * FROM projets WHERE id = ?').get(projet.id);
  assert.deepEqual([p.priorite, p.echeance, p.prochaine_action], ['critique', '2026-12-20', 'Appeler le client']);
  assert.equal((await t.post(`/api/notes/${note.id}/annuler`, {})).statut, 200);
  const retabli = t.db.prepare('SELECT * FROM projets WHERE id = ?').get(projet.id);
  assert.deepEqual([retabli.priorite, retabli.echeance, retabli.prochaine_action], ['important', null, null]);
  assert.ok(tache(lie.id), 'la tâche liée survit au rétablissement du projet');

  const fini = await confier(t, 'Projet fini', {
    routeur: { demandes: [demande('projets', 'Le projet à changer est terminé')] },
    'choix-projets': choix('terminer', [projet.id]),
  });
  assert.equal(fini.etat.actions[0].libelle, 'Projet terminé : Projet à changer');
  assert.equal(t.db.prepare('SELECT statut FROM projets WHERE id = ?').get(projet.id).statut, 'termine');
  await t.post(`/api/notes/${fini.note.id}/annuler`, {});
  assert.equal(t.db.prepare('SELECT statut FROM projets WHERE id = ?').get(projet.id).statut, 'a_demarrer');
  assert.ok(tache(lie.id));

  const inconnu = await confier(t, 'Projet fantôme fini', {
    routeur: { demandes: [demande('projets', 'Le projet fantôme est terminé')] },
    'choix-projets': choix('terminer', ['prj_inconnu']),
  });
  assert.match(inconnu.etat.ignorees[0].raison, /id inconnu/);
  const hors = await confier(t, 'Nouveau projet en 2028', {
    routeur: { demandes: [demande('projets', 'Ajoute le projet lointain pour mars 2028')] },
    'choix-projets': choix('creer'),
    'params-projets': { titre: 'Lointain', echeance: '2028-03-01' },
  });
  assert.match(hors.etat.ignorees[0].raison, /hors du calendrier/);
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM projets WHERE titre = 'Lointain'").get().n, 0);
  t.db.prepare('DELETE FROM projets WHERE id = ?').run(projet.id);
});

test('Notion : projet + tâches créés par l’assistant passent par l’envoi groupé de l’appli ; Annuler archive tout', async () => {
  const { app, faux, bloc: b } = await appliNotion();
  try {
    const { note, etat } = await confier(app, 'Ajoute un projet vlog avec 5 jours de montage', {
      routeur: { demandes: [demande('projets', 'Ajoute un projet vlog avec 5 jours de montage')] },
      'choix-projets': choix('creer'),
      'params-projets': { titre: 'Vlog', priorite: 'rappel', taches: [1, 2, 3, 4, 5].map((n) => ({ titre: `Monter jour ${n}`, priorite: 'rappel' })) },
    });
    assert.equal(etat.actions.length, 6, JSON.stringify(etat));
    const projet = app.db.prepare("SELECT * FROM projets WHERE titre = 'Vlog'").get();
    assert.ok(projet.notion_id, 'titre du projet envoyé dans Notion');
    const liees = app.db.prepare('SELECT * FROM taches WHERE projet_id = ?').all(projet.id);
    assert.equal(liees.length, 5);
    assert.ok(liees.every((x) => x.notion_id && x.origine === 'agents'), 'cases envoyées, liées');
    const blocs = faux.pages.get(PAGE_OBJECTIFS).blocs;
    const iTitre = blocs.findIndex((x) => x.id === projet.notion_id);
    assert.ok(iTitre >= 0);
    assert.deepEqual(blocs.slice(iTitre + 1, iTitre + 6).map((x) => x.to_do?.rich_text[0].plain_text), [1, 2, 3, 4, 5].map((n) => `Monter jour ${n}`));
    // Aucune case créée une à une avant l'envoi : une seule création groupée (titre + cases) pour tout le projet.
    assert.equal(blocs.filter((x) => x.to_do?.rich_text[0].plain_text.startsWith('Monter jour')).length, 5);

    const r = await app.post(`/api/notes/${note.id}/annuler`, {});
    assert.equal(r.statut, 200);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM projets WHERE titre = 'Vlog'").get().n, 0);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM taches WHERE titre LIKE 'Monter jour%'").get().n, 0);
    assert.equal(b(projet.notion_id).archived, true, 'titre du projet archivé dans Notion');
    for (const l of liees) assert.equal(b(l.notion_id).archived, true, 'case archivée dans Notion');
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM notion_a_archiver').get().n, 0, 'file d’archivage vidée');
  } finally { await app.fermer(); }
});

// ------------------------------------------------------------------ Réglages de l'assistant

test('réglages : modèles de l’assistant et règles personnelles (GET, PUT, validation)', async () => {
  try {
    let r = (await t.get('/api/reglages')).corps.assistant;
    assert.deepEqual([r.modele, r.modele_escalade, r.modele_routeur, r.regles], ['haiku', 'sonnet', 'sonnet', '']);
    assert.deepEqual(r.modeles, ['haiku', 'sonnet', 'opus']);
    assert.equal(r.regles_max, REGLES_PERSO_MAX);
    r = (await t.put('/api/reglages/assistant', { modele: 'sonnet', modele_escalade: 'opus', modele_routeur: 'opus', regles: '  Une séance dure 1 h 30.  ' })).corps.assistant;
    assert.deepEqual([r.modele, r.modele_escalade, r.modele_routeur, r.regles], ['sonnet', 'opus', 'opus', 'Une séance dure 1 h 30.']);
    assert.equal(fs.readFileSync(fichierRegles(), 'utf8'), 'Une séance dure 1 h 30.\n');
    await confier(t, 'Note', { routeur: { demandes: [demande('memoire', 'rien')] } });
    assert.equal(modeleDe(appels()[0]), 'opus');
    assert.match(appels()[0].prompt, /Une séance dure 1 h 30\./);
    // Champ absent : inchangé ; texte vide : règles retirées ; valeurs invalides : 400.
    r = (await t.put('/api/reglages/assistant', { modele: 'haiku' })).corps.assistant;
    assert.deepEqual([r.modele, r.modele_routeur, r.regles], ['haiku', 'opus', 'Une séance dure 1 h 30.']);
    r = (await t.put('/api/reglages/assistant', { regles: '' })).corps.assistant;
    assert.equal(r.regles, '');
    assert.equal(fs.existsSync(fichierRegles()), false);
    assert.equal((await t.put('/api/reglages/assistant', { modele: 'gpt-4' })).statut, 400);
    assert.equal((await t.put('/api/reglages/assistant', { regles: 'x'.repeat(REGLES_PERSO_MAX + 1) })).statut, 400);
    assert.equal((await t.put('/api/reglages/assistant', [])).statut, 400);
  } finally {
    t.db.prepare("DELETE FROM parametres WHERE cle LIKE 'assistant.%'").run();
    fs.rmSync(fichierRegles(), { force: true });
  }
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
