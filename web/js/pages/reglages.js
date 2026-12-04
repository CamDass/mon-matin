// Réglages : Notion, Claude, assistant, À propos de toi, bilan du matin, météo, Too Good To Go.
import { h, remplir, toast, confirmer, quand, isoDate, heureDe } from '../ui.js';
import { api } from '../api.js';
import {
  champTexte, champZone, champAPropos, messages, occupe,
  formulaireNotion, listePages, panneauClaude,
} from './installation-commun.js';

const ETAPES = {
  preparation: 'Préparation des données',
  agents: 'Rédaction par les agents',
  depot: 'Dépôt du bilan',
  voix: 'Version audio',
};

const section = (titre, ...contenu) => h('article', { class: 'carte ins-section' }, h('h3', {}, titre), ...contenu);

export async function afficher(ctx) {
  const [inst, regl0] = await Promise.all([api.get('/installation'), api.get('/reglages')]);
  if (!ctx.actif()) return null;
  let regl = regl0;
  let notion = inst.notion || {};
  let minuteur = null;

  // Enregistre via PUT /reglages/… ; la réponse est le GET /reglages complet.
  async function enregistrer(chemin, corps) {
    regl = await api.put(`/reglages/${chemin}`, corps);
    return regl;
  }

  // Bouton « Enregistrer » standard : valide, appelle, confirme.
  function boutonEnregistrer(msg, fn, libelle = 'Enregistrer') {
    const b = h('button', {
      type: 'button',
      onclick: () => occupe(b, async () => {
        msg.vider();
        try {
          const ok = await fn();
          if (ok !== false) msg.ok('Enregistré.');
        } catch (e) {
          msg.erreur(e.message);
        }
      }),
    }, libelle);
    return b;
  }

  // ------------------------------------------------ Notion
  function sectionNotion() {
    const zone = h('div');
    let changer = false;
    const msg = messages();

    function rendre() {
      if (!notion.configure || changer) {
        return remplir(zone,
          notion.configure ? h('p', { class: 'meta' }, 'Le nouveau jeton remplace l’ancien.') : h('p', { class: 'meta' }, 'Notion n’est pas encore relié.'),
          formulaireNotion({
            libelleBouton: notion.configure ? 'Remplacer le jeton' : 'Connecter',
            onSucces: async (pages) => {
              changer = false;
              try {
                notion = (await api.get('/installation')).notion || {};
              } catch {
                notion = { ...notion, configure: true, pages };
              }
              rendre();
              toast('Notion est connecté.');
            },
          }),
          changer ? h('button', { type: 'button', class: 'lien-bouton', onclick: () => { changer = false; rendre(); } }, 'Annuler') : null);
      }
      const env = notion.source === 'env';
      remplir(zone,
        h('p', {}, h('span', { class: 'etiquette ok' }, 'Connecté'),
          notion.fin_jeton ? h('span', { class: 'meta' }, ` Jeton se terminant par ${notion.fin_jeton}`) : null),
        env ? h('p', { class: 'meta' }, 'Le jeton vient de la configuration du serveur : il ne se change pas d’ici.') : null,
        listePages(notion.pages),
        env ? null : h('div', { class: 'ins-actions' },
          h('button', { type: 'button', class: 'secondaire', onclick: () => { changer = true; rendre(); } }, 'Changer le jeton'),
          h('button', {
            type: 'button', class: 'secondaire',
            onclick: async () => {
              if (!(await confirmer('Oublier le jeton Notion et les pages enregistrées dans l’appli ? Tes pages Notion ne sont pas supprimées.', { titre: 'Déconnecter Notion', ok: 'Déconnecter' }))) return;
              try {
                await api.del('/installation/notion');
                notion = (await api.get('/installation')).notion || { configure: false };
                rendre();
                toast('Notion est déconnecté.');
              } catch (e) {
                msg.erreur(e.message);
              }
            },
          }, 'Déconnecter')),
        msg.el);
    }
    rendre();
    return section('Notion', zone);
  }

  // ------------------------------------------------ Claude
  const sectionClaude = () => section('Claude', panneauClaude({ titre: 'Compte Claude' }));

  // ------------------------------------------------ Assistant
  function sectionAssistant() {
    const p = regl.personnalite || {};
    const nom = champTexte({ libelle: 'Nom de l’assistant', valeur: p.nom || '', maxlength: 60 });
    const prompt = champZone({
      libelle: 'Personnalité',
      valeur: p.prompt ?? p.prompt_defaut ?? '',
      lignes: 12,
      aide: h('p', {}, 'Les consignes données à l’assistant qui rédige ton bilan : sa façon de parler, son ton, ce qu’il met en avant. Le texte affiché est celui qui est utilisé en ce moment.'),
    });
    const msg = messages();
    const sauver = boutonEnregistrer(msg, async () => {
      const texte = prompt.zone.value.trim();
      const defaut = (regl.personnalite?.prompt_defaut || '').trim();
      const n = nom.input.value.trim();
      await enregistrer('personnalite', { nom: n || undefined, prompt: !texte || texte === defaut ? null : texte });
    });
    const defaut = h('button', {
      type: 'button', class: 'secondaire',
      onclick: () => occupe(defaut, async () => {
        msg.vider();
        try {
          await enregistrer('personnalite', { prompt: null });
          prompt.zone.value = regl.personnalite?.prompt_defaut ?? '';
          msg.ok('Personnalité par défaut rétablie.');
        } catch (e) {
          msg.erreur(e.message);
        }
      }),
    }, 'Revenir à la personnalité par défaut');
    return section('Assistant', nom.racine, prompt.racine, msg.el, h('div', { class: 'ins-actions' }, defaut, sauver));
  }

  // ------------------------------------------------ À propos de toi
  function sectionAPropos() {
    const champ = champAPropos(regl.a_propos || '');
    const msg = messages();
    const sauver = boutonEnregistrer(msg, () => enregistrer('a-propos', { texte: champ.zone.value.trim() }));
    return section('À propos de toi', champ.racine, msg.el, h('div', { class: 'ins-actions' }, sauver));
  }

  // ------------------------------------------------ Bilan du matin
  function sectionBilan() {
    const b = regl.bilan || {};
    const msg = messages();
    const actif = h('input', { type: 'checkbox', id: 'reglage-bilan-actif', checked: b.actif !== false });
    const heure = champTexte({ libelle: 'Heure du bilan', type: 'time', valeur: b.heure || '05:00' });
    const sauver = boutonEnregistrer(msg, async () => {
      if (!heure.input.value) {
        msg.erreur('Choisis une heure.');
        return false;
      }
      await enregistrer('bilan', { actif: actif.checked, heure: heure.input.value });
      await lireExecution();
    });

    // Suivi de l'exécution : sondage toutes les 3 s tant que le bilan tourne.
    const statut = h('p', { class: 'ins-suivi-statut' });
    const prochain = h('p', { class: 'meta' });
    const journal = h('pre', { class: 'ins-journal', tabindex: '0', 'aria-label': 'Fin du journal du bilan' });
    const details = h('details', { class: 'replie ins-journal-zone', hidden: true }, h('summary', {}, 'Fin du journal'), journal);
    const lancer = h('button', { type: 'button', class: 'secondaire', onclick: demarrer }, 'Lancer le bilan maintenant');

    function afficherSuivi(ex) {
      if (!ex) return;
      lancer.disabled = !!ex.en_cours;
      if (ex.en_cours) {
        statut.textContent = `Bilan en cours${ex.etape ? ` : ${ETAPES[ex.etape] || ex.etape}` : ''}…`;
      } else if (ex.fin) {
        statut.textContent = ex.code === 0 || ex.code === null
          ? `Dernier bilan terminé à ${heureDe(ex.fin)}.`
          : `Le dernier bilan a échoué (code ${ex.code}). Regarde la fin du journal.`;
      } else {
        statut.textContent = 'Aucun bilan lancé depuis le démarrage du serveur.';
      }
      statut.classList.toggle('erreur', !ex.en_cours && !!ex.fin && ex.code !== 0 && ex.code !== null);
      journal.textContent = ex.journal || '';
      details.hidden = !ex.journal;
      if (ex.prochain) {
        const d = new Date(ex.prochain);
        prochain.textContent = Number.isNaN(d.getTime()) ? '' : `Prochaine exécution : ${quand(isoDate(d))} à ${heureDe(ex.prochain)}.`;
      } else {
        prochain.textContent = regl.bilan?.actif === false ? 'Le bilan automatique est désactivé.' : '';
      }
    }

    async function lireExecution() {
      try {
        const ex = await api.get('/bilan/execution');
        if (!ctx.actif()) return;
        afficherSuivi(ex);
        if (ex.en_cours) planifier();
      } catch {
        if (ctx.actif() && statut.textContent) planifier(); // réseau coupé : on réessaie
      }
    }
    function planifier() {
      clearTimeout(minuteur);
      minuteur = setTimeout(() => {
        if (!ctx.actif()) return;
        if (document.hidden) planifier();
        else lireExecution();
      }, 3000);
    }
    async function demarrer() {
      msg.vider();
      lancer.disabled = true;
      try {
        const r = await api.post('/bilan/lancer');
        afficherSuivi({ en_cours: true, debut: r?.debut, etape: 'preparation' });
        planifier();
      } catch (e) {
        if (e.statut === 409) {
          toast('Le bilan tourne déjà.');
          lireExecution();
        } else {
          lancer.disabled = false;
          msg.erreur(e.message);
        }
      }
    }
    lireExecution();

    return section('Bilan du matin',
      h('label', { class: 'case', for: 'reglage-bilan-actif' }, actif, h('span', {}, 'Lancer le bilan automatiquement chaque matin')),
      heure.racine, msg.el,
      h('div', { class: 'ins-actions' }, sauver),
      h('hr', { class: 'ins-sep' }),
      h('div', { class: 'ins-actions' }, lancer),
      statut, prochain, details);
  }

  // ------------------------------------------------ Météo
  function sectionMeteo() {
    const ville = champTexte({ libelle: 'Ville', valeur: regl.meteo?.ville || '', placeholder: 'Par exemple : Lyon', maxlength: 80, autocomplete: 'address-level2' });
    const msg = messages();
    const sauver = boutonEnregistrer(msg, async () => {
      const v = ville.input.value.trim();
      if (!v) {
        msg.erreur('Écris le nom d’une ville.');
        return false;
      }
      try {
        await enregistrer('meteo', { ville: v });
      } catch (e) {
        throw e.statut === 404 ? new Error('Ville introuvable. Essaie avec un autre nom.') : e;
      }
      ville.input.value = regl.meteo?.ville || v;
    });
    return section('Météo', h('p', { class: 'meta' }, 'La météo du bilan est celle de cette ville.'), ville.racine, msg.el, h('div', { class: 'ins-actions' }, sauver));
  }

  // ------------------------------------------------ Too Good To Go
  function sectionTgtg() {
    const t = regl.too_good_to_go || {};
    const lien = champTexte({ libelle: 'Lien', type: 'url', valeur: t.lien || '', placeholder: 'https://…', inputmode: 'url', facultatif: true });
    const libelle = champTexte({ libelle: 'Libellé', valeur: t.libelle || '', placeholder: 'Par exemple : Panier de la boulangerie', maxlength: 80, facultatif: true });
    const msg = messages();
    const sauver = boutonEnregistrer(msg, async () => {
      const l = lien.input.value.trim();
      if (l && !/^https:\/\//i.test(l)) {
        msg.erreur('Le lien doit commencer par https://');
        return false;
      }
      await enregistrer('too-good-to-go', l ? { lien: l, libelle: libelle.input.value.trim() || 'Too Good To Go' } : null);
    });
    return section('Too Good To Go',
      h('p', { class: 'meta' }, 'Facultatif : un lien affiché dans ton bilan. Laisse vide pour ne rien afficher.'),
      lien.racine, libelle.racine, msg.el, h('div', { class: 'ins-actions' }, sauver));
  }

  remplir(ctx.racine, h('div', { class: 'ins-reglages' },
    sectionNotion(), sectionClaude(), sectionAssistant(), sectionAPropos(), sectionBilan(), sectionMeteo(), sectionTgtg()));
  ctx.titre('Réglages');

  return {
    quitter() {
      clearTimeout(minuteur);
    },
  };
}
