// Bilans du matin : stockage (SQLite + archive fichier), lecture, ingestion des validations.
import fs from 'node:fs';
import path from 'node:path';
import { transaction } from './db.js';
import { estDate, estHeure, iso } from './dates.js';
import { ErreurHttp } from './router.js';
import { accrocheMeteo, decouperBilan } from './bilan-rubriques.js';

const err = (m) => new ErreurHttp(400, m);

/** Nombre de mots d'un texte. */
export function compterMots(texte) {
  return String(texte ?? '').split(/\s+/).filter(Boolean).length;
}

/**
 * Bilan lu dans Notion : texte sans balises + rubriques + « à venir », calculés à la lecture (le texte stocké reste brut).
 * null pour les autres bilans, ou si la page n'a ni texte ni sujets.
 */
export function lectureNotion(bilan) {
  if (bilan?.source !== 'notion') return null;
  const texte = typeof bilan.podcast?.texte === 'string' ? bilan.podcast.texte : '';
  const sujets = bilan.notion?.sujets;
  const annonces = bilan.notion?.annonces;
  if (!texte.trim() && !sujets?.length && !annonces?.length) return null;
  return decouperBilan({ texte, sujets, annonces, annee: Number(String(bilan.date ?? '').slice(0, 4)) || undefined });
}

/** Texte à lire à voix haute : sans balises pour un bilan Notion, tel quel sinon ; null s'il n'y en a pas. */
export function texteLu(bilan) {
  if (typeof bilan?.podcast?.texte !== 'string' || !bilan.podcast.texte) return null;
  return lectureNotion(bilan)?.texteLu ?? bilan.podcast.texte;
}

/** Phrase d'accroche : « 4 à 9 °C, couvert. 3 éléments à valider. » */
export function accroche(bilan) {
  if (bilan.source === 'notion' && bilan.podcast?.texte) {
    const meteo = accrocheMeteo(lectureNotion(bilan)?.rubriques);
    if (meteo) return meteo;
  }
  if (typeof bilan.accroche === 'string' && bilan.accroche.trim()) return bilan.accroche.trim();
  const morceaux = [];
  const m = bilan.meteo;
  if (m && typeof m.min_c === 'number' && typeof m.max_c === 'number') {
    let meteo = `${Math.round(m.min_c)} à ${Math.round(m.max_c)} °C`;
    if (typeof m.conditions === 'string' && m.conditions.trim()) {
      const c = m.conditions.trim();
      meteo += `, ${c[0].toLocaleLowerCase('fr')}${c.slice(1)}`;
    }
    morceaux.push(`${meteo.replace(/[.\s]+$/, '')}.`);
  }
  const n = Array.isArray(bilan.rappels) ? bilan.rappels.filter((r) => r && r.a_valider).length : 0;
  morceaux.push(n === 0 ? 'Rien à valider.' : n === 1 ? '1 élément à valider.' : `${n} éléments à valider.`);
  return morceaux.join(' ');
}

export function motDuJour(bilan) {
  const mot = bilan.mot_du_jour?.mot?.mot;
  return typeof mot === 'string' && mot.trim() ? mot.trim().toLocaleLowerCase('fr') : null;
}

export function nombreMots(bilan) {
  if (bilan.source === 'notion' && bilan.podcast?.texte) return compterMots(texteLu(bilan));
  if (Number.isInteger(bilan.podcast?.mots)) return bilan.podcast.mots;
  return bilan.podcast?.texte ? compterMots(bilan.podcast.texte) : null;
}

/** Formats audio acceptés pour le podcast, du préféré au moins bon (taille sur iPhone). */
export const FORMATS_AUDIO = ['m4a', 'mp3', 'opus', 'ogg', 'wav'];

/** Fichier audio du podcast d'une date, s'il existe : « 2026-12-04.m4a ». */
export function fichierAudio(dossierDonnees, date) {
  // Un mp3 fabriqué par Azure (accompagné de son marqueur <date>.json) passe avant tout vieux fichier d'un autre format.
  const dossier = path.join(dossierDonnees, 'audio');
  if (fs.existsSync(path.join(dossier, `${date}.mp3`)) && fs.existsSync(path.join(dossier, `${date}.json`))) return `${date}.mp3`;
  for (const ext of FORMATS_AUDIO) {
    if (fs.existsSync(path.join(dossierDonnees, 'audio', `${date}.${ext}`))) return `${date}.${ext}`;
  }
  return null;
}

