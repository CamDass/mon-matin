// Signaux calculés par le code sur le texte d'une demande : le jour ou l'heure sont-ils dits ? (garde-fou et escalade).
const normaliser = (t) => String(t ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’‘]/g, "'");

const MOIS = 'janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre';
const JOUR_NOMME = new RegExp(`\\b(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|demain|apres-demain|apres demain|aujourd'?hui|`
  + `semaine (?:prochaine|derniere)|dans \\d+ (?:jours?|semaines?|mois)|\\d{1,2}(?:er)? (?:${MOIS})|\\d{1,2}[/.]\\d{1,2}|\\d{4}-\\d{2}-\\d{2}|le \\d{1,2}(?:er)?)\\b`);
const HEURE = /\b(\d{1,2}\s?(?:h|:)\s?\d{0,2}|midi|minuit)\b/;
const VAGUE = /\b(apres|avant|tout a l'heure|ce soir|ce matin|cet apres-midi|plus tard|a la sortie|en sortant|au retour|en rentrant|une fois|quand)\b/;

/** Un jour précis (jour de la semaine, demain, date…) figure dans le texte. « ce soir » et « après les cours » n'en sont pas. */
export const jourExplicite = (texte) => JOUR_NOMME.test(normaliser(texte));
export const heureExplicite = (texte) => HEURE.test(normaliser(texte));

/**
 * Création d'agenda dont la date ou l'heure ne figure pas dans le texte (« après les cours », « tout à l'heure », « ce soir ») :
 * le modèle doit la déduire, le code le sait (escalade vers un modèle plus fort).
 */
export function dateOuHeureImplicite(texte) {
  const t = normaliser(texte);
  return !jourExplicite(t) || (VAGUE.test(t) && !heureExplicite(t));
}
