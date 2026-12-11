// Composants partagés entre l'écran d'arrivée (#/bienvenue) et la page Réglages (#/reglages) :
// bouton (i), champs, jeton Notion, connexion à Claude, texte « À propos de toi ».
import { h, remplir, icone, toast, confirmer } from '../ui.js';
import { api } from '../api.js';

let compteur = 0;
const uid = (p) => `${p}-${++compteur}`;

// ---------------------------------------------------------------- Petits outils
// Zone de message (erreur / confirmation) annoncée aux lecteurs d'écran.
export function messages() {
  const el = h('div', { class: 'ins-msg-zone', 'aria-live': 'polite' });
  const poser = (texte, type) => remplir(el, texte ? h('p', { class: `ins-msg ${type}`, role: type === 'erreur' ? 'alert' : null }, texte) : null);
  return {
    el,
    erreur: (t) => poser(t, 'erreur'),
    ok: (t) => poser(t, 'ok'),
    info: (t) => poser(t, 'info'),
    vider: () => poser(null, ''),
  };
}

// Désactive le bouton pendant l'appel (évite les doubles envois).
export async function occupe(bouton, fn) {
  bouton.disabled = true;
  bouton.setAttribute('aria-busy', 'true');
  try {
    return await fn();
  } finally {
    bouton.disabled = false;
    bouton.removeAttribute('aria-busy');
  }
}

async function copier(texte) {
  try {
    await navigator.clipboard.writeText(texte);
    return true;
  } catch {
    const t = h('textarea', { 'aria-hidden': 'true', style: 'position:fixed;left:-9999px;top:0' });
    t.value = texte;
    document.body.append(t);
    t.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {}
    t.remove();
    return ok;
  }
}

// Commande à copier.
export function copiable(texte) {
  const bouton = h('button', {
    type: 'button', class: 'petit',
    onclick: async () => {
      const ok = await copier(texte);
      bouton.textContent = ok ? 'Copié' : 'Sélectionne et copie à la main';
      setTimeout(() => (bouton.textContent = 'Copier'), 2000);
    },
  }, 'Copier');
  return h('div', { class: 'ins-code' }, h('code', {}, texte), bouton);
}

const lienHttps = (href, ...enfants) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, ...enfants);

// ---------------------------------------------------------------- Titre de champ avec bouton (i)
// Un petit bouton rond « i » à côté du titre : au toucher, il déplie ou replie l'encadré d'aide sous le titre.
export function enteteChamp({ libelle, pour, aide, facultatif = false, tag }) {
  const idAide = uid('aide');
  const boite = h('div', { id: idAide, class: 'aide-boite', hidden: true }, aide);
  const bouton = h('button', {
    type: 'button', class: 'btn-info', 'aria-expanded': 'false', 'aria-controls': idAide, 'aria-label': `Aide : ${libelle}`,
    onclick: () => {
      const ouvert = bouton.getAttribute('aria-expanded') === 'true';
      bouton.setAttribute('aria-expanded', String(!ouvert));
      boite.hidden = ouvert;
    },
  }, h('span', { class: 'btn-info-rond', 'aria-hidden': 'true' }, 'i'));
  const titre = pour
    ? h('label', { for: pour, class: 'ins-libelle' }, libelle, facultatif ? h('span', { class: 'facultatif' }, ' (facultatif)') : null)
    : h(tag || 'span', { class: 'ins-libelle' }, libelle, facultatif ? h('span', { class: 'facultatif' }, ' (facultatif)') : null);
  return h('div', { class: 'ins-champ-entete' },
    h('div', { class: 'ins-champ-ligne' }, titre, aide ? bouton : null),
    aide ? boite : null);
}

// Champ texte : { racine, input }
export function champTexte({ libelle, valeur = '', type = 'text', placeholder, aide, facultatif, maxlength, inputmode, autocomplete = 'off' }) {
  const id = uid('champ');
  const input = h('input', { id, type, value: valeur ?? '', placeholder, maxlength, inputmode, autocomplete, autocapitalize: 'off', spellcheck: 'false' });
  return { racine: h('div', { class: 'ins-champ' }, enteteChamp({ libelle, pour: id, aide, facultatif }), input), input };
}

// Grande zone de texte : { racine, zone }
export function champZone({ libelle, valeur = '', placeholder, aide, lignes = 8, maxlength }) {
  const id = uid('champ');
  const zone = h('textarea', { id, rows: lignes, value: valeur ?? '', placeholder, maxlength, class: 'ins-zone' });
  return { racine: h('div', { class: 'ins-champ' }, enteteChamp({ libelle, pour: id, aide }), zone), zone };
}

