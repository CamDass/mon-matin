// Table de calendrier calculée par le code : l'assistant ne calcule jamais une date, il la lit dans cette table.
import { ajouterJours, JOURS, jourSemaine } from '../dates.js';

export const JOURS_TABLE = 61; // D à D+60

/** Numéro de semaine ISO 8601 d'une date AAAA-MM-JJ. */
export function semaineIso(date) {
  const [a, m, j] = date.split('-').map(Number);
  const d = new Date(Date.UTC(a, m - 1, j));
  const n = (d.getUTCDay() + 6) % 7; // lundi = 0
  d.setUTCDate(d.getUTCDate() - n + 3); // jeudi de la même semaine
  const premierJeudi = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((d - premierJeudi) / 86400000 - 3 + ((premierJeudi.getUTCDay() + 6) % 7)) / 7);
}

const REPERES = ["aujourd'hui", 'demain', 'après-demain'];

/** [{ date, jour, repere, semaine }] de `depuis` à `depuis` + n - 1. */
export function construireCalendrier(depuis, n = JOURS_TABLE) {
  const lignes = [];
  for (let i = 0; i < n; i++) {
    const date = ajouterJours(depuis, i);
    lignes.push({ date, jour: JOURS[jourSemaine(date)], repere: REPERES[i] ?? null, semaine: semaineIso(date) });
  }
  return lignes;
}

/** Table en texte : une ligne par jour « 2026-12-10 | jeudi | demain | semaine 50 ». */
export function tableTexte(calendrier) {
  return calendrier.map((l) => `${l.date} | ${l.jour} | ${l.repere ?? '-'} | semaine ${l.semaine}`).join('\n');
}

/** Dernière date que l'assistant peut choisir (fin de la table). */
export const derniereDate = (calendrier) => calendrier[calendrier.length - 1].date;