/** Bilan complet renvoyé à l'appli : contenu + lu_le, et podcast.audio_url si le fichier audio existe. */
export function bilanSortie(ligne, dossierDonnees, { etatAudio = null, musique = null } = {}) {
  let bilan;
  try {
    bilan = JSON.parse(ligne.contenu);
  } catch {
    bilan = { date: ligne.date, erreurs: ['bilan stocké illisible'] };
  }
  const audio = fichierAudio(dossierDonnees, ligne.date);
  if (audio) {
    bilan.podcast = { ...(bilan.podcast ?? {}), audio_url: `/audio/${audio}` };
    const m = musique?.(ligne.date);
    if (m?.url) bilan.podcast.audio_musique_url = m.url;
    else if (m?.etat) bilan.podcast.musique_etat = m.etat;
  } else if (etatAudio && bilan.podcast?.texte) {
    // 'en_preparation' | 'echec' | null : l'appli affiche « Audio en préparation… » et garde la voix du téléphone.
    const etat = etatAudio(bilan, ligne.date);
    if (etat) bilan.podcast = { ...bilan.podcast, audio_etat: etat };
  }
  const lecture = lectureNotion(bilan);
  if (lecture) {
    if (lecture.texteLu) bilan.podcast = { ...(bilan.podcast ?? {}), texte: lecture.texteLu, mots: compterMots(lecture.texteLu) };
    if (lecture.rubriques.length) bilan.rubriques = lecture.rubriques;
    if (lecture.venir.length) bilan.venir = lecture.venir;
    const meteo = lecture.texteLu ? accrocheMeteo(lecture.rubriques) : null;
    if (meteo) bilan.accroche = meteo;
  }
  bilan.lu_le = ligne.lu_le ?? null;
  return bilan;
}

export function lireBilan(db, date) {
  return db.prepare('SELECT * FROM bilans WHERE date = ?').get(date) ?? null;
}

export function dernierBilan(db) {
  return db.prepare('SELECT * FROM bilans ORDER BY date DESC LIMIT 1').get() ?? null;
}

export function listerBilans(db) {
  return db.prepare('SELECT * FROM bilans ORDER BY date DESC LIMIT 60').all().map((l) => {
    let b = {};
    try { b = JSON.parse(l.contenu); } catch { /* illisible */ }
    return { date: l.date, genere_le: l.genere_le ?? null, lu_le: l.lu_le ?? null, accroche: accroche(b), mot_du_jour: motDuJour(b) };
  });
}

/** Marque un bilan comme lu (garde la première lecture). */
export function marquerLu(db, date, quand = iso()) {
  const l = lireBilan(db, date);
  if (!l) return null;
  if (l.lu_le) return l.lu_le;
  db.prepare('UPDATE bilans SET lu_le = ? WHERE date = ?').run(quand, date);
  return quand;
}

/** Validation sommaire d'un bilan reçu des agents. */
export function verifierBilan(b) {
  if (b === null || typeof b !== 'object' || Array.isArray(b)) throw err('le bilan doit être un objet JSON');
  if (!estDate(b.date)) throw err('« date » doit être une date AAAA-MM-JJ valide');
  if (typeof b.genere_le !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(b.genere_le)) {
    throw err('« genere_le » doit être un horodatage ISO 8601');
  }
  if (b.podcast !== undefined && (b.podcast === null || typeof b.podcast !== 'object' || typeof b.podcast.texte !== 'string')) {
    throw err('« podcast.texte » doit être une chaîne');
  }
  if (b.bilan_rapide !== undefined && (b.bilan_rapide === null || typeof b.bilan_rapide.markdown !== 'string')) {
    throw err('« bilan_rapide.markdown » doit être une chaîne');
  }
  for (const champ of ['rappels', 'dates_detectees', 'decisions_dates', 'taches', 'projets', 'erreurs']) {
    if (b[champ] !== undefined && !Array.isArray(b[champ])) throw err(`« ${champ} » doit être une liste`);
  }
  for (const r of b.rappels ?? []) {
    if (!r || typeof r !== 'object') throw err('« rappels » : chaque rappel doit être un objet');
    if (r.a_valider) {
      if (typeof r.id !== 'string' || !r.id.trim() || r.id.length > 100) throw err('« rappels[].id » obligatoire (100 caractères max)');
      if (typeof r.texte !== 'string' || !r.texte.trim()) throw err(`rappel « ${r.id} » : « texte » obligatoire`);
      if (r.date !== undefined && r.date !== null && !estDate(r.date)) throw err(`rappel « ${r.id} » : date invalide`);
      if (r.heure !== undefined && r.heure !== null && !estHeure(r.heure)) throw err(`rappel « ${r.id} » : heure invalide`);
    }
  }
  return b;
}

const TYPES_SOURCE = new Set(['gmail', 'agents', 'appli']);