// Champ secret avec bouton Afficher / Masquer : { racine, input }
export function champSecret({ libelle, placeholder, aide }) {
  const id = uid('champ');
  const input = h('input', { id, type: 'password', placeholder, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  const bascule = h('button', {
    type: 'button', class: 'petit ins-afficher', 'aria-pressed': 'false', 'aria-controls': id,
    onclick: () => {
      const visible = input.type === 'text';
      input.type = visible ? 'password' : 'text';
      bascule.textContent = visible ? 'Afficher' : 'Masquer';
      bascule.setAttribute('aria-pressed', String(!visible));
    },
  }, 'Afficher');
  return {
    racine: h('div', { class: 'ins-champ' }, enteteChamp({ libelle, pour: id, aide }), h('div', { class: 'ins-secret' }, input, bascule)),
    input,
  };
}

// ---------------------------------------------------------------- Notion
const NOMS_PAGES = { objectifs: 'Objectifs', emploi_du_temps: 'Emploi du temps', memoire: 'Mémoire' };

export const aideNotion = () => [
  h('p', {}, 'Pour que l’appli lise et écrive dans ton Notion, il lui faut un jeton d’intégration.'),
  h('ol', {},
    h('li', {}, 'Va sur ', lienHttps('https://www.notion.so/profile/integrations', 'notion.so/profile/integrations'), '.'),
    h('li', {}, 'Clique sur « Nouvelle intégration », choisis le type « Interne » et donne-lui un nom.'),
    h('li', {}, 'Copie le « Secret » (il commence par ', h('code', {}, 'ntn_'), ') et colle-le ici.'),
    h('li', {}, 'Dans Notion, crée une page « Mon matin » (ou choisis-en une), puis ••• → Connexions → ajoute ton intégration.')),
  h('p', {}, 'L’appli y créera les pages Objectifs, Emploi du temps et Mémoire si elles n’existent pas.'),
];

// Les trois pages, avec un lien « ouvrir dans Notion ».
export function listePages(pages) {
  return h('ul', { class: 'ins-pages' }, Object.entries(NOMS_PAGES).map(([cle, nom]) => {
    const p = pages?.[cle];
    const titre = p?.titre || nom;
    return h('li', {},
      h('span', { class: 'ins-page-titre' }, titre),
      p?.url && /^https:\/\//.test(p.url)
        ? h('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `Ouvrir « ${titre} » dans Notion` }, 'ouvrir dans Notion', icone('externe', 14))
        : h('span', { class: 'meta' }, 'pas encore créée'));
  }));
}

// Formulaire du jeton Notion (étape d'arrivée et Réglages).
// onSucces(pages, erreurs) est appelé quand les pages sont prêtes.
export function formulaireNotion({ onSucces, libelleBouton = 'Connecter' }) {
  const secret = champSecret({ libelle: 'Jeton d’intégration Notion', placeholder: 'ntn_…', aide: aideNotion() });
  const msg = messages();
  const zoneParent = h('div');
  let parent = null;

  async function envoyer() {
    msg.vider();
    const jeton = secret.input.value.trim();
    if (!jeton && !parent) return msg.erreur('Colle d’abord le jeton d’intégration Notion.');
    const corps = {};
    if (jeton) corps.jeton = jeton;
    if (parent) corps.parent = parent;
    let rep;
    try {
      rep = await api.post('/installation/notion', corps);
    } catch (e) {
      return msg.erreur(e.message);
    }
    if (rep?.ok) {
      secret.input.value = '';
      remplir(zoneParent);
      return onSucces(rep.pages, rep.erreurs || [], rep.bilan_source || null);
    }
    if (rep?.besoin_parent) return afficherParent(rep);
    msg.erreur((rep?.erreurs || []).join(' ') || 'Connexion à Notion impossible.');
  }

  function afficherParent(rep) {
    const liste = rep.pages_accessibles || [];
    if (!liste.length) {
      remplir(zoneParent);
      return msg.erreur('Aucune page n’est partagée avec l’intégration. Dans Notion, ouvre une page, puis ••• → Connexions → ajoute ton intégration, et réessaie.');
    }
    const nom = uid('parent');
    let choisi = null;
    const choixMsg = messages();
    const bouton = h('button', {
      type: 'button',
      onclick: () => {
        if (!choisi) return choixMsg.erreur('Choisis une page.');
        parent = choisi;
        occupe(bouton, envoyer);
      },
    }, 'Utiliser cette page');
    remplir(zoneParent, h('fieldset', { class: 'ins-choix' },
      h('legend', {}, 'Où ranger les pages ?'),
      h('p', { class: 'meta' }, 'L’appli y créera les pages Objectifs, Emploi du temps et Mémoire.'),
      liste.map((p) => h('label', { class: 'ins-radio' },
        h('input', { type: 'radio', name: nom, value: p.id, onchange: () => { choisi = p.id; choixMsg.vider(); } }),
        h('span', {}, p.titre || 'Sans titre'))),
      choixMsg.el,
      bouton));
    msg.info((rep.erreurs || []).join(' ') || null);
  }

  const bouton = h('button', { type: 'button', onclick: () => { parent = null; occupe(bouton, envoyer); } }, libelleBouton);
  return h('div', { class: 'ins-formulaire' }, secret.racine, h('div', { class: 'ins-actions' }, bouton), msg.el, zoneParent);
}

// ---------------------------------------------------------------- Claude
// L'appli ne connecte pas Claude elle-même : elle détecte la session de Claude Code de la machine
// (`claude auth status`) et explique quoi faire. « Revérifier » relit l'état.
const aideClaude = () => [
  h('p', {}, 'Le bilan du matin est rédigé par Claude. Ton abonnement Claude (Pro ou Max) suffit, aucune clé d’API payante n’est nécessaire.'),
  h('p', {}, 'L’appli ne se connecte pas à ta place : elle repère la session de Claude Code ouverte sur la machine où elle tourne, et la connexion reste sur cette machine. Sans Claude, elle ne peut pas rédiger le bilan.'),
];

function libelleEtat(e) {
  if (e.methode === 'jeton') return 'Connecté avec un jeton Claude (abonnement)';
  if (e.methode === 'cle') return 'Connecté avec une clé d’API';
  const abo = e.abonnement ? ` (abonnement ${String(e.abonnement).charAt(0).toUpperCase()}${String(e.abonnement).slice(1)})` : '';
  return `Connecté à ton compte Claude${abo}`;
}

// Panneau de connexion à Claude. onChange(etat) à chaque nouvel état connu.
export function panneauClaude({ onChange, titre = 'Connexion à Claude' } = {}) {
  let etat = null;
  let erreurChargement = null;
  const msg = messages();
  const zoneStatut = h('div', { class: 'ins-statut' });
  const zoneConnexion = h('div');
  const racine = h('div', { class: 'ins-claude' }, enteteChamp({ libelle: titre, aide: aideClaude(), tag: 'strong' }), zoneStatut, msg.el, zoneConnexion);

  function majEtat(nouveau) {
    etat = nouveau;
    rendre();
    onChange?.(etat);
  }

  async function charger() {
    remplir(zoneStatut, h('p', { class: 'meta', role: 'status' }, 'Vérification de la connexion à Claude…'));
    remplir(zoneConnexion);
    try {
      etat = await api.get('/installation/claude');
      erreurChargement = null;
    } catch (e) {
      etat = null;
      erreurChargement = e.message;
    }
    rendre();
    if (etat) onChange?.(etat);
  }

  async function oublier() {
    const nom = etat?.methode === 'cle' ? 'la clé d’API' : 'le jeton';
    if (!(await confirmer(`Oublier ${nom} enregistré dans l’appli ? Ta session Claude Code sur cette machine n’est pas touchée.`, { titre: 'Oublier ?', ok: 'Oublier' }))) return;
    try {
      await api.del('/installation/claude');
      toast('Oublié.');
      await charger();
    } catch (e) {
      msg.erreur(e.message);
    }
  }

  // Bouton « Revérifier » : relit l'état sans rien modifier.
  function boutonReverifier(secondaire = true) {
    const bouton = h('button', {
      type: 'button',
      class: secondaire ? 'secondaire' : '',
      onclick: () => occupe(bouton, async () => {
        msg.vider();
        try {
          const r = await api.get('/installation/claude');
          majEtat(r);
          if (r.installe && !r.connecte) msg.info('Pas encore connecté. Termine la connexion dans le terminal, puis reviens ici.');
        } catch (e) {
          msg.erreur(e.message);
        }
      }),
    }, 'Revérifier');
    return bouton;
  }

  function casServeur() {
    const secret = champSecret({ libelle: 'Jeton Claude', placeholder: 'sk-ant-oat…', autocomplete: 'off' });
    const bouton = h('button', {
      type: 'button',
      onclick: () => occupe(bouton, async () => {
        msg.vider();
        const jeton = secret.input.value.trim();
        if (!jeton) return msg.erreur('Colle d’abord le jeton affiché par Claude.');
        try {
          const r = await api.post('/installation/claude/jeton', { jeton });
          secret.input.value = '';
          if (!r?.connecte) {
            etat = r;
            rendre();
            return msg.erreur('Enregistré, mais Claude ne le reconnaît pas comme connecté. Vérifie le jeton.');
          }
          majEtat(r);
        } catch (e) {
          msg.erreur(e.message);
        }
      }),
    }, 'Enregistrer le jeton');
    return h('section', { class: 'ins-cas' },
      h('h4', {}, 'L’appli tourne sur un serveur (sans navigateur)'),
      h('ol', { class: 'ins-etapes' },
        h('li', {}, 'Sur ton ordinateur, lance cette commande (Claude Code doit y être installé).', copiable('claude setup-token')),
        h('li', {}, 'Termine dans le navigateur, puis copie le jeton affiché (il commence par ', h('code', {}, 'sk-ant-oat'), ').'),
        h('li', {}, 'Colle-le ici.', secret.racine, h('div', { class: 'ins-actions' }, bouton),
          h('p', { class: 'meta' }, 'Une clé d’API (', h('code', {}, 'sk-ant-api…'), ') est aussi acceptée dans ce champ.'))));
  }

  function casOrdinateur() {
    return h('section', { class: 'ins-cas' },
      h('h4', {}, 'L’appli tourne sur ton ordinateur'),
      h('ol', { class: 'ins-etapes' },
        h('li', {}, 'Installe Claude Code si besoin.', copiable('npm install -g @anthropic-ai/claude-code')),
        h('li', {}, 'Dans un terminal, lance cette commande.', copiable('claude auth login'),
          h('span', { class: 'meta' }, 'Termine dans la fenêtre du navigateur qui s’ouvre. Un abonnement Pro ou Max suffit, aucune clé d’API.')),
        h('li', {}, 'Reviens ici.', h('div', { class: 'ins-actions' }, boutonReverifier(false)))));
  }

  function rendre() {
    remplir(zoneConnexion);
    if (erreurChargement) {
      return remplir(zoneStatut, h('div', { class: 'ins-etat attention' }, h('p', {}, erreurChargement),
        h('button', { type: 'button', class: 'secondaire', onclick: charger }, 'Réessayer')));
    }
    if (!etat) return;
    if (etat.installe === false) {
      return remplir(zoneStatut, h('div', { class: 'ins-etat attention' },
        h('p', {}, 'Claude Code est introuvable sur cette machine. Installe-le avec cette commande, puis vérifie à nouveau.'),
        copiable('npm install -g @anthropic-ai/claude-code'),
        h('div', { class: 'ins-actions' }, boutonReverifier())));
    }
    if (etat.connecte) {
      return remplir(zoneStatut, h('div', { class: 'ins-etat ok' },
        h('p', {}, libelleEtat(etat), etat.version ? h('span', { class: 'meta' }, ` · Claude Code ${etat.version}`) : null),
        etat.methode === 'jeton' || etat.methode === 'cle'
          ? h('div', { class: 'ins-actions' }, h('button', { type: 'button', class: 'secondaire', onclick: oublier }, etat.methode === 'cle' ? 'Oublier la clé' : 'Oublier le jeton'))
          : null));
    }
    remplir(zoneStatut, h('div', { class: 'ins-etat' }, h('p', {}, 'Pas encore connecté à Claude. Choisis le cas qui correspond à ton installation.')));
    remplir(zoneConnexion, casOrdinateur(), casServeur());
  }

  charger();
  racine.rafraichir = charger;
  return racine;
}

// ---------------------------------------------------------------- À propos de toi
export const aideAPropos = () => [
  h('p', {}, 'Lu chaque matin par l’assistant pour personnaliser ton bilan. Reste sur ta machine. Modifiable dans Réglages.'),
];

export function champAPropos(valeur = '') {
  return champZone({
    libelle: 'À propos de toi',
    valeur,
    lignes: 10,
    maxlength: 8000,
    aide: aideAPropos(),
    placeholder: 'Par exemple : ce que tu étudies, ton travail, tes horaires habituels, tes objectifs du moment, ce qui te motive, et le ton que tu veux pour le bilan (direct, bienveillant, drôle…).',
  });
}
