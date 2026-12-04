// Mise en place des pages Notion pour quelqu'un qui part de zéro (ou presque) :
// retrouve les pages Objectifs, Emploi du temps et Mémoire, et crée celles qui manquent,
// au bon format pour lireObjectifs / lireEmploiDuTemps. Utilisé par deploy/notion-init.mjs.
import { JOURS, MOIS, ajouterJours, dateLocale, jourSemaine } from './dates.js';
import { idPage } from './notion.js';

export const PAGES = {
  objectifs: { variable: 'MONMATIN_NOTION_OBJECTIFS', titre: 'Objectifs', emoji: '🎯', alias: ['objectif', 'objectifs'] },
  emploiDuTemps: { variable: 'MONMATIN_NOTION_EMPLOI_DU_TEMPS', titre: 'Emploi du temps', emoji: '🗓️', alias: ['emploi du temps', 'planning', 'planning de travail'] },
  memoire: { variable: 'MONMATIN_NOTION_MEMOIRE', titre: 'Mémoire', emoji: '🧠', alias: ['memoire', 'memoire de kron', 'memoire kron'] },
};

/** « Mémoire de Kron » → « memoire de kron » (comparaison des titres ; l'ancien titre reste reconnu). */
export const normaliser = (t) => String(t ?? '').toLocaleLowerCase('fr').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

const majuscule = (s) => s.charAt(0).toLocaleUpperCase('fr') + s.slice(1);
const texte = (contenu, annotations) => [{ type: 'text', text: { content: contenu }, ...(annotations ? { annotations } : {}) }];
const bloc = (type, contenu, extra = {}) => ({ object: 'block', type, [type]: { rich_text: texte(contenu), ...extra } });
const aide = (contenu) => ({ object: 'block', type: 'paragraph', paragraph: { rich_text: texte(contenu, { italic: true }) } });

/** « 2026-12-01 » → « Mardi 1er décembre » ; avec annee : « mardi 1er décembre 2026 ». */
function dateLongue(date, { annee = false, capitale = true } = {}) {
  const [a, m, j] = date.split('-').map(Number);
  const jour = JOURS[jourSemaine(date)];
  const s = `${jour} ${j === 1 ? '1er' : j} ${MOIS[m - 1]}${annee ? ` ${a}` : ''}`;
  return capitale ? majuscule(s) : s;
}

/** Contenu des pages créées. Le planning commence au lundi de la semaine de `maintenant`. */
export function modelesPages(maintenant = new Date()) {
  const aujourdhui = dateLocale(maintenant);
  const lundi = ajouterJours(aujourdhui, -((jourSemaine(aujourdhui) + 6) % 7));
  const semaine = Array.from({ length: 7 }, (_, i) => ajouterJours(lundi, i));
  return {
    objectifs: [
      aide("Une case à cocher = une tâche dans l'appli Mon matin. Coche ici ou dans l'appli : les deux restent synchronisés (toutes les 10 minutes). Supprime une case pour retirer la tâche."),
      bloc('heading_2', 'Critique'),
      aide("Ce qui ne peut pas attendre. L'assistant te le rappelle chaque matin jusqu'à ce que ce soit coché."),
      bloc('heading_2', 'Important'),
      aide('À faire dans la semaine.'),
      bloc('heading_2', "S'en rappeler"),
      aide('Rappels sans urgence.'),
      bloc('heading_2', 'Philosophie'),
      aide("Ta ligne de conduite du moment, en quelques phrases. L'assistant la lit chaque matin."),
    ],
    emploiDuTemps: [
      aide("Ton planning de travail, recopié dans l'agenda de l'appli toutes les 10 minutes. Une puce par jour (« Lundi 7 : 09:30 à 12:30 et 14h à 17h », « repos », « inconnu »), ou une puce pour plusieurs jours (« Jeudi 3 au dimanche 6 décembre : inconnu »). Mets à jour la date ci-dessous à chaque nouveau planning : au-delà, l'appli considère le travail comme inconnu."),
      bloc('paragraph', `À jour jusqu'au : ${dateLongue(semaine[6], { annee: true, capitale: false })}`),
      bloc('heading_2', 'Travail'),
      bloc('paragraph', `Planning de travail du ${dateLongue(semaine[0], { capitale: false })} au ${dateLongue(semaine[6], { capitale: false })}`),
      ...semaine.map((d) => bloc('bulleted_list_item', `${dateLongue(d)} : inconnu`)),
      bloc('heading_2', 'Vacances'),
      aide("Une puce par période, par exemple « 19 décembre au 3 janvier : Vacances de Noël ». Pas de cours pendant ces dates."),
    ],
    memoire: [
      aide("Lue seulement avant le tout premier bilan de l'appli. Écris ici ce que l'assistant doit savoir pour ton premier matin (ce qui s'est passé récemment, ce que tu veux qu'il surveille). Ensuite, sa mémoire est tenue par l'appli."),
    ],
  };
}

