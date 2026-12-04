#!/usr/bin/env node
// Valide le bilan écrit par les agents et le dépose dans l'appli (POST /api/bilans),
// puis marque comme lues les notes laissées à l'assistant prises en compte.
// Usage : node matin/publier.mjs <dossier-de-travail>
process.env.TZ = 'Europe/Paris';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.MONMATIN_SCHEMAS = path.join(RACINE, 'agents', 'schemas');
const { validateFile } = await import('./valider.mjs');

const [, , dossierArg] = process.argv;
if (!dossierArg) {
  console.error('Usage : node matin/publier.mjs <dossier-de-travail>');
  process.exit(2);
}
const TRAVAIL = path.resolve(dossierArg);
const fichier = path.join(TRAVAIL, 'travail', 'sorties', 'bilan.json');
if (!fs.existsSync(fichier)) {
  console.error(`bilan absent : ${fichier}`);
  process.exit(1);
}
const bilan = JSON.parse(fs.readFileSync(fichier, 'utf8'));
const erreurs = validateFile('bilan', bilan);
if (erreurs.length) {
  console.error(`bilan invalide (${erreurs.length}) :\n- ${erreurs.join('\n- ')}`);
  process.exit(1);
}

// Avertissements de préparation (Notion, météo…) ajoutés aux erreurs visibles dans l'appli.
try {
  const ctx = JSON.parse(fs.readFileSync(path.join(TRAVAIL, 'travail', 'entrees', 'contexte.json'), 'utf8'));
  // Les agents reprennent souvent ces avertissements en les reformulant : on compare sur le début normalisé.
  const cle = (e) => String(e).toLocaleLowerCase('fr').normalize('NFD').replace(/[^a-z]/g, '').slice(0, 24);
  const deja = new Set((bilan.erreurs ?? []).map(cle));
  for (const e of ctx.erreurs_preparation ?? []) if (!deja.has(cle(e))) (bilan.erreurs ??= []).push(e);
} catch { /* contexte absent : rien à ajouter */ }
// Heure réelle de fin de rédaction (les agents recopient parfois l'heure de l'exemple du prompt).
{
  const maintenant = new Date();
  const decalage = -maintenant.getTimezoneOffset();
  const p = (n) => String(Math.abs(n)).padStart(2, '0');
  const local = new Date(maintenant.getTime() + decalage * 60_000).toISOString().slice(0, 19);
  bilan.genere_le = `${local}${decalage >= 0 ? '+' : '-'}${p(Math.trunc(decalage / 60))}:${p(decalage % 60)}`;
}
if (typeof bilan.podcast?.texte === 'string') bilan.podcast.mots = bilan.podcast.texte.split(/\s+/).filter(Boolean).length;

const API = `http://127.0.0.1:${process.env.MONMATIN_PORT || 3080}`;
const enTetes = { Authorization: `Bearer ${process.env.MONMATIN_JETON_AGENTS ?? ''}`, 'Content-Type': 'application/json' };
const rep = await fetch(`${API}/api/bilans`, { method: 'POST', headers: enTetes, body: JSON.stringify(bilan), signal: AbortSignal.timeout(30_000) });
const corps = await rep.json().catch(() => ({}));
if (!rep.ok) {
  console.error(`dépôt refusé : HTTP ${rep.status} ${corps.erreur ?? ''}`);
  process.exit(1);
}

// Notes prises en compte : celles que la synthèse cite, sinon toutes celles lues ce matin.
let ids = Array.isArray(bilan.notes_lues) ? bilan.notes_lues : null;
if (!ids) {
  try { ids = JSON.parse(fs.readFileSync(path.join(TRAVAIL, 'travail', 'entrees', 'notes.json'), 'utf8')).map((n) => n.id); } catch { ids = []; }
}
if (ids.length) {
  await fetch(`${API}/api/agents/notes/lues`, { method: 'POST', headers: enTetes, body: JSON.stringify({ ids }) }).catch(() => {});
}
// Réponses Oui / Non de l'appli prises en compte.
if (Array.isArray(bilan.inbox_appliquee) && bilan.inbox_appliquee.length) {
  await fetch(`${API}/api/agents/validations/traitees`, { method: 'POST', headers: enTetes, body: JSON.stringify({ ids: bilan.inbox_appliquee }) }).catch(() => {});
}
fs.writeFileSync(path.join(TRAVAIL, 'travail', 'sorties', 'podcast.txt'), `${bilan.podcast?.texte ?? ''}\n`);
console.log(`bilan du ${bilan.date} déposé : ${bilan.podcast?.mots ?? 0} mots, ${corps.validations_creees ?? 0} à valider, ${ids.length} notes lues`);
