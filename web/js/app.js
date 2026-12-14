// Mon matin : coquille de l'appli (routeur à hash, en-tête, onglets, bandeau hors ligne, pastille).
import { h, remplir, dateLocale, aujourdhui, definirMaintenant, heureDe, isoDate, toast } from './ui.js';
import { api, estMaquette, maintenantSimule } from './api.js';
import { installerTirer } from './tirer.js';
import * as accueil from './pages/accueil.js';
import * as bilan from './pages/bilan.js';
import * as projets from './pages/projets.js';
import * as agenda from './pages/agenda.js';
import * as valider from './pages/valider.js';
import * as bienvenue from './pages/bienvenue.js';
import * as reglages from './pages/reglages.js';

const $ = (s) => document.querySelector(s);

// Heure simulée : figée au matin de démonstration en maquette, ou fournie par ?maintenant=.
if (maintenantSimule) definirMaintenant(maintenantSimule);
else if (estMaquette) definirMaintenant('2026-11-27T10:05:00+01:00');

const ROUTES = [
  { re: /^\/$/, page: accueil.afficher, onglet: 'accueil', titre: 'Mon matin' },
  { re: /^\/bilan$/, page: bilan.afficher, onglet: 'bilan', titre: 'Bilan' },
  { re: /^\/bilan\/(\d{4}-\d{2}-\d{2})$/, page: bilan.afficher, onglet: 'bilan', titre: 'Bilan', parent: '#/bilan', retour: 'Bilan' },
  { re: /^\/projets$/, page: projets.afficher, onglet: 'projets', titre: 'Projets' },
  { re: /^\/projets\/([\w-]+)$/, page: projets.afficherDetail, onglet: 'projets', titre: 'Projet', parent: '#/projets', retour: 'Projets' },
  { re: /^\/agenda$/, page: agenda.afficher, onglet: 'agenda', titre: 'Agenda' },
  { re: /^\/valider$/, page: valider.afficher, onglet: 'valider', titre: 'À valider' },
  { re: /^\/reglages$/, page: reglages.afficher, titre: 'Réglages', parent: '#/', retour: 'Accueil', horsMaquette: true },
  { re: /^\/bienvenue$/, page: bienvenue.afficher, titre: 'Bienvenue', plein: true, horsMaquette: true },
];

let jeton = 0;
let courant = null;
const pile = []; // hashes visités, pour un retour arrière cohérent

