// Accueil : maintenant, bilan du jour, météo, prochains éléments, validations, priorités.
import { h, remplir, icone, lecteur, heure, heureDe, quand, dateLocale, aujourdhui, progression, etiquettePriorite, vide, toast } from '../ui.js';
import { api } from '../api.js';
import { marquerLu } from './bilan.js';
import { ligneTache, cocherTache } from './projets.js';

const TYPES = {
  cours: 'Cours',
  travail: 'Travail',
  trajet: 'Trajet',
  libre: 'Libre',
  nuit: 'Nuit',
  evenement: 'Événement',
};

export async function afficher(ctx) {
  let d = await api.get('/accueil');
  if (!ctx.actif()) return null;
  let bilanComplet = null;
  let chargementBilan = null;

  function prechargerBilan() {
    const b = d.bilan;
    if (!b?.disponible || (bilanComplet && bilanComplet.date === b.date)) return chargementBilan;
    chargementBilan = api.get(`/bilans/${b.date}`).then((x) => {
      bilanComplet = x;
      return x;
    }).catch(() => null);
    return chargementBilan;
  }

  // ------------------------------------------------ Cartes
  function carteMaintenant() {
    const s = d.statut_actuel;
    if (!s) return null;
    const horaires = [s.depuis ? `depuis ${heure(s.depuis)}` : null, s.jusqu_a ? `jusqu'à ${heure(s.jusqu_a)}` : null].filter(Boolean).join(' · ');
    return h('article', { class: `carte maintenant t-${s.type}` },
      h('p', { class: 'surtitre' }, h('span', { class: 'point', 'aria-hidden': 'true' }), 'Maintenant', h('span', { class: 'sr' }, ` : ${TYPES[s.type] || s.type}`)),
      h('h3', { class: 'maintenant-titre' }, s.libelle || TYPES[s.type]),
      horaires ? h('p', { class: 'meta' }, horaires) : null,
      s.suite ? h('p', { class: 'suite' }, s.suite) : null,
    );
  }

  function boutonsEcoute(date) {
    const actif = lecteur.cle === date && lecteur.etat !== 'arret';
    const lib = lecteur.cle === date && lecteur.etat === 'lecture' ? 'Pause' : lecteur.cle === date && lecteur.etat === 'pause' ? 'Reprendre' : 'Écouter';
    return [
      h('button', { type: 'button', class: 'btn-ecouter', onclick: () => ecouter(date) }, icone(lib === 'Pause' ? 'pause' : 'ecouter', 18), lib),
      actif ? h('button', { type: 'button', class: 'secondaire', onclick: () => lecteur.arreter(), 'aria-label': 'Arrêter la lecture' }, icone('stop', 16), 'Arrêter') : null,
    ];
  }

  async function ecouter(date) {
    if (lecteur.cle === date) return lecteur.basculer();
    // Le bilan est préchargé : la lecture démarre dans le geste de l'utilisateur (exigé par iOS).
    const b = bilanComplet?.date === date ? bilanComplet : await prechargerBilan();
    if (!b) return toast('Bilan introuvable pour l’instant.', { type: 'erreur' });
    lecteur.charger({ cle: b.date, texte: b.podcast?.texte, audioUrl: b.podcast?.audio_url || null });
    lecteur.ecouter();
  }

  function carteBilan() {
    const b = d.bilan;
    if (!b || !b.disponible) {
      return h('article', { class: 'carte bilan-absent' },
        h('h3', {}, 'Le bilan de ce matin n’est pas encore arrivé'),
        h('p', { class: 'meta' }, 'Il apparaîtra ici dès que les agents l’auront déposé.'),
        h('a', { class: 'lien-fleche', href: '#/bilan' }, 'Voir le dernier bilan', icone('suivant', 16)));
    }
    const enLecture = lecteur.cle === b.date && lecteur.etat !== 'arret';
    if (b.lu && !enLecture) {
      return h('article', { class: 'carte bilan-lu' },
        h('div', { class: 'carte-tete' }, h('h3', {}, `Bilan lu${b.lu_le ? ` à ${heureDe(b.lu_le)}` : ''}`), h('span', { class: 'etiquette ok' }, 'lu')),
        b.accroche ? h('p', { class: 'accroche' }, b.accroche) : null,
        h('a', { class: 'lien-fleche', href: '#/bilan' }, 'Relire le bilan', icone('suivant', 16)));
    }
    const minutes = b.mots ? Math.max(1, Math.round(b.mots / 150)) : null;
    return h('article', { class: 'carte bilan-pret' },
      h('h3', {}, 'Ton bilan du jour est prêt'),
      b.accroche ? h('p', { class: 'accroche' }, b.accroche) : null,
      minutes ? h('p', { class: 'meta' }, `${b.mots} mots · environ ${minutes} min d'écoute`) : null,
      h('div', { class: 'rangee', id: 'ecoute-accueil' }, boutonsEcoute(b.date), h('a', { class: 'bouton secondaire', href: '#/bilan' }, 'Lire')),
    );
  }

  function ligneMeteo() {
    const m = d.meteo;
    if (!m) return null;
    const temp = m.min_c != null && m.max_c != null ? `${m.min_c} à ${m.max_c} °C` : null;
    return h('article', { class: 'carte meteo-ligne' },
      h('p', {}, h('strong', {}, [temp, m.conditions].filter(Boolean).join(' · ') || 'Météo'), m.conseil ? h('span', { class: 'conseil' }, m.conseil) : null));
  }

  function prochainement() {
    const l = d.prochains || [];
    return [
      h('h2', {}, 'Prochainement'),
      l.length
        ? h('article', { class: 'carte carte-liste' }, h('ul', { class: 'liste prochains' }, l.map((p) => {
            const jour = !p.date || p.date === aujourdhui() ? '' : quand(p.date) === 'demain' ? 'demain' : dateLocale(p.date, { weekday: 'short', day: 'numeric' });
            return h('li', { class: `prochain t-${p.type}` },
              h('span', { class: 'prochain-heure' }, h('span', { class: 'prochain-jour' }, jour), p.debut ? heure(p.debut) : 'journée'),
              h('span', { class: 'prochain-corps' },
                h('span', { class: 'prochain-titre' }, h('span', { class: `etiquette t-${p.type}` }, TYPES[p.type] || p.type), ' ', p.titre && p.titre !== TYPES[p.type] ? p.titre : null),
                h('span', { class: 'meta' }, [p.fin ? `jusqu'à ${heure(p.fin)}` : null, p.lieu, p.dans !== jour ? p.dans : null].filter(Boolean).join(' · '))),
            );
          })))
        : vide('Rien de prévu sur les 7 prochains jours.'),
    ];
  }

  function aValider() {
    const n = d.a_valider || 0;
    ctx.majPastille(n);
    if (!n) return [h('h2', {}, 'À valider'), vide('Rien à valider.')];
    return [h('h2', {}, 'À valider'),
      h('a', { class: 'carte carte-lien a-valider', href: '#/valider' },
        h('span', { class: 'gros-nombre' }, String(n)),
        h('span', {}, `${n > 1 ? 'éléments attendent' : 'élément attend'} ta réponse`),
        h('span', { class: 'chevron', 'aria-hidden': 'true' }, icone('suivant', 18)))];
  }

  function priorites() {
    const taches = d.taches_du_jour || [];
    const projets = d.projets_actifs || [];
    return [
      h('h2', {}, 'Priorités'),
      taches.length
        ? h('article', { class: 'carte carte-liste' }, h('ul', { class: 'liste' }, taches.map((t) => ligneTache(t, { surCocher: cocherTache(taches, rendre), avecPriorite: true }))))
        : vide('Aucune tâche critique ou importante en attente.'),
      projets.length ? h('h2', { class: 'sous-titre' }, 'Projets en cours') : null,
      projets.map((p) => h('a', { class: 'carte carte-lien projet-court', href: `#/projets/${encodeURIComponent(p.id)}` },
        h('div', { class: 'carte-tete' }, h('h3', {}, p.titre), etiquettePriorite(p.priorite)),
        progression(p.avancement, `Avancement de ${p.titre}`),
        h('p', { class: 'meta' }, `${p.avancement} %${p.prochaine_action ? ` · ${p.prochaine_action}` : ''}`),
        h('span', { class: 'chevron', 'aria-hidden': 'true' }, icone('suivant', 18)))),
    ];
  }

  function rendre() {
    if (!ctx.actif()) return;
    ctx.titre(d.salutation || 'Bonjour');
    const cap = d.capture_planning;
    remplir(ctx.racine, 
      cap?.demandee ? h('div', { class: 'bandeau alerte', role: 'alert' }, h('strong', {}, 'Planning de travail à envoyer'), cap.message) : null,
      carteMaintenant(),
      carteBilan(),
      ligneMeteo(),
      prochainement(),
      aValider(),
      priorites(),
    );
  }

  // Lecture lancée → bilan marqué lu (une fois), et boutons mis à jour.
  let luEnvoye = false;
  const desabonner = lecteur.abonner((etat, cle) => {
    const b = d.bilan;
    if (!b || cle !== b.date) return;
    if (etat === 'lecture' && !b.lu && !luEnvoye) {
      luEnvoye = true;
      marquerLu(b.date).then((r) => {
        b.lu = true;
        b.lu_le = r?.lu_le || b.lu_le;
      }).catch(() => (luEnvoye = false));
    }
    const zone = document.getElementById('ecoute-accueil');
    if (zone && ctx.actif()) {
      if (etat === 'arret' && b.lu) rendre();
      else remplir(zone, ...boutonsEcoute(b.date).filter(Boolean), h('a', { class: 'bouton secondaire', href: '#/bilan' }, 'Lire'));
    }
  });

  async function rafraichir() {
    try {
      const n = await api.get('/accueil');
      if (!ctx.actif()) return;
      d = n;
      prechargerBilan();
      rendre();
    } catch {}
  }

  rendre();
  prechargerBilan();
  const minuteur = setInterval(() => !document.hidden && rafraichir(), 60000);
  return {
    quitter() {
      clearInterval(minuteur);
      desabonner();
    },
    rafraichir,
  };
}