/** Titre d'une page renvoyée par l'API (propriété de type title). */
export function titrePage(page) {
  const prop = Object.values(page?.properties ?? {}).find((p) => p?.type === 'title');
  return (prop?.title ?? []).map((t) => t.plain_text ?? t.text?.content ?? '').join('');
}

const correspond = (cle, titre) => PAGES[cle].alias.includes(normaliser(titre));

/** Pages accessibles à l'intégration (recherche Notion), éventuellement filtrées par texte. */
export async function chercherPages(client, requete = '') {
  const res = await client.appel('POST', '/search', {
    ...(requete ? { query: requete } : {}),
    filter: { property: 'object', value: 'page' },
    page_size: 50,
  });
  return (res?.results ?? []).filter((p) => !p.archived && !p.in_trash).map((p) => ({ id: p.id, titre: titrePage(p), url: p.url, parent: p.parent }));
}

/**
 * Retrouve ou crée les trois pages.
 * - `existants` : { objectifs, emploiDuTemps, memoire } → adresses déjà configurées (vérifiées, jamais remplacées).
 * - `parent` : page sous laquelle créer ce qui manque (partagée avec l'intégration).
 * - `choisirParent(pages)` : appelé si un parent est nécessaire et absent ; renvoie un id ou null.
 * → { pages: { cle: { id, url, titre, etat: 'configuree'|'trouvee'|'creee' } }, parent, erreurs[] }
 */
export async function preparerPagesNotion({ client, existants = {}, parent = null, choisirParent = null, maintenant = new Date() }) {
  const pages = {};
  const erreurs = [];

  // 1. Pages déjà configurées : on vérifie seulement qu'elles sont accessibles.
  for (const cle of Object.keys(PAGES)) {
    const id = idPage(existants[cle]);
    if (!id) continue;
    try {
      const p = await client.appel('GET', `/pages/${id}`);
      pages[cle] = { id: p.id, url: p.url, titre: titrePage(p), etat: 'configuree' };
    } catch (e) {
      erreurs.push(e.statut === 404
        ? `${PAGES[cle].titre} : la page configurée n'est pas partagée avec l'intégration (••• → Connexions → ajouter l'intégration)`
        : `${PAGES[cle].titre} : ${e.message}`);
      pages[cle] = null; // configurée mais inaccessible : ne pas en créer une seconde
    }
  }
  const manquantes = () => Object.keys(PAGES).filter((c) => pages[c] === undefined);
  if (!manquantes().length) return { pages, parent, erreurs };

  // 2. Pages du même nom déjà partagées avec l'intégration.
  let parentId = idPage(parent);
  if (parentId) {
    const enfants = await client.blocs(parentId, 0);
    for (const b of enfants) {
      if (b.type !== 'child_page') continue;
      const cle = manquantes().find((c) => correspond(c, b.child_page?.title));
      if (cle) pages[cle] = { id: b.id, url: `https://www.notion.so/${b.id.replace(/-/g, '')}`, titre: b.child_page.title, etat: 'trouvee' };
    }
  } else {
    const accessibles = await chercherPages(client);
    for (const cle of manquantes()) {
      const memes = accessibles.filter((p) => correspond(cle, p.titre));
      if (memes.length === 1) pages[cle] = { id: memes[0].id, url: memes[0].url, titre: memes[0].titre, etat: 'trouvee' };
    }
    if (manquantes().length) {
      parentId = idPage(choisirParent ? await choisirParent(accessibles) : null);
      if (!parentId) {
        erreurs.push(accessibles.length
          ? `pour créer ${manquantes().map((c) => `« ${PAGES[c].titre} »`).join(', ')}, indique la page où les ranger : --parent <adresse d'une page partagée avec l'intégration>`
          : "l'intégration ne voit aucune page : dans Notion, crée une page (par exemple « Mon matin »), puis ••• → Connexions → ajoute l'intégration, et relance avec --parent <adresse de cette page>");
        return { pages, parent: null, erreurs };
      }
    }
  }

  // 3. Création de ce qui manque encore, au format attendu par l'appli.
  const modeles = modelesPages(maintenant);
  for (const cle of manquantes()) {
    const def = PAGES[cle];
    try {
      const p = await client.appel('POST', '/pages', {
        parent: { type: 'page_id', page_id: parentId },
        icon: { type: 'emoji', emoji: def.emoji },
        properties: { title: { title: texte(def.titre) } },
        children: modeles[cle],
      });
      pages[cle] = { id: p.id, url: p.url, titre: def.titre, etat: 'creee' };
    } catch (e) {
      erreurs.push(`${def.titre} : création impossible (${e.message})`);
    }
  }
  return { pages, parent: parentId, erreurs };
}