/** Validation (ligne) tirée d'un rappel à valider. */
function validationDepuisRappel(bilan, r) {
  const dd = r.lie_a ? (bilan.dates_detectees ?? []).find((d) => d && d.id === r.lie_a) : null;
  const decision = dd ? (bilan.decisions_dates ?? []).find((d) => d && d.date_id === dd.id) : null;
  let type = 'rappel';
  if (decision?.statut === 'question_utilisateur') type = 'question';
  else if (decision?.statut === 'rappel_a_valider') type = 'rappel';
  else if (dd) type = 'date';

  let source = { type: 'agents' };
  if (dd?.source && typeof dd.source === 'object') {
    source = { type: TYPES_SOURCE.has(dd.source.type) ? dd.source.type : 'agents' };
    if (typeof dd.source.ref === 'string') source.ref = dd.source.ref;
    if (typeof dd.source.expediteur === 'string') source.expediteur = dd.source.expediteur;
  }
  const heureValide = (h) => (estHeure(h) ? h : null);
  const dateValide = (d) => (estDate(d) ? d : null);
  return {
    id: r.id.trim(),
    type,
    titre: (dd?.titre || r.texte).trim().slice(0, 300),
    detail: dd ? r.texte.trim() : (typeof r.detail === 'string' ? r.detail : null),
    date: dateValide(r.date) ?? dateValide(dd?.date) ?? null,
    heure: heureValide(r.heure) ?? heureValide(dd?.heure) ?? null,
    heure_fin: heureValide(r.heure_fin) ?? heureValide(dd?.heure_fin) ?? null,
    lieu: typeof dd?.lieu === 'string' ? dd.lieu : null,
    question: typeof r.question === 'string' && r.question.trim() ? r.question.trim() : 'Garder ce rappel ?',
    non_notifie: r.notification?.envoyee ? 0 : 1,
    source: JSON.stringify(source),
    bilan_date: bilan.date,
  };
}

/**
 * Enregistre un bilan (remplace celui de la même date, garde sa lecture), écrit l'archive
 * MONMATIN_DATA/bilans/AAAA-MM-JJ.json et crée les validations. → { date, validations_creees }
 */
export function ingererBilan(db, dossierDonnees, bilan, maintenant = new Date()) {
  verifierBilan(bilan);
  const { lu_le: _ignore, ...propre } = bilan;
  const quand = iso(maintenant);
  let creees = 0;
  transaction(db, () => {
    db.prepare(`INSERT INTO bilans (date, contenu, genere_le, recu_le) VALUES (?, ?, ?, ?)
      ON CONFLICT(date) DO UPDATE SET contenu = excluded.contenu, genere_le = excluded.genere_le, recu_le = excluded.recu_le`)
      .run(propre.date, JSON.stringify(propre), propre.genere_le, quand);
    const existe = db.prepare('SELECT statut FROM validations WHERE id = ?');
    const inserer = db.prepare(`INSERT INTO validations (id, type, titre, detail, date, heure, heure_fin, lieu, question, statut,
      non_notifie, source, bilan_date, cree_le) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'en_attente', ?, ?, ?, ?)`);
    const maj = db.prepare(`UPDATE validations SET type = ?, titre = ?, detail = ?, date = ?, heure = ?, heure_fin = ?, lieu = ?,
      question = ?, non_notifie = ?, source = ?, bilan_date = ? WHERE id = ? AND statut = 'en_attente'`);
    for (const r of propre.rappels ?? []) {
      if (!r?.a_valider) continue;
      const v = validationDepuisRappel(propre, r);
      const ligne = existe.get(v.id);
      if (!ligne) {
        inserer.run(v.id, v.type, v.titre, v.detail, v.date, v.heure, v.heure_fin, v.lieu, v.question, v.non_notifie, v.source, v.bilan_date, quand);
        creees++;
      } else if (ligne.statut === 'en_attente') {
        // Toujours en attente : on rafraîchit le contenu. Une validation répondue n'est jamais touchée.
        maj.run(v.type, v.titre, v.detail, v.date, v.heure, v.heure_fin, v.lieu, v.question, v.non_notifie, v.source, v.bilan_date, v.id);
      }
    }
  });
  try {
    const dossier = path.join(dossierDonnees, 'bilans');
    fs.mkdirSync(dossier, { recursive: true });
    fs.writeFileSync(path.join(dossier, `${propre.date}.json`), `${JSON.stringify(propre, null, 2)}\n`);
  } catch (e) {
    console.error(`archive du bilan ${propre.date} impossible : ${e.message}`);
  }
  return { date: propre.date, validations_creees: creees };
}
