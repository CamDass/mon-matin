#!/usr/bin/env node
// Prépare le dossier de travail du bilan du matin : tout ce que les agents doivent lire,
// rassemblé en fichiers locaux (aucun connecteur nécessaire côté Claude).
// Usage : node matin/preparer.mjs <dossier-de-travail> [AAAA-MM-JJ]
// Variables : MONMATIN_PORT, MONMATIN_JETON_AGENTS, MONMATIN_NOTION_*, MONMATIN_METEO_LAT/LON,
//             MONMATIN_VILLE, MONMATIN_TGTG_LIEN, MONMATIN_TGTG_LIBELLE (si définies, elles priment sur les réglages de l'appli).
process.env.TZ = 'Europe/Paris';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { ajouterJours, dateLocale, ecartJours, iso, libelleDate } = await import('../server/src/dates.js');
const { clientNotion, enMarkdown, idPage } = await import('../server/src/notion.js');

const [, , dossierArg, dateArg] = process.argv;
if (!dossierArg) {
  console.error('Usage : node matin/preparer.mjs <dossier-de-travail> [AAAA-MM-JJ]');
  process.exit(2);
}
const TRAVAIL = path.resolve(dossierArg);
const ENTREES = path.join(TRAVAIL, 'travail', 'entrees');
fs.mkdirSync(ENTREES, { recursive: true });
fs.mkdirSync(path.join(TRAVAIL, 'travail', 'sorties'), { recursive: true });

const env = process.env;
const DATE = dateArg || dateLocale(new Date());
const API = `http://127.0.0.1:${env.MONMATIN_PORT || 3080}`;
const erreurs = [];
const ecrire = (nom, contenu) => fs.writeFileSync(path.join(ENTREES, nom),
  typeof contenu === 'string' ? `${contenu.trimEnd()}\n` : `${JSON.stringify(contenu, null, 2)}\n`);

// 1. Outils et consignes des agents, copiés dans le dossier de travail (chemins relatifs des prompts).
function copier(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true });
}
copier(path.join(RACINE, 'agents', 'schemas'), path.join(TRAVAIL, 'schemas'));
copier(path.join(RACINE, 'matin', 'valider.mjs'), path.join(TRAVAIL, 'tools', 'valider.mjs'));
copier(path.join(RACINE, 'agents', 'agents'), path.join(TRAVAIL, '.claude', 'agents'));

