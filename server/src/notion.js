// Client Notion minimal (API REST officielle, jeton d'intégration interne) et lecture des pages
// « objectif » et « Emploi du temps » de l'utilisateur. Aucune dépendance : fetch natif.
import { MOIS, JOURS, estDate } from './dates.js';

export const VERSION_API = '2022-06-28';
const BASE = 'https://api.notion.com/v1';
const DELAI_MS = 20_000;

/** Identifiant de page (UUID avec tirets) depuis une URL Notion ou un identifiant brut. */
export function idPage(valeur) {
  const s = String(valeur ?? '').trim();
  const brut = /([0-9a-f]{32})(?:[?#].*)?$/i.exec(s.replace(/-/g, ''))?.[1];
  if (!brut) return null;
  const h = brut.toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Client REST. `options.fetch` permet aux tests de simuler Notion. */
export function clientNotion(jeton, options = {}) {
  const lire = options.fetch ?? globalThis.fetch;
  async function appel(methode, chemin, corps) {
    const rep = await lire(`${BASE}${chemin}`, {
      method: methode,
      headers: {
        Authorization: `Bearer ${jeton}`,
        'Notion-Version': VERSION_API,
        ...(corps ? { 'Content-Type': 'application/json' } : {}),
      },
      body: corps ? JSON.stringify(corps) : undefined,
      signal: AbortSignal.timeout(DELAI_MS),
    });
    const texte = await rep.text();
    let json = null;
    try { json = texte ? JSON.parse(texte) : null; } catch { /* réponse non JSON */ }
    if (!rep.ok) {
      const message = json?.message || `HTTP ${rep.status}`;
      const e = new Error(`Notion : ${message}`);
      e.statut = rep.status;
      throw e;
    }
    return json;
  }

  /** Tous les blocs enfants d'un bloc (pagination), avec leurs enfants (profondeur limitée). */
  async function blocs(id, profondeur = 2) {
    const liste = [];
    let curseur;
    do {
      const q = new URLSearchParams({ page_size: '100' });
      if (curseur) q.set('start_cursor', curseur);
      const page = await appel('GET', `/blocks/${id}/children?${q}`);
      liste.push(...(page.results ?? []));
      curseur = page.has_more ? page.next_cursor : null;
    } while (curseur);
    if (profondeur > 0) {
      for (const b of liste) {
        if (b.has_children && b.type !== 'child_page' && b.type !== 'child_database') {
          b.enfants = await blocs(b.id, profondeur - 1);
        }
      }
    }
    return liste;
  }

  return {
    appel,
    blocs,
    /** Coche ou décoche un bloc to_do. */
    cocher: (id, coche) => appel('PATCH', `/blocks/${id}`, { to_do: { checked: !!coche } }),
    /** Archive un bloc (équivalent de la corbeille de Notion) ou le restaure (`archive: false`). */
    archiver: (id, archive = true) => appel('PATCH', `/blocks/${id}`, { archived: !!archive }),
    /** Change le texte et/ou l'état d'une case. */
    majCase: (id, { titre, coche, couleur } = {}) => appel('PATCH', `/blocks/${id}`, {
      to_do: {
        ...(titre !== undefined ? { rich_text: [{ type: 'text', text: { content: titre } }] } : {}),
        ...(coche !== undefined ? { checked: !!coche } : {}),
        ...(couleur !== undefined ? { color: couleur } : {}),
      },
    }),
    /** Change le texte et/ou la couleur d'un titre (`type` : heading_2, heading_3…). */
    majTitre: (id, type, { texte, couleur } = {}) => appel('PATCH', `/blocks/${id}`, {
      [type]: {
        ...(texte !== undefined ? { rich_text: [{ type: 'text', text: { content: texte } }] } : {}),
        ...(couleur !== undefined ? { color: couleur } : {}),
      },
    }),
    /** Ajoute des blocs enfants à `parentId`, après le bloc `apres` si fourni (sinon à la fin). → liste des blocs créés. */
    async ajouterEnfants(parentId, enfants, apres) {
      const r = await appel('PATCH', `/blocks/${parentId}/children`, { children: enfants, ...(apres ? { after: apres } : {}) });
      return r?.results ?? [];
    },
  };
}

// ------------------------------------------------------------------ Texte et Markdown

/** Texte brut d'un tableau rich_text. */
export function texteRiche(rt) {
  return (rt ?? []).map((t) => t.plain_text ?? t.text?.content ?? '').join('');
}

/** Couleur dominante d'un bloc : couleur du bloc, sinon première couleur d'annotation. */
export function couleurBloc(b) {
  const contenu = b[b.type] ?? {};
  const propre = contenu.color && contenu.color !== 'default' ? contenu.color : null;
  if (propre) return propre.replace(/_background$/, '');
  const span = (contenu.rich_text ?? []).find((t) => t.annotations?.color && t.annotations.color !== 'default');
  return span ? span.annotations.color.replace(/_background$/, '') : null;
}

/** Page Notion (liste de blocs) → Markdown lisible par les agents. */
export function enMarkdown(blocsListe, retrait = '') {
  const lignes = [];
  for (const b of blocsListe ?? []) {
    const c = b[b.type] ?? {};
    const t = texteRiche(c.rich_text);
    switch (b.type) {
      case 'heading_1': lignes.push(`# ${t}`); break;
      case 'heading_2': lignes.push(`## ${t}`); break;
      case 'heading_3': lignes.push(`### ${t}`); break;
      case 'to_do': lignes.push(`${retrait}- [${c.checked ? 'x' : ' '}] ${t}`); break;
      case 'bulleted_list_item': lignes.push(`${retrait}- ${t}`); break;
      case 'numbered_list_item': lignes.push(`${retrait}1. ${t}`); break;
      case 'quote': lignes.push(`> ${t}`); break;
      case 'callout': lignes.push(`> ${t}`); break;
      case 'divider': lignes.push('---'); break;
      case 'code': lignes.push('```', t, '```'); break;
      case 'toggle': lignes.push(`${retrait}- ${t}`); break;
      case 'child_page': lignes.push(`(sous-page : ${c.title ?? ''})`); break;
      case 'paragraph': lignes.push(t ? `${retrait}${t}` : ''); break;
      default: if (t) lignes.push(`${retrait}${t}`);
    }
    if (b.enfants?.length) lignes.push(enMarkdown(b.enfants, `${retrait}  `));
  }
  return lignes.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ------------------------------------------------------------------ Page « objectif »

export const PRIORITE_COULEUR = { red: 'critique', orange: 'critique', yellow: 'important', brown: 'important', blue: 'rappel', purple: 'rappel', green: 'rappel', gray: 'rappel' };

export function prioriteDepuisTexte(t) {
  const s = t.toLocaleLowerCase('fr');
  if (/critique|urgent/.test(s)) return 'critique';
  if (/important/.test(s)) return 'important';
  if (/rappel|s.en rappeler/.test(s)) return 'rappel';
  return null;
}

const estProjets = (b) => b.type === 'heading_2' && /^projets?$/i.test(texteRiche(b.heading_2.rich_text).trim());

/**
 * Analyse de la page objectifs → { cases, projets }.
 * `cases` : [{ notion_id, titre, priorite, fait, parent_notion_id }] ; `projets` : [{ notion_id, texte }] (les titres de niveau 3
 * sous le titre de niveau 2 « Projets », que l'appli y écrit pour ses projets). `parent_notion_id` = titre de projet au-dessus de la case, sinon null.
 */
export function analyserObjectifs(blocsListe) {
  const cases = [];
  const projets = [];
  let section = null;
  let zoneProjets = false;
  let projetCourant = null;
  const parcourir = (liste) => {
    for (const b of liste ?? []) {
      if (b.type === 'to_do') {
        const titre = texteRiche(b.to_do.rich_text).replace(/\s+/g, ' ').trim();
        if (titre) {
          const couleur = PRIORITE_COULEUR[couleurBloc(b)] ?? null;
          cases.push({ notion_id: b.id, titre: titre.slice(0, 300), priorite: couleur ?? section ?? 'important', fait: !!b.to_do.checked, parent_notion_id: projetCourant });
        }
      } else if (b.type === 'heading_1' || b.type === 'heading_2') {
        zoneProjets = estProjets(b);
        projetCourant = null;
      }
      if (b.type === 'heading_3' && zoneProjets) {
        projetCourant = b.id;
        projets.push({ notion_id: b.id, texte: texteRiche(b.heading_3.rich_text).replace(/\s+/g, ' ').trim() });
      } else if (b.type !== 'to_do' && !estProjets(b)) {
        const t = texteRiche((b[b.type] ?? {}).rich_text).trim();
        if (t && t.length < 40) {
          const p = prioriteDepuisTexte(t) ?? (/^heading/.test(b.type) ? null : PRIORITE_COULEUR[couleurBloc(b)] ?? null);
          if (p) section = p;
        }
      }
      if (b.enfants?.length) parcourir(b.enfants);
    }
  };
  parcourir(blocsListe);
  return { cases, projets };
}

/**
 * Cases à cocher de la page objectifs → [{ notion_id, titre, priorite, fait, parent_notion_id }].
 * Priorité : couleur du texte (rouge, jaune, bleu), sinon intitulé de section le plus proche au-dessus
 * (Critique / Important / S'en rappeler). Les cases sous un titre de niveau 1 ou 2 qui
 * n'est pas une section de priorité (par exemple « philosophie ») gardent la dernière priorité connue.
 * Les titres de projets (niveau 3 sous « Projets ») ne changent jamais la section.
 */
export const lireObjectifs = (blocsListe) => analyserObjectifs(blocsListe).cases;

// ------------------------------------------------------------------ Page « Emploi du temps »

const NOMS_JOURS = new Map(JOURS.map((j, i) => [j, i]));
const NOMS_MOIS = new Map(MOIS.map((m, i) => [m, i]));
NOMS_MOIS.set('fevrier', 1); NOMS_MOIS.set('aout', 7); NOMS_MOIS.set('decembre', 11);

const deux = (n) => String(n).padStart(2, '0');
const enDate = (a, m, j) => `${a}-${deux(m + 1)}-${deux(j)}`;
const jourDe = (a, m, j) => new Date(Date.UTC(a, m, j)).getUTCDay();

function heure(h, m) {
  const hh = Number(h);
  const mm = Number(m ?? 0);
  if (hh > 23 || mm > 59) return null;
  return `${deux(hh)}:${deux(mm)}`;
}

const RE_PLAGE = /(\d{1,2})\s*(?:[:h]\s*(\d{2})?)\s*(?:à|-|–|a)\s*(\d{1,2})\s*(?:[:h]\s*(\d{2})?)/gi;
const MOT_MOIS = `(${MOIS.join('|')}|fevrier|aout|decembre)`;
const RE_DATE_LONGUE = new RegExp(`(\\d{1,2})(?:er)?\\s+${MOT_MOIS}(?:\\s+(\\d{4}))?`, 'i');

/** « mercredi 16 décembre 2026 » → { a, m, j } (année facultative). */
function dateLongue(texte) {
  const m = RE_DATE_LONGUE.exec(texte);
  if (!m) return null;
  return { j: Number(m[1]), m: NOMS_MOIS.get(m[2].toLocaleLowerCase('fr')), a: m[3] ? Number(m[3]) : null };
}

/**
 * Page « Emploi du temps » → { a_jour_jusqu_au, plages, repos, inconnus, vacances, erreurs }.
 * Les lignes de planning sont des puces « Lundi 2 : 09:30 à 12:30 », « Mardi 1er décembre : repos »,
 * « Jeudi 3 au dimanche 6 décembre : inconnu ». Le mois manquant se déduit de la ligne précédente
 * (le jour du mois qui redescend = mois suivant) ; le jour de la semaine sert de contrôle.
 */
export function lireEmploiDuTemps(blocsListe, { anneeParDefaut = new Date().getFullYear() } = {}) {
  const res = { a_jour_jusqu_au: null, plages: [], repos: [], inconnus: [], vacances: [], erreurs: [] };
  const plats = [];
  const aplatir = (l) => { for (const b of l ?? []) { plats.push(b); if (b.enfants) aplatir(b.enfants); } };
  aplatir(blocsListe);

  // « À jour jusqu'au : mercredi 16 décembre 2026 »
  for (const b of plats) {
    const t = texteRiche((b[b.type] ?? {}).rich_text);
    if (/à jour jusqu.au/i.test(t)) {
      const d = dateLongue(t);
      if (d && d.a) res.a_jour_jusqu_au = enDate(d.a, d.m, d.j);
      break;
    }
  }
  const anneeRef = res.a_jour_jusqu_au ? Number(res.a_jour_jusqu_au.slice(0, 4)) : anneeParDefaut;
  const moisRef = res.a_jour_jusqu_au ? Number(res.a_jour_jusqu_au.slice(5, 7)) - 1 : null;

  // Mois de départ : « Planning de travail du lundi 2 novembre au … »
  let courant = null;
  for (const b of plats) {
    const t = texteRiche((b[b.type] ?? {}).rich_text);
    const m = /planning[^.]*?\bdu\s+(?:\p{L}+\s+)?(\d{1,2})(?:er)?\s+(\p{L}+)/iu.exec(t);
    if (m && NOMS_MOIS.has(m[2].toLocaleLowerCase('fr'))) {
      const mois = NOMS_MOIS.get(m[2].toLocaleLowerCase('fr'));
      const annee = moisRef !== null && mois > moisRef ? anneeRef - 1 : anneeRef;
      courant = { a: annee, m: mois, j: Number(m[1]) - 1 };
      break;
    }
  }

  let section = 'planning';
  for (const b of plats) {
    const t = texteRiche((b[b.type] ?? {}).rich_text).replace(/\s+/g, ' ').trim();
    if (/^heading/.test(b.type)) {
      if (/vacances/i.test(t)) section = 'vacances';
      else if (/cours|consigne/i.test(t)) section = 'autre';
      continue;
    }
    if (b.type !== 'bulleted_list_item' && b.type !== 'numbered_list_item' && b.type !== 'to_do') continue;

    if (section === 'vacances') {
      const morceaux = t.split(/\s+au\s+/i);
      if (morceaux.length >= 2) {
        const d1 = dateLongue(morceaux[0]);
        const d2 = dateLongue(morceaux[1]);
        if (d1 && d2) {
          const a2 = d2.a ?? anneeRef;
          const a1 = d1.a ?? (d1.m > d2.m ? a2 - 1 : a2);
          const libelle = (/:\s*(.+)$/.exec(t)?.[1] ?? 'Vacances').trim().slice(0, 100);
          res.vacances.push({ debut: enDate(a1, d1.m, d1.j), fin: enDate(a2, d2.m, d2.j), libelle });
        }
      }
      continue;
    }
    if (section !== 'planning') continue;

    const m = /^(\p{L}+)\s+(\d{1,2})(?:er)?(?:\s+(\p{L}+))?(?:\s+au\s+(\p{L}+)\s+(\d{1,2})(?:er)?(?:\s+(\p{L}+))?)?\s*:\s*(.*)$/iu.exec(t);
    if (!m || !NOMS_JOURS.has(m[1].toLocaleLowerCase('fr'))) continue;
    if (!courant) { res.erreurs.push(`mois de départ introuvable, ligne ignorée : « ${t} »`); continue; }

    const resoudre = (nomJour, jour, nomMois) => {
      const jds = NOMS_JOURS.get(nomJour.toLocaleLowerCase('fr'));
      const moisExplicite = nomMois && NOMS_MOIS.has(nomMois.toLocaleLowerCase('fr')) ? NOMS_MOIS.get(nomMois.toLocaleLowerCase('fr')) : null;
      const candidats = [];
      if (moisExplicite !== null) {
        const a = moisExplicite < courant.m ? courant.a + 1 : courant.a;
        candidats.push({ a, m: moisExplicite });
      } else if (jour >= courant.j) {
        candidats.push({ a: courant.a, m: courant.m });
      }
      const suivant = courant.m === 11 ? { a: courant.a + 1, m: 0 } : { a: courant.a, m: courant.m + 1 };
      if (moisExplicite === null) candidats.push(suivant);
      for (const c of candidats) {
        const d = enDate(c.a, c.m, jour);
        if (estDate(d) && jourDe(c.a, c.m, jour) === jds) return { a: c.a, m: c.m, j: jour, date: d };
      }
      return null;
    };

    const debut = resoudre(m[1], Number(m[2]), m[3] ?? null);
    if (!debut) { res.erreurs.push(`date incohérente, ligne ignorée : « ${t} »`); continue; }
    courant = { a: debut.a, m: debut.m, j: debut.j };
    let dates = [debut.date];
    if (m[4]) {
      const fin = resoudre(m[4], Number(m[5]), m[6] ?? null);
      if (!fin) { res.erreurs.push(`fin de plage incohérente, ligne ignorée : « ${t} »`); continue; }
      dates = [];
      for (let d = new Date(Date.UTC(debut.a, debut.m, debut.j)); d <= new Date(Date.UTC(fin.a, fin.m, fin.j)); d.setUTCDate(d.getUTCDate() + 1)) {
        dates.push(enDate(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
      }
      courant = { a: fin.a, m: fin.m, j: fin.j };
    }

    const reste = m[7].toLocaleLowerCase('fr');
    const plages = [];
    for (const p of reste.matchAll(RE_PLAGE)) {
      const de = heure(p[1], p[2]);
      const a = heure(p[3], p[4]);
      if (de && a && a > de) plages.push({ debut: de, fin: a });
    }
    if (plages.length) {
      for (const d of dates) for (const p of plages) res.plages.push({ date: d, ...p, libelle: 'Travail' });
    } else if (/repos|cong|off|libre/.test(reste)) {
      res.repos.push(...dates);
    } else {
      res.inconnus.push(...dates);
    }
  }
  return res;
}
