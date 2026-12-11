// Tâches Notion pour l'assistant : cases (to_do) de la page « objectifs ».
// Créer = ajouter une case sous le bon intitulé de priorité (après la dernière case de la section) ;
// supprimer = archiver le bloc (la corbeille de Notion, réversible) ; renommer / cocher = PATCH du bloc.
// Notion ne sait pas déplacer un bloc : changer la priorité = créer la case sous le nouvel intitulé et archiver l'ancienne.
import { prioriteDepuisTexte, texteRiche } from '../notion.js';
import { Refus } from './refus.js';

const COULEUR = { critique: 'red', important: 'yellow', rappel: 'blue' };
const estTitre = (b) => /^heading/.test(b.type);

/** Réglages Notion utilisables pour écrire : { client, objectifs } ou null (alors tout reste local). */
export function notionPourEcrire(reglages, clientNotion) {
  const n = reglages.notion();
  return n.jeton && n.objectifs ? { client: clientNotion(n.jeton), objectifs: n.objectifs } : null;
}

/** Enveloppe les erreurs réseau / API de Notion en refus lisible (404 : le bloc n'existe plus). */
export async function appelNotion(fn, { tolerer404 = false } = {}) {
  try {
    return await fn();
  } catch (e) {
    if (tolerer404 && e.statut === 404) return null;
    throw new Refus(`Notion indisponible (${String(e.message).slice(0, 80)})`);
  }
}

const aplatir = (liste, sortie = []) => {
  for (const b of liste ?? []) { sortie.push(b); aplatir(b.enfants, sortie); }
  return sortie;
};

/**
 * Où ajouter une case de priorité `priorite` → { parent, apres, couleur? }.
 * Cherche l'intitulé (comme la synchro : « Critique », « Important », « S'en rappeler ») et vise la dernière case de sa section ;
 * sans intitulé, ajoute en fin de page avec la couleur de la priorité.
 */
export function emplacement(blocs, pageId, priorite) {
  const finDeSection = (b) => estTitre(b) || (b.type !== 'to_do' && (() => {
    const t = texteRiche((b[b.type] ?? {}).rich_text).trim();
    return !!t && t.length < 40 && prioriteDepuisTexte(t) !== null;
  })());
  const chercher = (liste, parent) => {
    for (let i = 0; i < liste.length; i++) {
      const b = liste[i];
      if (b.type !== 'to_do') {
        const t = texteRiche((b[b.type] ?? {}).rich_text).trim();
        if (t && t.length < 40 && prioriteDepuisTexte(t) === priorite) {
          // Titre déroulant : les cases sont ses enfants.
          if (b.enfants?.length) return { parent: b.id, apres: b.enfants[b.enfants.length - 1].id };
          let dernier = b;
          for (let j = i + 1; j < liste.length && !finDeSection(liste[j]); j++) dernier = liste[j];
          return { parent, apres: dernier.id };
        }
      }
      const r = b.enfants?.length ? chercher(b.enfants, b.id) : null;
      if (r) return r;
    }
    return null;
  };
  return chercher(blocs, pageId) ?? { parent: pageId, apres: null, couleur: COULEUR[priorite] };
}

/** Ajoute une case dans la page objectifs → identifiant du bloc créé. */
export async function creerCase({ client, objectifs }, { titre, priorite, fait = false }) {
  return appelNotion(async () => {
    const blocs = await client.blocs(objectifs);
    const avant = new Set(aplatir(blocs).map((b) => b.id));
    const place = emplacement(blocs, objectifs, priorite);
    const enfant = {
      object: 'block', type: 'to_do',
      to_do: { rich_text: [{ type: 'text', text: { content: titre } }], checked: !!fait, ...(place.couleur ? { color: place.couleur } : {}) },
    };
    const crees = await client.ajouterEnfants(place.parent, [enfant], place.apres);
    // La réponse peut lister les enfants du parent : on ne garde que la case nouvelle au bon texte.
    const nouveau = [...crees].reverse().find((b) => b.type === 'to_do' && !avant.has(b.id) && texteRiche(b.to_do?.rich_text) === titre)
      ?? [...crees].reverse().find((b) => b.type === 'to_do' && !avant.has(b.id));
    if (!nouveau?.id) throw new Error('case non créée');
    return nouveau.id;
  });
}

export const archiverCase = ({ client }, id, archive = true) => appelNotion(() => client.archiver(id, archive), { tolerer404: archive });
export const renommerCase = ({ client }, id, titre) => appelNotion(() => client.majCase(id, { titre }));