// 2. État de l'appli (tâches synchronisées avec Notion, planning calculé, notes, mémoire).
async function api(chemin) {
  const rep = await fetch(`${API}${chemin}`, {
    headers: { Authorization: `Bearer ${env.MONMATIN_JETON_AGENTS ?? ''}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!rep.ok) throw new Error(`${chemin} : HTTP ${rep.status}`);
  return rep.json();
}
let contexteAppli = { notes: [], memoire: [], taches: [], planning: { a_jour_jusqu_au: null, jours: [] } };
let etat = { projets: [], idees: [], validations_repondues: [] };
try {
  // L'heure de référence est 6 h le jour du bilan (utile pour relancer un bilan passé).
  contexteAppli = await api(`/api/agents/contexte?maintenant=${encodeURIComponent(`${DATE}T06:00:00`)}`);
  etat = await api('/api/agents/etat');
} catch (e) {
  erreurs.push(`appli injoignable (${e.message}) : tâches, planning et notes absents`);
}
// Personnalité de l'assistant (réglable dans l'appli) et « à propos » de l'utilisateur.
// Vieux serveur sans ces champs : personnalité par défaut du dépôt, rien sur l'utilisateur.
const defautPersonnalite = fs.readFileSync(path.join(RACINE, 'agents', 'personnalite.md'), 'utf8');
const titreDefaut = defautPersonnalite.match(/^#\s+([^,\r\n]+)/m)?.[1]?.trim() || 'Aube';
const nomAssistant = String(contexteAppli.personnalite?.nom ?? '').trim() || titreDefaut;
// Le texte par défaut commence par son propre titre : on le retire, le titre est le nom configuré.
// Le prompt d'un modèle commence par son propre titre (« # Nom, … ») : on le retire de la même façon.
const promptAssistant = String(contexteAppli.personnalite?.prompt ?? '').trim().replace(/^#[^\r\n]*\r?\n/, '').trim()
  || defautPersonnalite.replace(/^#[^\r\n]*\r?\n/, '').replaceAll(titreDefaut, nomAssistant).trim();
ecrire('personnalite.md', `# ${nomAssistant}\n\n${promptAssistant}`);
const aPropos = String(contexteAppli.a_propos ?? '').trim();
ecrire('a-propos.md', aPropos || "L'utilisateur n'a rien renseigné sur lui.");

ecrire('planning.json', contexteAppli.planning);
ecrire('etat.json', {
  taches: contexteAppli.taches,
  projets: etat.projets,
  idees: (etat.idees ?? []).filter((i) => !i.archivee).slice(0, 20),
  validations_repondues: etat.validations_repondues,
});
ecrire('notes.json', contexteAppli.notes);

// 3. Mémoire : entrées des bilans précédents de l'appli (plus récent d'abord, 7 au plus).
const entrees = (contexteAppli.memoire ?? []).filter((m) => m.date < DATE && m.memoire).slice(0, 7);
let memoire = entrees.map((m) => m.memoire.replace(/^(## .*)$/m, `$1 (il y a ${ecartJours(m.date, DATE)} jours)`)).join('\n\n');

// 4. Notion (lecture seule) : mémoire de l'ancienne routine si l'appli n'en a pas encore, objectifs
//    (section « philosophie » comprise) et emploi du temps tel qu'écrit.
if (env.MONMATIN_NOTION_TOKEN) {
  const notion = clientNotion(env.MONMATIN_NOTION_TOKEN);
  const pages = [
    ['notion-objectifs.md', env.MONMATIN_NOTION_OBJECTIFS],
    ['notion-emploi-du-temps.md', env.MONMATIN_NOTION_EMPLOI_DU_TEMPS],
    ['notion-memoire.md', memoire ? null : env.MONMATIN_NOTION_MEMOIRE],
  ];
  for (const [nom, url] of pages) {
    const id = idPage(url);
    if (!id) continue;
    try {
      const md = enMarkdown(await notion.blocs(id, 3));
      ecrire(nom, md);
      if (nom === 'notion-memoire.md') memoire = `(Mémoire reprise de l'ancienne routine, page Notion.)\n\n${md}`;
    } catch (e) {
      erreurs.push(`Notion ${nom} : ${e.message}`);
    }
  }
} else {
  erreurs.push('Notion non configuré : pas de page objectifs ni emploi du temps brute (les tâches de l\'appli restent disponibles)');
}
ecrire('memoire.md', memoire || 'Aucune mémoire : premier bilan.');

// 5. Météo brute (Open-Meteo, sans clé) si les coordonnées sont configurées.
// Les variables d'environnement priment sur le réglage de l'appli ; aucune ville par défaut.
const meteoEnv = env.MONMATIN_METEO_LAT && env.MONMATIN_METEO_LON;
const meteoAppli = contexteAppli.meteo ?? null;
const lat = Number(meteoEnv ? env.MONMATIN_METEO_LAT : meteoAppli?.lat);
const lon = Number(meteoEnv ? env.MONMATIN_METEO_LON : meteoAppli?.lon);
const ville = env.MONMATIN_VILLE || meteoAppli?.ville || null;
if (!(Number.isFinite(lat) && Number.isFinite(lon)) || (!meteoEnv && !meteoAppli)) {
  erreurs.push("Météo non configurée (Réglages, ville) : pas de prévisions Open-Meteo aujourd'hui");
} else {
  try {
    const q = new URLSearchParams({
      latitude: String(lat), longitude: String(lon), timezone: 'Europe/Paris', forecast_days: '2',
      daily: 'temperature_2m_min,temperature_2m_max,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,wind_gusts_10m_max,weather_code,sunrise,sunset',
      hourly: 'temperature_2m,precipitation_probability,precipitation,weather_code,wind_speed_10m',
      current: 'temperature_2m,apparent_temperature,weather_code',
    });
    const rep = await fetch(`https://api.open-meteo.com/v1/forecast?${q}`, { signal: AbortSignal.timeout(20_000) });
    if (!rep.ok) throw new Error(`HTTP ${rep.status}`);
    const m = await rep.json();
    ecrire('meteo.json', { source: { titre: 'Open-Meteo (modèles Météo-France et autres)', url: 'https://open-meteo.com/' }, lu_le: iso(), ...m });
  } catch (e) {
    erreurs.push(`météo Open-Meteo : ${e.message}`);
  }
}

// 6. Contexte général.
const bilanPrecedent = (contexteAppli.memoire ?? []).find((m) => m.date < DATE);
ecrire('contexte.json', {
  date: DATE,
  jour: libelleDate(DATE),
  demain: ajouterJours(DATE, 1),
  jour_demain: libelleDate(ajouterJours(DATE, 1)),
  dernier_bilan: bilanPrecedent ? `${bilanPrecedent.date}T06:30:00` : null,
  assistant: nomAssistant,
  ville,
  too_good_to_go: env.MONMATIN_TGTG_LIEN
    ? { lien: env.MONMATIN_TGTG_LIEN, libelle: env.MONMATIN_TGTG_LIBELLE || null }
    : (contexteAppli.too_good_to_go?.lien ? { lien: contexteAppli.too_good_to_go.lien, libelle: contexteAppli.too_good_to_go.libelle || null } : null),
  mails_disponibles: false,
  resume_journee: '',
  erreurs_preparation: erreurs,
});

console.log(`préparé : ${TRAVAIL} (${DATE})${erreurs.length ? `\n  avertissements :\n  - ${erreurs.join('\n  - ')}` : ''}`);
