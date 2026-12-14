// Tâches Notion pour l'assistant : cases (to_do) de la page « objectifs ».
// Créer = ajouter une case sous le bon intitulé de priorité (après la dernière case de la section) ;
// supprimer = archiver le bloc (la corbeille de Notion, réversible) ; renommer / cocher = PATCH du bloc.
// Placement et couleurs : envoi-notion.js. Notion ne sait pas déplacer un bloc : changer la priorité = créer la case sous le nouvel intitulé et archiver l'ancienne.
import { texteRiche } from '../notion.js';
import { aplatir, blocCase, emplacementCase } from '../envoi-notion.js';
import { Refus } from './refus.js';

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

/**
 * Ajoute une case dans la page objectifs → identifiant du bloc créé. Même placement et même couleur que l'envoi des tâches de l'appli
 * (envoi-notion.js) : sous le titre du projet s'il est connu (`projetNotionId`), sinon sous l'intitulé de la priorité, sinon en fin de page.
 * Le texte de la case est le titre tel quel (une case de l'assistant est une tâche « notion » : son texte est son titre).
 */
export async function creerCase({ client, objectifs }, { titre, priorite, fait = false, projetNotionId = null }) {
  return appelNotion(async () => {
    const blocs = await client.blocs(objectifs);
    const avant = new Set(aplatir(blocs).map((b) => b.id));
    const place = emplacementCase(blocs, objectifs, { priorite, projetNotionId });
    const enfant = blocCase({ titre, priorite, fait });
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
