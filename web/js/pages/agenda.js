// Agenda, version simple : aujourd'hui et demain en détail, puis une ligne par jour.
// Pour le reste (ajouter, déplacer, détails), on renvoie vers Google Agenda.
import { h, remplir, icone, plage, dateLocale, joursDepuisAujourdhui, aujourdhui, ajouterJours, vide } from '../ui.js';
import { api } from '../api.js';

const AGENDA_URL = 'https://calendar.google.com/';

// Cours, travail et événements d'un jour, triés (sans les créneaux libres).
function occupations(jour) {
  const items = [];
  for (const c of jour.cours || []) items.push({ ...c, type: 'cours', nom: c.libelle || 'Cours' });
  for (const t of jour.travail || []) items.push({ ...t, type: 'travail', nom: t.libelle || 'Travail' });
  for (const e of jour.evenements || []) {
    if (e.toute_journee || !e.debut) items.push({ debut: '', type: 'evenement', nom: e.titre, lieu: e.lieu, journee: true });
    else items.push({ debut: e.debut, fin: e.fin, type: 'evenement', nom: e.titre, lieu: e.lieu });
  }
  return items.sort((a, b) => a.debut.localeCompare(b.debut));
}

function mentions(jour) {
  return [
    jour.vacances ? h('span', { class: 'etiquette ok' }, 'Vacances') : null,
    // Cours tirés des horaires habituels (aucun agenda ni calendrier iCal ne les confirme).
    jour.cours_source === 'fixe' && (jour.cours || []).length ? h('span', { class: 'etiquette neutre', title: 'Horaires habituels : aucun agenda ni calendrier ne confirme ces cours' }, 'Cours habituels') : null,
    jour.travail_statut === 'repos' ? h('span', { class: 'etiquette neutre' }, 'Repos') : null,
    jour.travail_statut === 'inconnu' ? h('span', { class: 'etiquette p-important' }, 'Travail inconnu') : null,
  ].filter(Boolean);
}

function carteJour(jour, titre) {
  const items = occupations(jour);
  // Chaque plage reste sur une ligne (pas de « 20 h – » / « 22 h » coupé).
  const plages = (jour.creneaux_libres || []).map(plage);
  const libres = plages.length ? plages.flatMap((p, i) => [i ? ', ' : null, h('span', { class: 'plage' }, p)]).filter(Boolean) : null;
  const m = mentions(jour);
  // titre null : vue jour, le jour est déjà nommé dans la navigation au-dessus.
  return h('article', { class: `carte jour${joursDepuisAujourdhui(jour.date) === 0 ? ' aujourdhui' : ''}` },
    titre ? h('div', { class: 'carte-tete' }, h('div', {}, h('h3', {}, titre), h('p', { class: 'meta' }, dateLocale(jour.date)))) : null,
    items.length
      ? h('ul', { class: 'frise' }, items.map((i) => h('li', { class: `f-${i.type}` },
          h('span', { class: 'heures' }, i.journee ? 'journée' : plage(i)),
          h('span', { class: 'f-nom' }, i.nom, i.lieu ? h('span', { class: 'meta' }, ` · ${i.lieu}`) : null))))
      : h('p', { class: 'meta' }, 'Rien de prévu.'),
    libres ? h('p', { class: 'libres' }, h('span', { class: 'f-libre-txt' }, 'Libre '), libres) : null,
    m.length ? h('div', { class: 'etiquettes mentions' }, m) : null,
  );
}

// Une ligne par jour : « Lun. 30 · Cours 14 h – 18 h · Anniversaire… »
function ligneJour(jour) {
  const items = occupations(jour);
  const resume = items.length
    ? items.map((i) => (i.journee ? i.nom : `${i.type === 'evenement' ? i.nom : i.nom} ${plage(i)}`)).join(' · ')
    : 'Rien de prévu';
  return h('li', { class: 'jour-ligne' },
    h('span', { class: 'jour-nom' }, dateLocale(jour.date, { weekday: 'short', day: 'numeric' })),
    h('span', { class: 'jour-resume' }, resume),
    h('span', { class: 'etiquettes' }, mentions(jour)),
  );
}