const cheminActuel = () => location.hash.replace(/^#/, '').replace(/\/+$/, '') || '/';

function majPastille(n) {
  const p = $('#pastille-valider');
  const lien = document.querySelector('[data-onglet="valider"]');
  const nb = Number(n) || 0;
  p.hidden = nb === 0;
  p.textContent = nb > 99 ? '99+' : String(nb);
  lien.setAttribute('aria-label', nb ? `À valider, ${nb} en attente` : 'À valider');
}
async function rafraichirPastille() {
  try {
    const w = await api.get('/widget');
    majPastille(w?.a_valider);
  } catch {}
}

function titre(t) {
  $('#entete-titre').textContent = t;
  document.title = t === 'Mon matin' ? 'Mon matin' : `${t} · Mon matin`;
}

function chargement() {
  return h('div', { class: 'chargement', 'aria-busy': 'true' },
    h('span', { class: 'sr' }, 'Chargement…'),
    h('div', { class: 'squelette' }), h('div', { class: 'squelette court' }), h('div', { class: 'squelette' }));
}

function afficherErreur(racine, e, relancer) {
  remplir(racine, h('article', { class: 'carte erreur-carte', role: 'alert' },
    h('h3', {}, e?.statut === 404 ? 'Introuvable' : 'Impossible de charger'),
    h('p', {}, e?.message || 'Erreur inconnue.'),
    h('div', { class: 'rangee' },
      h('button', { type: 'button', onclick: relancer }, 'Réessayer'),
      h('a', { class: 'bouton secondaire', href: '#/' }, 'Accueil'),
    ),
  ));
}

async function router() {
  const chemin = cheminActuel();
  const route = ROUTES.find((r) => r.re.test(chemin));
  if (!route) {
    location.replace('#/');
    return;
  }
  // En maquette (données fictives, sans serveur), ni l'écran d'arrivée ni les réglages n'ont de sens.
  if (route.horsMaquette && estMaquette) {
    location.replace('#/');
    return;
  }
  const params = chemin.match(route.re).slice(1);

  // Pile de navigation : revenir sur l'avant-dernier = retour arrière.
  const hash = `#${chemin}`;
  if (pile.length > 1 && pile[pile.length - 2] === hash) pile.pop();
  else if (pile[pile.length - 1] !== hash) pile.push(hash);

  try {
    courant?.quitter?.();
  } catch {}
  courant = null;
  const mon = ++jeton;
  // Les toasts à action (« Ouvrir », « Voir ») n'ont plus de sens sur une autre page.
  for (const t of document.querySelectorAll('#toasts .toast')) if (t.querySelector('button')) t.remove();

  for (const a of document.querySelectorAll('.onglet')) {
    if (a.dataset.onglet === route.onglet) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  document.body.classList.toggle('plein-ecran', !!route.plein);
  const reglagesLien = $('#btn-reglages');
  if (route.titre === 'Réglages') reglagesLien.setAttribute('aria-current', 'page');
  else reglagesLien.removeAttribute('aria-current');
  const retour = $('#btn-retour');
  retour.hidden = !route.parent;
  retour.dataset.parent = route.parent || '';
  $('#btn-retour-texte').textContent = route.retour || 'Retour';
  titre(route.titre);
  $('#entete-date').textContent = dateLocale(aujourdhui());

  const racine = $('#contenu');
  const lent = setTimeout(() => mon === jeton && remplir(racine, chargement()), 200);
  racine.setAttribute('aria-busy', 'true');
  window.scrollTo(0, 0);

  const ctx = {
    racine,
    params,
    actif: () => mon === jeton,
    titre: (t) => mon === jeton && titre(t),
    majPastille,
  };
  const lancer = async () => {
    try {
      const r = await route.page(ctx);
      if (mon === jeton) courant = r || {};
      else r?.quitter?.();
    } catch (e) {
      if (mon === jeton) afficherErreur(racine, e, () => { remplir(racine, chargement()); lancer(); });
    } finally {
      clearTimeout(lent);
      if (mon === jeton) racine.removeAttribute('aria-busy');
    }
  };
  await lancer();
}

function retourArriere() {
  const parent = $('#btn-retour').dataset.parent || '#/';
  const precedent = pile[pile.length - 2];
  if (precedent && precedent.split('?')[0] === parent) history.back();
  else location.hash = parent;
}

// ---------------------------------------------------------------- Tirer pour actualiser
const CHAMPS_TEXTE = ['text', 'search', 'url', 'email', 'tel', 'password', 'number', 'textarea'];

// Un texte en cours de saisie serait perdu quand la page se redessine.
// La note de l'accueil est gardée en brouillon : elle ne compte pas.
function saisieEnCours() {
  return [...$('#contenu').querySelectorAll('input, textarea:not(.acc-note-texte)')]
    .some((c) => CHAMPS_TEXTE.includes(c.type) && (c === document.activeElement || c.value !== c.defaultValue));
}

async function actualiser() {
  navigator.serviceWorker?.getRegistration().then((reg) => reg?.update()).catch(() => {});
  let echec = false;
  const noter = () => { echec = true; }; // lecture refusée par le serveur (api.js)
  window.addEventListener('monmatin:echec', noter);
  try {
    await Promise.all([courant?.rafraichir ? courant.rafraichir() : router(), rafraichirPastille()]);
  } finally {
    window.removeEventListener('monmatin:echec', noter);
  }
  if (echec) throw new Error('Actualisation incomplète');
}

// ---------------------------------------------------------------- Bandeau hors ligne
window.addEventListener('monmatin:reseau', (e) => {
  const b = $('#hors-ligne');
  const { horsLigne, le } = e.detail || {};
  if (!horsLigne) {
    b.hidden = true;
    delete b.dataset.le;
    return;
  }
  // Une requête sans copie en cache ne remplace pas l'heure des données affichées.
  if (!le && !b.hidden && b.dataset.le) return;
  if (le) {
    b.dataset.le = le;
    const d = new Date(le);
    b.textContent = isoDate(d) === aujourdhui()
      ? `Hors ligne, données de ${heureDe(le)}`
      : `Hors ligne, données du ${d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} à ${heureDe(le)}`;
  } else {
    delete b.dataset.le;
    b.textContent = 'Hors ligne : connexion au serveur impossible.';
  }
  b.hidden = false;
});

// ---------------------------------------------------------------- Démarrage
// Première ouverture : si l'installation n'est pas terminée, on propose l'écran d'arrivée.
// Un échec réseau ou une réponse lente ne bloque jamais l'appli.
async function verifierInstallation() {
  if (estMaquette || cheminActuel() === '/bienvenue') return;
  try {
    const r = await Promise.race([
      api.get('/installation'),
      new Promise((_, refus) => setTimeout(() => refus(new Error('délai')), 4000)),
    ]);
    if (r && r.terminee === false) location.replace('#/bienvenue');
  } catch {}
}

async function init() {
  if (estMaquette) {
    $('#etiquette-maquette').hidden = false;
    $('#btn-reglages').hidden = true;
  }
  $('#btn-retour').addEventListener('click', retourArriere);
  window.addEventListener('hashchange', router);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    $('#entete-date').textContent = dateLocale(aujourdhui());
    rafraichirPastille();
    try {
      courant?.rafraichir?.();
    } catch {}
  });
  window.addEventListener('online', () => {
    courant?.rafraichir?.();
    rafraichirPastille();
  });
  window.addEventListener('offline', () => toast('Connexion perdue. Les données affichées peuvent dater.'));
  // Pas sur les pages à formulaires : la saisie en cours serait perdue.
  installerTirer({ actualiser, autorise: () => !['/reglages', '/bienvenue'].includes(cheminActuel()) && !saisieEnCours() });
  await verifierInstallation();
  router();
  rafraichirPastille();
  if ('serviceWorker' in navigator && window.isSecureContext) {
    // Un nouveau service worker prend la main : on recharge une seule fois pour avoir le code à jour.
    // Pas de rechargement à la toute première installation (aucun contrôleur auparavant).
    const avaitControleur = !!navigator.serviceWorker.controller;
    let rechargee = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!avaitControleur || rechargee) return;
      rechargee = true;
      location.reload();
    });
    navigator.serviceWorker.register('sw.js').then((reg) => reg.update()).catch(() => {});
  }
}
init();
