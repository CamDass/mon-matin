// À valider : questions des agents (Oui / Non), lien Google Agenda, réponses déjà données.
import { h, remplir, icone, aujourdhui, quandDate, heure, ilYa, vide, optimiste, maintenantIso, toast } from '../ui.js';
import { api } from '../api.js';

const SOURCES = { gmail: 'un mail', agents: 'les agents', appli: "l'appli" };
const TYPES = { date: 'Date', rappel: 'Rappel', question: 'Question' };

export async function afficher(ctx) {
  const enAttente = await api.get('/validations');
  if (!ctx.actif()) return null;
  let repondues = null; // chargées à l'ouverture de la section
  const changement = new Set(); // ids dont l'utilisateur veut changer la réponse

  const zoneAttente = h('div');
  const zoneRepondues = h('div');
  const details = h('details', { class: 'replie' }, h('summary', {}, 'Déjà répondues'), zoneRepondues);
  details.addEventListener('toggle', async () => {
    if (!details.open || repondues) return;
    remplir(zoneRepondues, h('p', { class: 'vide' }, 'Chargement…'));
    try {
      repondues = await api.get('/validations?statut=repondues');
      rendre();
    } catch (e) {
      remplir(zoneRepondues, h('p', { class: 'vide' }, e.message));
    }
  });

  const compter = () => enAttente.filter((v) => v.statut === 'en_attente').length;

  function repondre(v, reponse) {
    const avant = { statut: v.statut, repondu_le: v.repondu_le };
    optimiste({
      appliquer: () => {
        Object.assign(v, { statut: reponse, repondu_le: maintenantIso() });
        changement.delete(v.id);
        rendre();
      },
      requete: () => api.post(`/validations/${encodeURIComponent(v.id)}`, { reponse }),
      reussite: (r) => {
        if (r) Object.assign(v, r);
        rendre();
      },
      annuler: () => {
        Object.assign(v, avant);
        rendre();
      },
      erreur: 'Réponse non enregistrée',
    });
  }

  function carte(v) {
    const quandTxt = v.date ? `${quandDate(v.date)}${v.heure ? ` à ${heure(v.heure)}` : ''}` : `reçu ${ilYa(v.cree_le)}`;
    const src = v.source ? v.source.expediteur || SOURCES[v.source.type] || v.source.type : null;
    const repondu = v.statut === 'oui' || v.statut === 'non';
    const modifier = changement.has(v.id);
    return h('article', { class: `carte validation${repondu && !modifier ? ' repondue' : ''}` },
      h('div', { class: 'carte-tete' },
        h('h3', {}, v.titre),
        h('div', { class: 'etiquettes' },
          v.non_notifie ? h('span', { class: 'etiquette p-critique' }, 'non notifié') : null,
          TYPES[v.type] ? h('span', { class: 'etiquette neutre' }, TYPES[v.type]) : null)),
      h('p', { class: 'meta' }, quandTxt),
      src ? h('p', { class: 'meta' }, `Source : ${src}`) : null,
      v.detail ? h('p', { class: 'detail' }, v.detail) : null,
      h('p', { class: 'question' }, v.question),
      repondu && !modifier
        ? h('div', { class: 'reponse' },
            h('span', {}, 'Ta réponse : ', h('strong', {}, v.statut === 'oui' ? 'Oui' : 'Non')),
            h('button', { type: 'button', class: 'lien-bouton', onclick: () => { changement.add(v.id); rendre(); } }, 'Changer'))
        : h('div', { class: 'ouinon' },
            h('button', { type: 'button', class: v.statut === 'oui' ? 'choisi' : '', onclick: () => repondre(v, 'oui'), 'aria-label': `Oui : ${v.question}` }, 'Oui'),
            h('button', { type: 'button', class: `non${v.statut === 'non' ? ' choisi' : ''}`, onclick: () => repondre(v, 'non'), 'aria-label': `Non : ${v.question}` }, 'Non')),
      modifier ? h('button', { type: 'button', class: 'lien-bouton', onclick: () => { changement.delete(v.id); rendre(); } }, 'Garder ma réponse') : null,
      v.lien_agenda && !(v.date && v.date < aujourdhui()) ? h('a', { class: 'lien-agenda', href: v.lien_agenda, target: '_blank', rel: 'noopener noreferrer' }, icone('plus', 16), 'Ajouter à Google Agenda') : null,
    );
  }

  function rendre() {
    if (!ctx.actif()) return;
    const n = compter();
    ctx.majPastille(n);
    remplir(zoneAttente, 
      enAttente.length
        ? [n ? h('p', { class: 'meta resume' }, `${n} en attente de ta réponse.`) : h('p', { class: 'meta resume' }, 'Tout est répondu. Les agents en tiendront compte au prochain bilan.'), enAttente.map(carte)]
        : vide('Rien à valider. Les agents poseront leurs questions ici.'),
    );
    if (repondues) {
      const ids = new Set(enAttente.map((v) => v.id));
      const l = repondues.filter((v) => !ids.has(v.id));
      remplir(zoneRepondues, l.length ? l.map(carte) : vide('Aucune réponse plus ancienne.'));
    }
  }

  remplir(ctx.racine, zoneAttente, details);
  rendre();
  return {
    rafraichir: async () => {
      try {
        const l = await api.get('/validations');
        if (!ctx.actif()) return;
        // Garde les réponses données ici (elles ne sont plus « en attente » côté serveur).
        const ici = enAttente.filter((v) => v.statut !== 'en_attente');
        enAttente.splice(0, enAttente.length, ...l, ...ici.filter((v) => !l.some((x) => x.id === v.id)));
        rendre();
      } catch (e) {
        toast(e.message, { type: 'erreur' });
      }
    },
  };
}
