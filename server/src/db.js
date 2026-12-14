// Base SQLite (node:sqlite) : ouverture, schéma, migrations simples par PRAGMA user_version.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = [
  // 1 : schéma initial
  `
  CREATE TABLE projets (
    id TEXT PRIMARY KEY,
    titre TEXT NOT NULL,
    description TEXT,
    priorite TEXT NOT NULL DEFAULT 'important',
    statut TEXT NOT NULL DEFAULT 'a_demarrer',
    echeance TEXT,
    prochaine_action TEXT,
    avancement_manuel INTEGER,
    cree_le TEXT NOT NULL,
    maj_le TEXT NOT NULL
  );
  CREATE TABLE taches (
    id TEXT PRIMARY KEY,
    titre TEXT NOT NULL,
    priorite TEXT NOT NULL DEFAULT 'important',
    fait INTEGER NOT NULL DEFAULT 0,
    fait_le TEXT,
    projet_id TEXT REFERENCES projets(id) ON DELETE CASCADE,
    echeance TEXT,
    duree_min INTEGER,
    note TEXT,
    origine TEXT NOT NULL DEFAULT 'appli',
    cree_le TEXT NOT NULL,
    ordre INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX taches_projet ON taches(projet_id);
  CREATE TABLE idees (
    id TEXT PRIMARY KEY,
    texte TEXT NOT NULL,
    tags TEXT NOT NULL DEFAULT '[]',
    cree_le TEXT NOT NULL,
    archivee INTEGER NOT NULL DEFAULT 0,
    convertie_type TEXT,
    convertie_id TEXT
  );
  CREATE TABLE validations (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    titre TEXT NOT NULL,
    detail TEXT,
    date TEXT,
    heure TEXT,
    heure_fin TEXT,
    lieu TEXT,
    question TEXT NOT NULL,
    statut TEXT NOT NULL DEFAULT 'en_attente',
    repondu_le TEXT,
    non_notifie INTEGER NOT NULL DEFAULT 1,
    source TEXT,
    bilan_date TEXT,
    cree_le TEXT NOT NULL,
    traitee_le TEXT
  );
  CREATE TABLE bilans (
    date TEXT PRIMARY KEY,
    contenu TEXT NOT NULL,
    genere_le TEXT,
    recu_le TEXT NOT NULL,
    lu_le TEXT
  );
  CREATE TABLE evenements (
    id TEXT PRIMARY KEY,
    titre TEXT NOT NULL,
    date TEXT NOT NULL,
    debut TEXT,
    fin TEXT,
    toute_journee INTEGER NOT NULL DEFAULT 0,
    lieu TEXT,
    source TEXT NOT NULL DEFAULT 'manuel',
    flux TEXT,
    uid TEXT
  );
  CREATE INDEX evenements_date ON evenements(date);
  CREATE TABLE vacances (
    id TEXT PRIMARY KEY,
    debut TEXT NOT NULL,
    fin TEXT NOT NULL,
    libelle TEXT
  );
  CREATE TABLE travail_plages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    debut TEXT NOT NULL,
    fin TEXT NOT NULL,
    libelle TEXT
  );
  CREATE INDEX travail_plages_date ON travail_plages(date);
  CREATE TABLE travail_repos (
    date TEXT PRIMARY KEY
  );
  CREATE TABLE parametres (
    cle TEXT PRIMARY KEY,
    valeur TEXT NOT NULL
  );
  `,
  // 2 : liens Notion, jours de travail inconnus, notes pour l'assistant
  `
  ALTER TABLE taches ADD COLUMN notion_id TEXT;
  ALTER TABLE taches ADD COLUMN notion_a_pousser INTEGER NOT NULL DEFAULT 0;
  CREATE UNIQUE INDEX taches_notion ON taches(notion_id) WHERE notion_id IS NOT NULL;
  CREATE TABLE travail_inconnu (
    date TEXT PRIMARY KEY
  );
  CREATE TABLE notes (
    id TEXT PRIMARY KEY,
    texte TEXT NOT NULL,
    cree_le TEXT NOT NULL,
    lue_le TEXT
  );
  CREATE INDEX notes_date ON notes(cree_le);
  `,
  // 3 : assistant qui agit sur les notes (traitement par note, actions et opérations inverses pour annuler)
  `
  CREATE TABLE assistant_notes (
    note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
    etat TEXT NOT NULL,
    ignorees TEXT NOT NULL DEFAULT '[]',
    erreur TEXT,
    debut_le TEXT NOT NULL,
    fin_le TEXT,
    annule_le TEXT
  );
  CREATE TABLE assistant_actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    libelle TEXT NOT NULL,
    inverse TEXT NOT NULL
  );
  CREATE INDEX assistant_actions_note ON assistant_actions(note_id);
  `,
  // 4 : assistant en arbre de décision (domaine, fournisseur d'agenda, case Notion, instantanés avant/après, annulation action par action)
  `
  ALTER TABLE assistant_notes ADD COLUMN demandes TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE assistant_notes ADD COLUMN phrase TEXT;
  ALTER TABLE assistant_actions ADD COLUMN domaine TEXT;
  ALTER TABLE assistant_actions ADD COLUMN fournisseur TEXT;
  ALTER TABLE assistant_actions ADD COLUMN notion_id TEXT;
  ALTER TABLE assistant_actions ADD COLUMN avant TEXT;
  ALTER TABLE assistant_actions ADD COLUMN apres TEXT;
  ALTER TABLE assistant_actions ADD COLUMN annule_le TEXT;
  `,
  // 5 : Google Agenda (compte de service) : lien avec l'événement Google, genre (travail / cours = plages), envoi différé.
  // Pas d'index unique : un événement sur plusieurs jours donne une ligne par jour avec le même google_id.
  `
  ALTER TABLE evenements ADD COLUMN google_id TEXT;
  ALTER TABLE evenements ADD COLUMN google_agenda TEXT;
  ALTER TABLE evenements ADD COLUMN genre TEXT NOT NULL DEFAULT 'evenement';
  ALTER TABLE evenements ADD COLUMN google_a_pousser INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX evenements_google ON evenements(google_agenda, google_id);
  `,
  // 6 : tâches et projets de l'appli envoyés dans la page Notion « Objectifs » (id du bloc, mise à jour à envoyer, blocs à archiver)
  `
  ALTER TABLE projets ADD COLUMN notion_id TEXT;
  ALTER TABLE projets ADD COLUMN notion_a_maj INTEGER NOT NULL DEFAULT 0;
  CREATE UNIQUE INDEX projets_notion ON projets(notion_id) WHERE notion_id IS NOT NULL;
  ALTER TABLE taches ADD COLUMN notion_a_maj INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE notion_a_archiver (
    notion_id TEXT PRIMARY KEY
  );
  `,
];

