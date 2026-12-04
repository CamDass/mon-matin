// Accueil : maintenant, bilan du jour, météo, prochains éléments, validations, priorités.
import { h, remplir, icone, lecteur, heure, heureDe, quand, dateLocale, aujourdhui, vide, toast } from '../ui.js';
import { api } from '../api.js';
import { marquerLu } from './bilan.js';
import { cocherTache } from './projets.js';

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

  // ------------------------------------------------ Mise en page « Aube » (identique à la maquette)
  const minutes = (hm) => (hm ? Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5)) : null);
  const maintenantMin = () => minutes((d.maintenant || '').slice(11, 16));
  const TYPE_CLASSE = { cours: 'cours', travail: 'travail', evenement: 'evt', libre: 'libre', trajet: 'trajet', nuit: 'nuit' };

  // Frise du jour : du début du premier engagement à la fin du dernier, marqueur sur l'heure actuelle.
  function frise() {
    const j = d.aujourdhui;
    if (!j) return null;
    const occ = [
      ...(j.travail || []).map((p) => ({ ...p, type: 'travail' })),
      ...(j.cours || []).map((p) => ({ ...p, type: 'cours' })),
      ...(j.evenements || []).filter((e) => !e.toute_journee && e.debut && e.fin).map((e) => ({ debut: e.debut, fin: e.fin, type: 'evt' })),
    ].map((p) => ({ ...p, a: minutes(p.debut), b: minutes(p.fin) })).sort((x, y) => x.a - y.a);
    if (!occ.length) return null;
    const debut = occ[0].a;
    const fin = Math.max(...occ.map((p) => p.b));
    const blocs = [...occ, ...(j.creneaux_libres || []).map((p) => ({ type: 'libre', a: Math.max(minutes(p.debut), debut), b: Math.min(minutes(p.fin), fin) }))]
      .filter((p) => p.b > p.a).sort((x, y) => x.a - y.a);
    const segments = [];
    let t = debut;
    for (const p of blocs) {
      if (p.a > t) segments.push({ type: 'gap', duree: p.a - t });
      if (p.b > t) {
        segments.push({ type: p.type, duree: p.b - Math.max(p.a, t) });
        t = p.b;
      }
    }
    const total = fin - debut;
    const pos = (m) => ((m - debut) / total) * 100;
    const fmt = (m) => heure(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
    const now = maintenantMin();
    const prochain = occ.find((p) => p.a > (now ?? -1) && p.a > debut);
    const milieu = prochain && pos(prochain.a) > 18 && pos(prochain.a) < 82 ? prochain.a : null;
    return [
      h('div', { class: 'acc-tl', 'aria-hidden': 'true' },
        segments.map((s) => h('span', { class: `t-${s.type}`, style: `flex:${s.duree}` })),
        now != null && now >= debut && now <= fin ? h('i', { class: 'acc-tl-mark', style: `left:${pos(now)}%` }) : null),
      h('div', { class: 'acc-tl-leg', 'aria-hidden': 'true' },
        h('span', { style: 'left:0' }, fmt(debut)),
        milieu != null ? h('span', { class: 'mil', style: `left:${pos(milieu)}%` }, fmt(milieu)) : null,
        h('span', { style: 'right:0' }, fmt(fin))),
    ];
  }

  function carteMaintenant() {
    const s = d.statut_actuel;
    if (!s) return null;
    const plageTxt = s.depuis && s.jusqu_a ? `${heure(s.depuis)} – ${heure(s.jusqu_a)}` : s.jusqu_a ? `jusqu'à ${heure(s.jusqu_a)}` : '';
    const suite = s.suite ? s.suite.charAt(0).toLowerCase() + s.suite.slice(1) : null;
    return h('section', { class: 'acc-blk', 'aria-label': 'Maintenant' },
      h('p', { class: 'acc-label' }, h('span', {}, 'Maintenant'), h('span', { class: 'tnum' }, heure((d.maintenant || '').slice(11, 16)))),
      h('div', { class: 'acc-now' },
        h('span', { class: `acc-dot k-${TYPE_CLASSE[s.type] || 'trajet'}`, 'aria-hidden': 'true' }),
        h('strong', { class: 'acc-state' }, s.libelle || TYPES[s.type] || s.type),
        plageTxt ? h('span', { class: 'acc-time tnum' }, plageTxt) : null),
      frise(),
      suite ? h('p', { class: 'acc-next' }, 'Ensuite : ', suite.replace(/\.$/, ''), '.') : null,
    );
  }

  function boutonsEcoute(date) {
    const actif = lecteur.cle === date && lecteur.etat !== 'arret';
    const lib = lecteur.cle === date && lecteur.etat === 'lecture' ? 'Pause' : lecteur.cle === date && lecteur.etat === 'pause' ? 'Reprendre' : 'Écouter';
    return [
      h('button', { type: 'button', class: 'acc-btn primaire btn-ecouter', onclick: () => ecouter(date) }, icone(lib === 'Pause' ? 'pause' : 'ecouter', 16), lib),
      actif ? h('button', { type: 'button', class: 'acc-btn fantome', onclick: () => lecteur.arreter(), 'aria-label': 'Arrêter la lecture' }, icone('stop', 14), 'Arrêter') : null,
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
    const duree = b?.mots ? `${Math.max(1, Math.round(b.mots / 150))} min` : '';
    const lire = (txt) => h('a', { class: 'acc-btn fantome', href: '#/bilan' }, txt);
    if (!b || !b.disponible) {
      return h('section', { class: 'acc-blk acc-bilan', 'aria-label': 'Bilan du jour' },
        h('p', { class: 'acc-label' }, h('span', {}, 'Bilan')),
        h('h3', { class: 'acc-bilan-titre' }, 'Le bilan de ce matin n’est pas encore arrivé'),
        h('p', { class: 'acc-bilan-hook' }, 'Il apparaîtra ici dès que les agents l’auront déposé.'),
        h('div', { class: 'acc-actions' }, lire('Voir le dernier bilan')));
    }
    const enLecture = lecteur.cle === b.date && lecteur.etat !== 'arret';
    const lu = b.lu && !enLecture;
    return h('section', { class: `acc-blk acc-bilan${lu ? ' lu' : ''}`, 'aria-label': 'Bilan du jour' },
      h('p', { class: 'acc-label' }, h('span', {}, 'Bilan'), h('span', { class: 'tnum' }, lu && b.lu_le ? `lu à ${heureDe(b.lu_le)}` : duree)),
      h('h3', { class: 'acc-bilan-titre' }, lu ? 'Bilan du jour lu' : 'Ton bilan du jour est prêt'),
      b.accroche ? h('p', { class: 'acc-bilan-hook' }, b.accroche) : null,
      h('div', { class: 'acc-actions', id: 'ecoute-accueil' }, boutonsEcoute(b.date), lire(lu ? 'Relire' : 'Lire')),
    );
  }

  function ligneMeteo() {
    const m = d.meteo;
    if (!m) return null;
    const temp = m.min_c != null && m.max_c != null ? `${m.min_c} à ${m.max_c} °C` : null;
    return h('p', { class: 'acc-meteo' }, icone('meteo', 20),
      h('span', {}, temp ? h('b', {}, temp) : null, temp && m.conditions ? ' · ' : null, m.conditions || null));
  }

  function prochainement() {
    const l = d.prochains || [];
    if (!l.length) return [h('h4', { class: 'acc-sec-titre' }, 'Prochainement'), vide('Rien de prévu sur les 7 prochains jours.')];
    return h('section', { class: 'acc-sec' },
      h('h4', { class: 'acc-sec-titre' }, 'Prochainement'),
      h('ul', { class: 'acc-list' }, l.slice(0, 4).map((p) => {
        const jour = !p.date || p.date === aujourdhui() ? null : quand(p.date) === 'demain' ? 'demain' : dateLocale(p.date, { weekday: 'long', day: 'numeric', month: 'long' });
        const horaire = p.debut ? (p.fin ? `${heure(p.debut)} – ${heure(p.fin)}` : heure(p.debut)) : 'toute la journée';
        const generique = !p.titre || p.titre === TYPES[p.type];
        const titre = generique ? (jour ? jour.charAt(0).toUpperCase() + jour.slice(1) : "Aujourd'hui") : p.titre;
        const sous = [generique ? null : jour, horaire, p.lieu].filter(Boolean).join(' · ');
        return h('li', { class: 'acc-row' },
          h('span', { class: `acc-kind k-${TYPE_CLASSE[p.type] || 'evt'}` }, TYPES[p.type] || p.type),
          h('span', { class: 'acc-row-main' }, h('b', {}, titre), h('span', { class: 'tnum' }, sous)),
          h('span', { class: 'acc-rel tnum' }, p.dans || ''));
      })));
  }

  function priorites() {
    const taches = d.taches_du_jour || [];
    const projets = d.projets_actifs || [];
    ctx.majPastille(d.a_valider || 0);
    if (!taches.length && !projets.length) return [h('h4', { class: 'acc-sec-titre' }, 'Priorités'), vide('Aucune priorité en attente.')];
    const cocher = cocherTache(taches, rendre);
    const PRIO = { critique: ['crit', 'Critique'], important: ['imp', 'Important'], rappel: ['rap', 'Rappel'] };
    return h('section', { class: 'acc-sec' },
      h('h4', { class: 'acc-sec-titre' }, 'Priorités'),
      h('ul', { class: 'acc-list' },
        taches.slice(0, 3).map((t) => {
          const [k, lib] = PRIO[t.priorite] || PRIO.rappel;
          const id = `acc-t-${t.id}`;
          return h('li', { class: `acc-row acc-task${t.fait ? ' fait' : ''}` },
            h('input', { type: 'checkbox', class: `acc-chk k-${k}`, id, checked: t.fait, 'aria-label': `Marquer « ${t.titre} » comme fait`, onchange: (e) => cocher(t, e.target.checked) }),
            h('label', { class: 'acc-task-t', for: id }, t.titre),
            h('span', { class: `acc-tag k-${k}` }, lib));
        }),
        projets.map((p) => h('li', { class: 'acc-row acc-prow' },
          h('a', { class: 'acc-prow-lien', href: `#/projets/${encodeURIComponent(p.id)}` },
            h('span', { class: 'acc-row-main' }, h('b', {}, p.titre), h('span', {}, `Projet${p.prochaine_action ? ` · prochaine action : ${p.prochaine_action}` : ''}`)),
            h('span', { class: 'acc-pct tnum' }, `${p.avancement} %`),
            h('div', { class: 'acc-bar', role: 'progressbar', 'aria-label': `Avancement de ${p.titre}`, 'aria-valuenow': p.avancement, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('span', { style: `width:${p.avancement}%` })))))),
    );
  }

  // Note pour l'assistant : une phrase de contexte (« j'étais à la salle »), lue au prochain bilan.
  function noteKron() {
    const zone = h('textarea', {
      class: 'acc-note-texte', rows: 2, maxlength: 2000, name: 'note', 'aria-label': 'Note pour l’assistant',
      placeholder: "J'étais à la salle, j'ai fini le setup mail, j'étais en retard…", enterkeyhint: 'send',
    });
    const n = d.notes_en_attente || 0;
    const etat = h('span', { class: 'tnum' }, n ? `${n} en attente` : '');
    const envoyer = async (e) => {
      e.preventDefault();
      const texte = zone.value.trim();
      if (!texte) return zone.focus();
      bouton.disabled = true;
      try {
        await api.post('/notes', { texte });
        zone.value = '';
        d.notes_en_attente = (d.notes_en_attente || 0) + 1;
        etat.textContent = `${d.notes_en_attente} en attente`;
        toast('Noté. L’assistant en parlera au prochain bilan.');
      } catch (err) {
        toast(err.message || 'Note non envoyée', { type: 'erreur' });
      } finally {
        bouton.disabled = false;
      }
    };
    const bouton = h('button', { type: 'submit', class: 'acc-btn primaire' }, 'Envoyer');
    return h('form', { class: 'acc-blk acc-note', onsubmit: envoyer },
      h('p', { class: 'acc-label' }, 'Note pour l’assistant', etat),
      zone,
      h('div', { class: 'acc-actions' }, bouton),
    );
  }

  function rendre() {
    if (!ctx.actif()) return;
    ctx.titre('Ta journée');
    const cap = d.capture_planning;
    remplir(ctx.racine,
      cap?.demandee ? h('div', { class: 'bandeau alerte', role: 'alert' }, h('strong', {}, 'Planning de travail à envoyer'), cap.message) : null,
      h('div', { class: 'acc' },
        carteMaintenant(),
        carteBilan(),
        ligneMeteo(),
        noteKron(),
        prochainement(),
        priorites(),
      ),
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
      else remplir(zone, ...boutonsEcoute(b.date).filter(Boolean), h('a', { class: 'acc-btn fantome', href: '#/bilan' }, b.lu ? 'Relire' : 'Lire'));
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
