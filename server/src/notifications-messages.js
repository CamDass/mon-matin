// Textes des notifications, tirés des projets et des tâches en cours. Fonctions pures.
// Chaque message : { titre, corps, url, tag }. `url` est relative à l'appli.

export const TITRES_MOTIVATION = [
  "J'espère que tu travailles 👀",
  'Petit contrôle surprise',
  'Tiens, un créneau libre…',
  'Je dis ça, je dis rien',
  'Toc toc, c’est ta liste',
  'Allez, 20 minutes ?',
  'Alors, ça avance ?',
  'Le canapé attendra',
];

const LONGUEUR_NOM = 70;
const court = (t) => {
  const s = String(t ?? '').replace(/\s+/g, ' ').trim();
  return s.length > LONGUEUR_NOM ? `${s.slice(0, LONGUEUR_NOM - 1).trimEnd()}…` : s;
};
const majuscule = (s) => (s ? s[0].toLocaleUpperCase('fr') + s.slice(1) : s);
const tirer = (liste, hasard) => liste[Math.min(liste.length - 1, Math.floor(hasard() * liste.length))];

/** « le projet HTB », sans doubler le mot quand le titre commence déjà par « Projet ». */
const nomProjet = (titre) => (/^projet\b/i.test(titre) ? court(titre) : `le projet ${court(titre)}`);

function phrasesProjet(p, maintenant) {
  const titre = court(p.titre);
  const phrases = [
    `${majuscule(nomProjet(p.titre))} attend toujours.`,
    `${titre} ne va pas avancer tout seul.`,
  ];
  if (p.prochaine_action) phrases.push(`Prochaine étape pour ${titre} : ${court(p.prochaine_action)}`);
  if (p.avancement > 0 && p.avancement < 100) phrases.push(`${titre} en est à ${p.avancement} %. On continue ?`);
  const jours = Math.floor((maintenant - new Date(p.maj_le)) / 86_400_000);
  if (jours >= 3) phrases.push(`${jours} jours sans toucher à ${titre}. Ça te manque ?`);
  return phrases;
}

const phrasesTache = (t) => [
  `« ${court(t.titre)} » est toujours sur ta liste.`,
  `Et « ${court(t.titre)} », on en parle ?`,
  `« ${court(t.titre)} » se coche quand tu veux. Maintenant, par exemple.`,
];

/**
 * Message de motivation sur un projet en cours ou une tâche à faire ; null s'il n'y a rien à rappeler.
 * `recents` : clés des derniers sujets cités (évités tant qu'il en reste d'autres). → message + { cle }
 */
export function messageMotivation({ projets = [], taches = [], recents = [], dernierTitre = null, maintenant = new Date(), hasard = Math.random }) {
  const sujets = [
    ...projets.map((p) => ({ cle: `projet:${p.id}`, url: `./#/projets/${encodeURIComponent(p.id)}`, phrases: () => phrasesProjet(p, maintenant) })),
    ...taches.map((t) => ({ cle: `tache:${t.id}`, url: './#/projets', phrases: () => phrasesTache(t) })),
  ];
  if (!sujets.length) return null;
  const neufs = sujets.filter((s) => !recents.includes(s.cle));
  const sujet = tirer(neufs.length ? neufs : sujets, hasard);
  return {
    titre: tirer(TITRES_MOTIVATION.filter((t) => t !== dernierTitre), hasard),
    corps: tirer(sujet.phrases(), hasard),
    url: sujet.url,
    tag: 'motivation',
    cle: sujet.cle,
  };
}

export function messageBilan({ audio, aValider = 0 }) {
  const suite = aValider ? ` ${aValider} chose${aValider > 1 ? 's' : ''} à valider.` : '';
  return {
    titre: 'Ton bilan est prêt ☀️',
    corps: `${audio ? 'Il n’y a plus qu’à l’écouter.' : 'Il n’y a plus qu’à le lire.'}${suite}`,
    url: './#/bilan',
    tag: 'bilan',
  };
}

/** « « A », « B » et 3 autres » */
function enumerer(elements, max = 2) {
  const noms = elements.slice(0, max).map((e) => `« ${court(e.titre)} »`).join(', ');
  const reste = elements.length - max;
  return reste > 0 ? `${noms} et ${reste} autre${reste > 1 ? 's' : ''}` : noms;
}

export function messageEcheances({ aujourdhui = [], demain = [] }) {
  const parties = [];
  if (aujourdhui.length) parties.push(`Aujourd’hui : ${enumerer(aujourdhui)}.`);
  if (demain.length) parties.push(`Demain : ${enumerer(demain)}.`);
  if (!parties.length) return null;
  return { titre: 'Échéances en vue ⏰', corps: parties.join(' '), url: './#/projets', tag: 'echeances' };
}

/** `retards` : éléments { titre, jours }, le plus ancien en premier. */
export function messageRetard(retards = []) {
  if (!retards.length) return null;
  const [premier, ...autres] = retards;
  const suite = autres.length ? ` Et ${autres.length} autre${autres.length > 1 ? 's' : ''}.` : '';
  return {
    titre: 'Ça prend du retard',
    corps: `« ${court(premier.titre)} » : ${premier.jours} jour${premier.jours > 1 ? 's' : ''} de retard.${suite}`,
    url: './#/projets',
    tag: 'retard',
  };
}

export const MESSAGE_ESSAI = {
  titre: 'Notification d’essai',
  corps: 'C’est bon, les notifications arrivent sur cet appareil.',
  url: './#/reglages',
  tag: 'essai',
};