/** Ouvre (et crée si besoin) la base MONMATIN_DATA/mon-matin.db, applique les migrations. */
export function ouvrirBase(dossierDonnees) {
  fs.mkdirSync(dossierDonnees, { recursive: true });
  const db = new DatabaseSync(path.join(dossierDonnees, 'mon-matin.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const version = db.prepare('PRAGMA user_version').get().user_version;
  for (let i = version; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[i]);
      db.exec(`PRAGMA user_version = ${i + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  return db;
}

const profondeur = new WeakMap();

/** Exécute fn dans une transaction (imbriquée : point de sauvegarde, annulé seul en cas d'erreur). */
export function transaction(db, fn) {
  const n = profondeur.get(db) ?? 0;
  const nom = `sp_${n}`;
  db.exec(n === 0 ? 'BEGIN' : `SAVEPOINT ${nom}`);
  profondeur.set(db, n + 1);
  try {
    const r = fn();
    db.exec(n === 0 ? 'COMMIT' : `RELEASE ${nom}`);
    return r;
  } catch (e) {
    db.exec(n === 0 ? 'ROLLBACK' : `ROLLBACK TO ${nom}; RELEASE ${nom}`);
    throw e;
  } finally {
    profondeur.set(db, n);
  }
}

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
/** Identifiant « prj_xxxxxxxx ». */
export function nouvelId(prefixe) {
  const octets = crypto.randomBytes(8);
  let s = '';
  for (const o of octets) s += ALPHABET[o % ALPHABET.length];
  return `${prefixe}_${s}`;
}

export function lireParametre(db, cle, defaut = null) {
  const ligne = db.prepare('SELECT valeur FROM parametres WHERE cle = ?').get(cle);
  if (!ligne) return defaut;
  try {
    return JSON.parse(ligne.valeur);
  } catch {
    return defaut;
  }
}

export function ecrireParametre(db, cle, valeur) {
  db.prepare('INSERT INTO parametres (cle, valeur) VALUES (?, ?) ON CONFLICT(cle) DO UPDATE SET valeur = excluded.valeur')
    .run(cle, JSON.stringify(valeur));
}

/** Vide toutes les tables (utilisé par le seed). */
export function viderBase(db) {
  transaction(db, () => {
    for (const t of ['taches', 'projets', 'idees', 'validations', 'bilans', 'evenements', 'vacances',
      'travail_plages', 'travail_repos', 'travail_inconnu', 'assistant_actions', 'assistant_notes', 'notes', 'parametres', 'notion_a_archiver']) {
      db.exec(`DELETE FROM ${t}`);
    }
  });
}
