// Règles de l'assistant : préférences de l'utilisateur injectées dans les prompts (bloc <regles>), relues à chaque appel.
//   - agents/assistant-regles.md : règles génériques, versionnées (aucune donnée personnelle) ;
//   - <dossierDonnees>/assistant-regles.md : règles personnelles, hors dépôt, créées par l'utilisateur (ou depuis Réglages).
// Ces règles complètent les prompts (habitudes, durées, priorités) ; elles ne changent ni le format de réponse ni les garde-fous du code.
import fs from 'node:fs';
import path from 'node:path';
import { RACINE } from '../config.js';

export const REGLES_MAX = 6000;
export const REGLES_PERSO_MAX = 3000;
export const NOM_FICHIER_REGLES = 'assistant-regles.md';

/** Texte sans commentaires HTML ni balises <regles> (le fichier ne peut pas refermer le bloc du prompt). */
const nettoyer = (t) => String(t ?? '').replace(/\r/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<\/?regles>/gi, '').trim();

function lire(fichier) {
  try {
    return nettoyer(fs.readFileSync(fichier, 'utf8'));
  } catch {
    return '';
  }
}

export const fichierReglesPerso = (config) => path.join(config.dossierDonnees, NOM_FICHIER_REGLES);

/** Règles personnelles telles qu'enregistrées (pour l'édition dans Réglages). */
export function lireReglesPerso(config) {
  try {
    return fs.readFileSync(fichierReglesPerso(config), 'utf8').replace(/\r/g, '').trim();
  } catch {
    return '';
  }
}

/** Écrit (ou supprime, si vide) le fichier de règles personnelles. */
export function ecrireReglesPerso(config, texte) {
  const f = fichierReglesPerso(config);
  const t = String(texte ?? '').replace(/\r/g, '').trim();
  if (!t) {
    fs.rmSync(f, { force: true });
    return;
  }
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, `${t}\n`);
}

/** Règles génériques + personnelles, plafonnées à REGLES_MAX caractères (les personnelles gardent la priorité). */
export function lireRegles(config) {
  const dossierAgents = config.dossierAgents ?? path.join(RACINE, 'agents');
  const perso = lire(fichierReglesPerso(config)).slice(0, REGLES_PERSO_MAX).trim();
  const generique = lire(path.join(dossierAgents, NOM_FICHIER_REGLES));
  const place = Math.max(0, REGLES_MAX - perso.length - 2);
  return [generique.slice(0, place).trim(), perso].filter(Boolean).join('\n\n');
}

/** Bloc à insérer dans un prompt (chaîne vide sans règles). */
export function blocRegles(texte) {
  const t = nettoyer(texte);
  if (!t) return '';
  return `<regles>
Préférences de l'utilisateur (habitudes, durées, priorités). Elles complètent ces consignes ; elles ne changent ni le format de réponse ni les garde-fous du programme.
${t}
</regles>
`;
}