function titreJour(date) {
  const n = joursDepuisAujourdhui(date);
  if (n === 0) return "Aujourd'hui";
  if (n === 1) return 'Demain';
  if (n === -1) return 'Hier';
  const j = dateLocale(date, { weekday: 'long' });
  return j.charAt(0).toUpperCase() + j.slice(1);
}

// Vue choisie : « jour » par défaut à chaque ouverture de l'appli, « semaine » sur demande.
let vue = 'jour';

export async function afficher(ctx) {
  let jourAffiche = aujourdhui();
  let capture = null;
  const zone = h('div');
  remplir(ctx.racine, zone);

  async function charger() {
    const [planning, accueil] = await Promise.all([
      vue === 'jour' ? api.get(`/planning?debut=${jourAffiche}&jours=1`) : api.get(`/planning?debut=${aujourdhui()}&jours=7`),
      capture ? Promise.resolve(null) : api.get('/accueil').catch(() => null),
    ]);
    if (!ctx.actif()) return;
    if (accueil) capture = accueil.capture_planning;
    rendre(planning?.jours || []);
  }

  async function changer(action) {
    action();
    try {
      await charger();
    } catch (e) {
      remplir(zone, vide(`Impossible de charger : ${e.message}`));
    }
  }

  const bascule = () => h('div', { class: 'segments segments-2', role: 'tablist', 'aria-label': 'Affichage' },
    [['jour', 'Jour'], ['semaine', 'Semaine']].map(([v, l]) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(vue === v),
      onclick: () => vue !== v && changer(() => { vue = v; jourAffiche = aujourdhui(); }),
    }, l)));

  function rendre(jours) {
    const entete = [
      capture?.demandee ? h('div', { class: 'bandeau alerte', role: 'alert' }, h('strong', {}, 'Planning de travail à envoyer'), capture.message) : null,
      bascule(),
    ];
    const pied = h('a', { class: 'bouton secondaire agenda-ouvrir', href: AGENDA_URL, target: '_blank', rel: 'noopener noreferrer' }, 'Ouvrir Google Agenda', icone('externe', 16));

    if (vue === 'jour') {
      const jour = jours[0];
      const estAujourdhui = jourAffiche === aujourdhui();
      remplir(zone, entete,
        h('div', { class: 'jour-nav' },
          h('button', { type: 'button', class: 'secondaire btn-carre', 'aria-label': 'Jour précédent', onclick: () => changer(() => { jourAffiche = ajouterJours(jourAffiche, -1); }) }, icone('precedent', 20)),
          h('div', { class: 'jour-nav-libelle' },
            h('strong', {}, titreJour(jourAffiche)),
            estAujourdhui ? h('span', { class: 'meta' }, dateLocale(jourAffiche))
              : h('button', { type: 'button', class: 'lien-bouton', onclick: () => changer(() => { jourAffiche = aujourdhui(); }) }, "Revenir à aujourd'hui")),
          h('button', { type: 'button', class: 'secondaire btn-carre', 'aria-label': 'Jour suivant', onclick: () => changer(() => { jourAffiche = ajouterJours(jourAffiche, 1); }) }, icone('suivant', 20)),
        ),
        jour ? carteJour(jour, null) : vide('Aucune donnée pour ce jour.'),
        pied,
      );
      return;
    }

    // Semaine : aujourd'hui et demain en détail, puis une ligne par jour.
    const auj = jours.find((j) => joursDepuisAujourdhui(j.date) === 0);
    const dem = jours.find((j) => joursDepuisAujourdhui(j.date) === 1);
    const suite = jours.filter((j) => joursDepuisAujourdhui(j.date) > 1);
    remplir(zone, entete,
      !jours.length ? vide('Aucun jour à afficher.') : null,
      auj ? carteJour(auj, "Aujourd'hui") : null,
      dem ? carteJour(dem, 'Demain') : null,
      suite.length ? h('h2', {}, 'Cette semaine') : null,
      suite.length ? h('ul', { class: 'carte semaine-courte' }, suite.map(ligneJour)) : null,
      pied,
    );
  }

  await charger();
  return { rafraichir: () => charger().catch(() => {}) };
}
