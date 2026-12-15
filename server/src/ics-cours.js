// Flux iCal de type « cours » : titre propre (la matière) et salle.
// Les exports HyperPlanning (Ynov, etc.) mettent dans SUMMARY « Matière - Intervenant - Classes - Type »,
// la salle dans LOCATION et le détail dans DESCRIPTION (« Matière : …\nSalle : …\nMémo : … »).
// Un flux d'un autre format garde son SUMMARY et son LOCATION tels quels.

const CLES = { matiere: 'matière', intervenant: 'intervenant', classes: 'classes?', salle: 'salle', type: 'type', memo: 'mémo' };
const MATIERE_VIDE = /^mati[eè]re à pr[eé]ciser$/i;
const EN_LIGNE = /e-?learning|distanciel|à distance/i;
export const LIEU_EN_LIGNE = 'En ligne';
export const SALLES_AFFICHEES = 2;

/** « Matière : OSINT\nSalle : Salle 207 » → { matiere, intervenant, classes, salle, type, memo } ; null si ce n'est pas du HyperPlanning. */
export function lireDescriptionCours(description) {
  if (!description) return null;
  const res = {};
  for (const ligne of String(description).split('\n')) {
    for (const [nom, motif] of Object.entries(CLES)) {
      const m = new RegExp(`^${motif}\\s*:\\s*(.*)$`, 'i').exec(ligne.trim());
      if (m && m[1].trim()) res[nom] = m[1].trim();
    }
  }
  return res.matiere || res.memo ? res : null;
}

/** Plusieurs salles (« Salle 001, Salle 002, Labo 3, … ») : les deux premières, puis « +N ». */
export function lieuCours(lieu) {
  if (!lieu) return null;
  const salles = String(lieu).split(/\s*,\s*/).filter(Boolean);
  if (salles.length <= SALLES_AFFICHEES) return salles.join(', ') || null;
  return `${salles.slice(0, SALLES_AFFICHEES).join(', ')} +${salles.length - SALLES_AFFICHEES}`;
}

/** Événement d'un flux « cours » → même événement avec le titre de la matière et la salle. */
export function evenementCours(e) {
  const d = lireDescriptionCours(e.description);
  let titre = e.titre;
  if (d) {
    // « Matière à préciser » : le mémo (ex. « ATELIER MENTOR ») dit mieux ce que c'est.
    titre = d.matiere && !MATIERE_VIDE.test(d.matiere) ? d.matiere : (d.memo ?? d.matiere ?? e.titre);
  }
  // Sans salle, un cours « e-learning » ou « distanciel » se suit en ligne.
  const enLigne = d?.type && EN_LIGNE.test(d.type) ? LIEU_EN_LIGNE : null;
  return { ...e, titre, lieu: lieuCours(e.lieu ?? d?.salle ?? null) ?? enLigne };
}
