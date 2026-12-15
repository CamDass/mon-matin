// Accueil : maintenant, bilan du jour, météo, prochains éléments, validations, priorités.
import { h, remplir, icone, lecteur, boutonMusique, heure, heureDe, quand, dateLocale, aujourdhui, vide, toast, ilYa, pluriel } from '../ui.js';
import { api } from '../api.js';
import { marquerLu } from './bilan.js';
import { cocherTache } from './projets.js';
import { calculerPiste } from '../frise.js';

const TYPES = {
  cours: 'Cours',
  travail: 'Travail',
  trajet: 'Trajet',
  libre: 'Libre',
  nuit: 'Nuit',
  evenement: 'Événement',
};

// Note pour l'assistant en cours de frappe : la page se redessine, le texte ne doit pas se perdre.
let brouillonNote = '';
// Dernière requête météo envoyée : pas de nouvelle requête avant 1 minute (changement de page, rechargements rapides).
let dernierReleveMeteo = 0;
const DELAI_METEO_MS = 60_000;

export async function afficher(ctx) {
  let d = await api.get('/accueil');
  if (!ctx.actif()) return null;
  let bilanComplet = null;
  let chargementBilan = null;

  function prechargerBilan() {
    const b = d.bilan;
    // Audio encore en préparation : on relit le bilan à chaque rafraîchissement pour récupérer le fichier dès qu'il existe.
    const p = bilanComplet?.date === b?.date ? bilanComplet?.podcast : null;
    const audioAttendu = !!p && ((!p.audio_url && p.audio_etat === 'en_preparation') || p.musique_etat === 'en_preparation');
    if (!b?.disponible || (bilanComplet && bilanComplet.date === b.date && !audioAttendu)) return chargementBilan;
    chargementBilan = api.get(`/bilans/${b.date}`).then((x) => {
      bilanComplet = x;
      // Le fichier vient d'arriver : le lecteur bascule sans interrompre une lecture en cours.
      if (lecteur.cle === x.date && x.podcast?.audio_url) lecteur.charger(sourceDe(x));
      if (x.podcast?.audio_musique_url) majEcoute(); // la note de musique apparaît
      return x;
    }).catch(() => null);
    return chargementBilan;
  }

  const sourceDe = (x) => ({
    cle: x.date, texte: x.podcast?.texte, audioUrl: x.podcast?.audio_url || null, audioMusiqueUrl: x.podcast?.audio_musique_url || null,
  });

  // Redessine seulement les boutons d'écoute de la carte Bilan.
  function majEcoute() {
    const zone = document.getElementById('ecoute-accueil');
    const b = d.bilan;
    if (!zone || !b || !ctx.actif()) return;
    remplir(zone, ...(b.avec_texte === false ? [] : boutonsEcoute(b.date).filter(Boolean)), h('a', { class: 'acc-btn fantome', href: '#/bilan' }, b.lu ? 'Relire' : 'Lire'));
  }

  // ------------------------------------------------ Mise en page « Aube » (identique à la maquette)
  const minutes = (hm) => (hm ? Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5)) : null);
  const maintenantMin = () => minutes((d.maintenant || '').slice(11, 16));
  const TYPE_CLASSE = { cours: 'cours', travail: 'travail', evenement: 'evt', libre: 'libre', trajet: 'trajet', nuit: 'nuit' };

  // Position de la frise gardée entre deux rendus : minute (absolue) au bord gauche + instant du dernier défilement.
  const etatFrise = { minute: null, t: 0 };
  const GARDE_DEFILEMENT = 2 * 60 * 1000;

  // Frise : piste défilante (6 h de passé, 36 h d'avenir). Rien n'est dessiné hors cours, travail et événements.
  function frise() {
    const j = d.aujourdhui;
    if (!j) return null;
    // Un événement horaire sans fin compte 1 h.
    const extraire = (jour) => [
      ...(jour?.travail || []).map((p) => ({ ...p, type: 'travail', titre: p.libelle })),
      ...(jour?.cours || []).map((p) => ({ ...p, type: 'cours', titre: p.libelle })),
      ...(jour?.evenements || []).filter((e) => !e.toute_journee && e.debut).map((e) => ({ debut: e.debut, fin: e.fin, type: 'evt', titre: e.titre, lieu: e.lieu })),
    ].map((p) => {
      const debut = minutes(p.debut);
      const fin = p.fin ? minutes(p.fin) : p.type === 'evt' ? debut + 60 : null;
      return { type: p.type, debut, fin, titre: p.titre || null, lieu: p.lieu || null };
    });
    const f = calculerPiste({
      jours: [j, d.demain, d.apres_demain].map((x) => ({ occupations: extraire(x) })),
      maintenant: maintenantMin(),
    });
    if (!f) return null;
    const fmt = (m) => {
      const r = Math.round(m) % 1440;
      return heure(`${String(Math.floor(r / 60)).padStart(2, '0')}:${String(r % 60).padStart(2, '0')}`);
    };
    const NOMS = { ...TYPES, evt: 'Événement' };
    const horaireSegment = (s) => `${fmt(s.reel_a)} – ${fmt(s.reel_b)}${s.reel_b > 1440 && s.reel_a < 1440 ? ' (demain)' : ''}`;
    // Les gaps (temps sans rien) ne sont pas interactifs.
    const blocs = f.segments.map((s, i) => (s.type === 'gap' ? -1 : i)).filter((i) => i >= 0);
    const total = f.fin - f.debut;
    const largeurFenetre = f.fenetre.fin - f.fenetre.debut;
    const pct = (m) => ((m - f.debut) / total) * 100;

    // Graduations : en bord de piste, on les aligne vers l'intérieur pour qu'elles ne soient pas rognées.
    const graduations = f.graduations.filter((m) => !f.minuits.includes(m)).map((m) => {
      const p = pct(m);
      return h('span', { class: p < 4 ? 'bord-g' : p > 96 ? 'bord-d' : '', style: `left:${p}%` }, fmt(m));
    });
    const barre = h('div', { class: 'acc-tl' },
      f.segments.map((s) => h('span', { class: `t-${s.type}`, style: `flex:${s.duree}` })),
      f.minuits.map((m) => h('i', { class: 'acc-tl-minuit', style: `left:${pct(m)}%` })),
      f.curseur != null ? h('i', { class: 'acc-tl-mark', style: `left:${f.curseur}%` }) : null);
    const legende = h('div', { class: 'acc-tl-leg', 'aria-hidden': 'true' },
      graduations,
      f.minuits.map((m) => {
        const premier = m / 1440 === 1; // le premier minuit s'écrit comme une heure, les suivants portent le jour
        const date = premier ? null : d.apres_demain?.date;
        const nom = premier ? fmt(m) : date ? dateLocale(date, { weekday: 'short' }) : 'après-demain';
        return h('span', { class: premier ? '' : 'demain', style: `left:${pct(m)}%` }, nom);
      }));
    const piste = h('div', { class: 'acc-tl-piste', style: `width:${(total / largeurFenetre) * 100}%` }, barre, legende);
    const zone = h('div', {
      class: 'acc-tl-zone', role: 'button', tabindex: '0',
      'aria-label': `Frise de la journée, de ${fmt(f.debut)} à ${fmt(f.fin)}, défilable`,
    }, piste);
    const bulle = h('div', { class: 'acc-tl-bulle', role: 'status', 'aria-live': 'polite' });
    const retour = h('button', { type: 'button', class: 'acc-tl-retour', hidden: true }, 'Maintenant');
    const enveloppe = h('div', { class: 'acc-tl-wrap' }, zone, bulle, retour);
    const cles = h('p', { class: 'acc-tl-cles' },
      [['cours', 'Cours'], ['travail', 'Travail'], ['evt', 'Événement']].map(([k, lib]) =>
        h('span', {}, h('i', { class: `acc-dot k-${k}`, 'aria-hidden': 'true' }), lib)));

    const reduit = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
    const pxParMinute = () => piste.offsetWidth / total;
    const versPx = (minute) => (minute - f.debut) * pxParMinute();

    // Les défilements déclenchés par le code ne comptent pas comme un geste de l'utilisateur.
    let ignorerJusqua = 0;
    function allerA(px, doucement) {
      const lisse = doucement && !reduit();
      ignorerJusqua = Date.now() + (lisse ? 1000 : 150);
      zone.scrollTo({ left: px, behavior: lisse ? 'smooth' : 'auto' });
    }
    function majRetour() {
      const x = f.curseur != null ? versPx(f.debut + (f.curseur / 100) * total) : null;
      const hors = x != null && (x < zone.scrollLeft || x > zone.scrollLeft + zone.clientWidth);
      retour.hidden = !hors;
      if (hors) retour.textContent = x < zone.scrollLeft ? '← Maintenant' : 'Maintenant →';
    }
    zone.addEventListener('scroll', () => {
      majRetour();
      fermer();
      if (Date.now() < ignorerJusqua) return;
      etatFrise.minute = f.debut + zone.scrollLeft / pxParMinute();
      etatFrise.t = Date.now();
    }, { passive: true });
    retour.addEventListener('click', () => {
      etatFrise.t = 0;
      allerA(versPx(f.fenetre.debut), true);
    });

    // Position initiale : celle de la fenêtre glissante, ou celle laissée par l'utilisateur il y a moins de 2 min.
    let place = false;
    const observateur = new ResizeObserver(() => {
      if (!zone.isConnected) return observateur.disconnect();
      if (!zone.clientWidth) return;
      const garde = etatFrise.minute != null && Date.now() - etatFrise.t < GARDE_DEFILEMENT;
      if (!place || !garde) allerA(versPx(garde ? etatFrise.minute : f.fenetre.debut), false);
      place = true;
      majRetour();
    });
    observateur.observe(zone);

    // Bulle : posée sur la piste (x en px), mais gardée dans la partie visible ; disparaît après 4 s.
    let minuteur = null;
    let indexCourant = -1;
    function fermer() {
      clearTimeout(minuteur);
      bulle.classList.remove('visible');
    }
    function montrer(i, x) {
      indexCourant = i;
      const s = f.segments[i];
      const detail = [horaireSegment(s), s.lieu].filter(Boolean).join(' · ');
      bulle.replaceChildren(h('b', {}, s.titre || NOMS[s.type] || s.type), h('span', {}, detail));
      bulle.classList.add('visible');
      const largeur = zone.clientWidth;
      const demi = bulle.offsetWidth / 2;
      const relatif = x - zone.scrollLeft;
      bulle.style.left = `${Math.min(Math.max(relatif, demi), Math.max(demi, largeur - demi))}px`;
      clearTimeout(minuteur);
      minuteur = setTimeout(fermer, 4000);
    }
    // Un glissement à la souris de plus de 5 px n'est pas un clic.
    let glisse = false;
    zone.addEventListener('click', (ev) => {
      if (glisse) return;
      const r = piste.getBoundingClientRect();
      const x = Math.min(Math.max(ev.clientX - r.left, 0), r.width);
      const minute = f.debut + (x / r.width) * total;
      let i = f.segments.findIndex((s) => minute >= s.a && minute < s.b);
      if (i < 0) i = f.segments.length - 1;
      if (f.segments[i].type === 'gap') {
        indexCourant = -1;
        return fermer();
      }
      montrer(i, x);
    });
    zone.addEventListener('keydown', (ev) => {
      if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') {
        if (ev.key === 'Escape') fermer();
        return;
      }
      ev.preventDefault();
      if (!blocs.length) return;
      let k = blocs.indexOf(indexCourant);
      if (k < 0) {
        // Premier appui : le bloc en cours ou, à défaut, le prochain (sinon le dernier).
        const m = f.curseur != null ? f.debut + (f.curseur / 100) * total : f.fenetre.debut;
        k = blocs.findIndex((b) => f.segments[b].b > m);
        if (k < 0) k = blocs.length - 1;
      } else {
        k = Math.min(blocs.length - 1, Math.max(0, k + (ev.key === 'ArrowRight' ? 1 : -1)));
      }
      const i = blocs[k];
      const s = f.segments[i];
      const x = versPx((s.a + s.b) / 2);
      // Segment hors de vue : on fait défiler pour le centrer.
      if (x < zone.scrollLeft || x > zone.scrollLeft + zone.clientWidth) {
        const cible = x - zone.clientWidth / 2;
        allerA(cible, true);
        etatFrise.minute = f.debut + cible / pxParMinute();
        etatFrise.t = Date.now();
        montrer(i, x);
        return;
      }
      montrer(i, x);
    });

    // Souris : glisser pour faire défiler (le tactile défile nativement).
    let depart = null;
    zone.addEventListener('pointerdown', (ev) => {
      if (ev.pointerType !== 'mouse' || ev.button !== 0) return;
      depart = { x: ev.clientX, gauche: zone.scrollLeft, id: ev.pointerId, actif: false };
    });
    zone.addEventListener('pointermove', (ev) => {
      if (!depart || ev.pointerId !== depart.id) return;
      const dx = ev.clientX - depart.x;
      if (!depart.actif && Math.abs(dx) <= 5) return;
      if (!depart.actif) {
        depart.actif = true;
        glisse = true;
        zone.setPointerCapture(ev.pointerId);
        zone.classList.add('glisse');
      }
      zone.scrollLeft = depart.gauche - dx;
    });
    const finGlisse = (ev) => {
      if (!depart || ev.pointerId !== depart.id) return;
      if (depart.actif) {
        zone.classList.remove('glisse');
        setTimeout(() => { glisse = false; }, 0); // le clic qui suit le relâchement est ignoré
      }
      depart = null;
    };
    zone.addEventListener('pointerup', finGlisse);
    zone.addEventListener('pointercancel', finGlisse);

    // Clic ailleurs : on ferme ; l'écouteur se retire quand la page est re-rendue.
    const dehors = (ev) => {
      if (!enveloppe.isConnected) return document.removeEventListener('click', dehors, true);
      if (!enveloppe.contains(ev.target)) fermer();
    };
    document.addEventListener('click', dehors, true);

    return h('div', { class: 'acc-tl-bloc' }, enveloppe, cles);
  }

  // « demain à 9 h 30 », « dans 2 h » : `dans` vient du serveur, l'heure s'ajoute pour demain et au-delà.
  function quandProchain(p) {
    if (!p.debut || !p.dans || /^(dans \d+ (min|h)|maintenant)/.test(p.dans)) return p.dans || '';
    return `${p.dans} à ${heure(p.debut)}`;
  }

  function carteMaintenant() {
    const s = d.statut_actuel;
    if (!s) return null;
    const prochain = (d.prochains || [])[0] || null;
    const libreOuNuit = ['libre', 'trajet', 'nuit'].includes(s.type);
    const heureNow = heure((d.maintenant || '').slice(11, 16));
    if (libreOuNuit) {
      const quandTxt = prochain ? quandProchain(prochain) : '';
      return h('section', { class: 'acc-blk', 'aria-label': 'Ensuite' },
        h('p', { class: 'acc-label' }, h('span', {}, 'Ensuite'), h('span', { class: 'tnum' }, heureNow)),
        h('div', { class: 'acc-now' },
          h('span', { class: `acc-dot k-${prochain ? TYPE_CLASSE[prochain.type] || 'evt' : 'trajet'}`, 'aria-hidden': 'true' }),
          h('strong', { class: 'acc-state' }, prochain ? prochain.titre || TYPES[prochain.type] || prochain.type : 'Rien de prévu'),
          quandTxt ? h('span', { class: 'acc-time' }, quandTxt) : null),
        frise());
    }
    const plageTxt = s.depuis && s.jusqu_a ? `${heure(s.depuis)} – ${heure(s.jusqu_a)}` : s.jusqu_a ? `jusqu'à ${heure(s.jusqu_a)}` : '';
    const suivant = prochain ? `${prochain.titre || TYPES[prochain.type] || prochain.type} ${quandProchain(prochain)}`.trim() : null;
    return h('section', { class: 'acc-blk', 'aria-label': 'Maintenant' },
      h('p', { class: 'acc-label' }, h('span', {}, 'Maintenant'), h('span', { class: 'tnum' }, heureNow)),
      h('div', { class: 'acc-now' },
        h('span', { class: `acc-dot k-${TYPE_CLASSE[s.type] || 'trajet'}`, 'aria-hidden': 'true' }),
        h('strong', { class: 'acc-state' }, s.libelle || TYPES[s.type] || s.type),
        plageTxt ? h('span', { class: 'acc-time tnum' }, plageTxt) : null),
      s.lieu ? h('p', { class: 'acc-next' }, s.lieu) : null,
      frise(),
      suivant ? h('p', { class: 'acc-next' }, 'Ensuite : ', suivant, '.') : null,
    );
  }

  function boutonsEcoute(date) {
    const actif = lecteur.cle === date && lecteur.etat !== 'arret';
    const lib = lecteur.cle === date && lecteur.etat === 'lecture' ? 'Pause' : lecteur.cle === date && lecteur.etat === 'pause' ? 'Reprendre' : 'Écouter';
    return [
      h('button', { type: 'button', class: 'acc-btn primaire btn-ecouter', onclick: () => ecouter(date) }, icone(lib === 'Pause' ? 'pause' : 'ecouter', 16), lib),
      actif ? h('button', { type: 'button', class: 'acc-btn fantome', onclick: () => lecteur.arreter(), 'aria-label': 'Arrêter la lecture' }, icone('stop', 14), 'Arrêter') : null,
      bilanComplet?.date === date && bilanComplet.podcast?.audio_musique_url ? boutonMusique('acc-btn fantome', majEcoute) : null,
    ];
  }

  async function ecouter(date) {
    if (lecteur.cle === date) return lecteur.basculer();
    // Le bilan est préchargé : la lecture démarre dans le geste de l'utilisateur (exigé par iOS).
    const b = bilanComplet?.date === date ? bilanComplet : await prechargerBilan();
    if (!b) return toast('Bilan introuvable pour l’instant.', { type: 'erreur' });
    lecteur.charger(sourceDe(b));
    lecteur.ecouter();
  }

  function carteBilan() {
    const b = d.bilan;
    const duree = b?.mots && b.avec_texte !== false ? `${Math.max(1, Math.round(b.mots / 150))} min` : '';
    const lire = (txt) => h('a', { class: 'acc-btn fantome', href: '#/bilan' }, txt);
    if (!b || !b.disponible) {
      return h('section', { class: 'acc-blk acc-bilan', 'aria-label': 'Bilan du jour' },
        h('p', { class: 'acc-label' }, h('span', {}, 'Bilan')),
        h('h3', { class: 'acc-bilan-titre' }, 'Le bilan de ce matin n’est pas encore arrivé'),
        h('p', { class: 'acc-bilan-hook' }, 'Il apparaîtra ici dès qu’il sera prêt.'),
        h('div', { class: 'acc-actions' }, lire('Voir le dernier bilan')));
    }
    const enLecture = lecteur.cle === b.date && lecteur.etat !== 'arret';
    const lu = b.lu && !enLecture;
    return h('section', { class: `acc-blk acc-bilan${lu ? ' lu' : ''}`, 'aria-label': 'Bilan du jour' },
      h('p', { class: 'acc-label' }, h('span', {}, 'Bilan'), h('span', { class: 'tnum' }, lu && b.lu_le ? `lu à ${heureDe(b.lu_le)}` : duree)),
      h('h3', { class: 'acc-bilan-titre' }, lu ? 'Bilan du jour lu' : 'Ton bilan du jour est prêt'),
      b.accroche ? h('p', { class: 'acc-bilan-hook' }, b.accroche) : null,
      h('div', { class: 'acc-actions', id: 'ecoute-accueil' }, b.avec_texte === false ? null : boutonsEcoute(b.date), lire(lu ? 'Relire' : 'Lire')),
      bilanComplet?.date === b.date && !bilanComplet.podcast?.audio_url && bilanComplet.podcast?.audio_etat === 'en_preparation'
        ? h('p', { class: 'meta', 'aria-live': 'polite' }, 'Audio en préparation… la voix du téléphone peut lire en attendant.') : null,
    );
  }

  function ligneMeteo() {
    const m = d.meteo;
    if (!m) return null;
    // Relevé en direct (OpenWeather) : « Lille 6 °C · averses jusqu'à 11 h, 9 °C l'après-midi ».
    if (m.temp_c != null) {
      const actuel = `${m.ville ? `${m.ville} ` : ''}${m.temp_c} °C`;
      return h('p', { class: 'acc-meteo' }, icone('meteo', 20),
        h('span', {}, h('b', {}, actuel), m.texte || m.conditions ? ` · ${m.texte || m.conditions}` : null));
    }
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

  // ---- Suivi de l'assistant : il agit sur la note (tâches, agenda) et l'appli montre seulement ce qui a été fait.
  let suivi = null; // { id, etat, actions, ignorees, erreur, peut_annuler, annulation }
  let sondage = null;
  const arreterSondage = () => { clearInterval(sondage); sondage = null; };

  function lignesSuivi() {
    if (!suivi) return [];
    if (suivi.etat === 'en_cours') return [h('p', { class: 'acc-assist-ligne' }, 'L’assistant s’en occupe…')];
    if (suivi.etat === 'erreur') {
      return [h('p', { class: 'acc-assist-ligne erreur' }, `L’assistant n’a pas pu traiter la note (${suivi.erreur || 'raison inconnue'}). Elle reste notée pour le bilan.`)];
    }
    if (suivi.etat === 'annule') return [h('p', { class: 'acc-assist-ligne' }, 'Annulé. La note reste notée pour le bilan.')];
    if (!suivi.actions.length) {
      return [
        h('p', { class: 'acc-assist-ligne' }, 'Rien à changer, c’est noté pour le bilan.'),
        suivi.phrase ? h('p', { class: 'acc-assist-ligne discret', style: 'font-style:italic' }, suivi.phrase) : null,
        suivi.ignorees?.length ? h('p', { class: 'acc-assist-ligne discret' }, `Ignoré : ${suivi.ignorees.map((i) => i.raison).join(' ; ')}.`) : null,
      ];
    }
    // Actions groupées par domaine (agenda, tâches, vacances), dans l'ordre de la note.
    const NOMS = { agenda: 'Agenda', taches: 'Tâches', projets: 'Projets', vacances: 'Vacances' };
    const domaines = [...new Set(suivi.actions.map((a) => a.domaine || ''))];
    const groupe = (dom) => [
      domaines.length > 1 && NOMS[dom] ? h('p', { class: 'acc-assist-ligne discret' }, NOMS[dom]) : null,
      h('ul', { class: 'acc-assist-liste' }, suivi.actions.filter((a) => (a.domaine || '') === dom)
        .map((a) => h('li', {}, h('span', { class: 'acc-assist-ok', 'aria-hidden': 'true' }, '✓'), a.libelle))),
    ];
    return [
      ...domaines.flatMap(groupe),
      suivi.phrase ? h('p', { class: 'acc-assist-ligne discret', style: 'font-style:italic' }, suivi.phrase) : null,
      suivi.ignorees?.length ? h('p', { class: 'acc-assist-ligne discret' }, `Ignoré : ${suivi.ignorees.map((i) => i.raison).join(' ; ')}.`) : null,
      suivi.peut_annuler
        ? h('button', { type: 'button', class: 'acc-btn fantome', disabled: !!suivi.annulation, onclick: annulerAssistant }, 'Annuler')
        : null,
    ];
  }

  function majSuivi() {
    const zone = document.getElementById('acc-assistant');
    if (zone && ctx.actif()) remplir(zone, ...lignesSuivi());
  }

  async function annulerAssistant() {
    if (!suivi || suivi.annulation) return;
    suivi.annulation = true;
    majSuivi();
    try {
      const r = await api.post(`/notes/${encodeURIComponent(suivi.id)}/annuler`, {});
      suivi = { ...suivi, ...r, annulation: false };
      majSuivi();
      rafraichir();
    } catch (err) {
      suivi.annulation = false;
      majSuivi();
      toast(err.message || 'Annulation impossible', { type: 'erreur' });
    }
  }

  // Interroge l'assistant toutes les 1,5 s pendant 2 min au plus.
  function suivreAssistant(id) {
    arreterSondage();
    suivi = { id, etat: 'en_cours', actions: [], ignorees: [] };
    majSuivi();
    const fin = Date.now() + 120000;
    let enVol = false;
    sondage = setInterval(async () => {
      if (enVol || !ctx.actif()) return;
      enVol = true;
      try {
        const r = await api.get(`/notes/${encodeURIComponent(id)}/assistant`);
        if (!suivi || suivi.id !== id) return;
        suivi = { ...suivi, ...r };
        if (r.etat !== 'en_cours') {
          arreterSondage();
          majSuivi();
          if (r.actions?.length) rafraichir();
        }
      } catch {
        // coupure passagère : on réessaie au prochain tour
      } finally {
        enVol = false;
      }
      if (sondage && Date.now() > fin) {
        arreterSondage();
        suivi = { id, etat: 'erreur', erreur: 'trop long', actions: [], ignorees: [] };
        majSuivi();
      }
    }, 1500);
  }

  // ---- Notes en attente du bilan : liste dépliable sous le champ, avec statut de l'assistant, annulation et suppression.
  let attenteOuverte = false;
  let attente = null; // notes non lues par le bilan, de la plus ancienne à la plus récente (null = pas encore chargées)
  let relance = null;
  const nbAttente = () => d.notes_en_attente || 0;
  const libelleAttente = () => `${pluriel(nbAttente(), 'note')} pour le bilan`;

  function majBoutonAttente() {
    const b = document.getElementById('acc-attente-bouton');
    if (!b || !ctx.actif()) return;
    b.hidden = nbAttente() === 0;
    b.textContent = libelleAttente();
    b.setAttribute('aria-expanded', String(attenteOuverte && nbAttente() > 0));
    const l = document.getElementById('acc-attente-liste');
    if (l) l.hidden = !attenteOuverte || nbAttente() === 0;
  }

  function ligneAttente(n) {
    const a = n.assistant;
    const li = h('li', { class: 'acc-attente-item', 'data-id': n.id });
    const supprimer = h('button', { type: 'button', class: 'acc-attente-btn danger' }, 'Supprimer');
    let minuteur = null;
    const reinit = () => { clearTimeout(minuteur); minuteur = null; supprimer.textContent = 'Supprimer'; supprimer.classList.remove('confirme'); };
    supprimer.addEventListener('click', async () => {
      if (!minuteur) {
        supprimer.textContent = 'Confirmer ?';
        supprimer.classList.add('confirme');
        minuteur = setTimeout(reinit, 4000);
        return;
      }
      clearTimeout(minuteur);
      supprimer.disabled = true;
      try {
        await api.del(`/notes/${encodeURIComponent(n.id)}`);
        attente = (attente || []).filter((x) => x.id !== n.id);
        d.notes_en_attente = attente.length;
        if (suivi?.id === n.id) { arreterSondage(); suivi = null; majSuivi(); }
        li.remove();
        if (!attente.length) attenteOuverte = false;
        majBoutonAttente();
        const b = document.getElementById('acc-attente-bouton');
        (b && !b.hidden ? b : document.querySelector('.acc-note-texte'))?.focus();
      } catch (err) {
        supprimer.disabled = false;
        reinit();
        toast(err.message || 'Suppression impossible', { type: 'erreur' });
      }
    });
    const annuler = a?.peut_annuler
      ? h('button', { type: 'button', class: 'acc-attente-btn', onclick: async (e) => {
        const bt = e.currentTarget;
        bt.disabled = true;
        try {
          const r = await api.post(`/notes/${encodeURIComponent(n.id)}/annuler`, {});
          if (suivi?.id === n.id) { suivi = { ...suivi, ...r, annulation: false }; majSuivi(); }
          rafraichir();
        } catch (err) {
          bt.disabled = false;
          toast(err.message || 'Annulation impossible', { type: 'erreur' });
        }
        chargerAttente();
      } }, 'Annuler les changements')
      : null;
    li.append(
      h('p', { class: 'acc-attente-texte', title: n.texte }, n.texte),
      h('p', { class: 'acc-attente-meta' },
        h('span', { title: new Date(n.cree_le).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' }) }, ilYa(n.cree_le)),
        a?.phrase ? h('span', { class: `acc-attente-statut${a.nb_actions > 0 && a.etat === 'fait' ? ' fait' : ''}` }, a.phrase) : null),
      h('div', { class: 'acc-attente-actions' }, annuler, supprimer),
    );
    return li;
  }

  function majListeAttente() {
    const ul = document.getElementById('acc-attente-ul');
    if (ul && ctx.actif()) remplir(ul, (attente || []).map(ligneAttente));
    majBoutonAttente();
    clearTimeout(relance);
    // Une note encore en cours de traitement : on revient voir son statut.
    if (attenteOuverte && (attente || []).some((n) => n.assistant?.etat === 'en_cours')) relance = setTimeout(() => chargerAttente(), 2500);
  }

  async function chargerAttente() {
    try {
      attente = await api.get('/notes?en_attente=1');
      d.notes_en_attente = attente.length;
      if (!attente.length) attenteOuverte = false;
    } catch { /* on garde ce qu'on a */ }
    if (ctx.actif()) majListeAttente();
  }

  function basculerAttente() {
    attenteOuverte = !attenteOuverte;
    majBoutonAttente();
    if (attenteOuverte) {
      if (attente) majListeAttente();
      chargerAttente();
    }
  }

  function blocAttente() {
    const bouton = h('button', {
      type: 'button', id: 'acc-attente-bouton', class: 'acc-attente-toggle tnum', hidden: nbAttente() === 0,
      'aria-expanded': String(attenteOuverte && nbAttente() > 0), 'aria-controls': 'acc-attente-liste', onclick: basculerAttente,
    }, libelleAttente());
    const liste = h('div', { id: 'acc-attente-liste', class: 'acc-attente-liste', hidden: !attenteOuverte || nbAttente() === 0 },
      h('p', { class: 'acc-attente-aide' }, 'Ces notes seront lues par le prochain bilan du matin. Supprimer une note la retire du bilan, sans défaire ce que l’assistant a déjà changé.'),
      h('ul', { id: 'acc-attente-ul', class: 'acc-attente-ul' }, (attente || []).map(ligneAttente)));
    if (attenteOuverte) queueMicrotask(chargerAttente);
    return h('div', { class: 'acc-attente' }, bouton, liste);
  }

  // Note pour l'assistant : l'assistant agit dessus tout de suite ; elle reste aussi lue au prochain bilan.
  function noteAssistant() {
    const zone = h('textarea', {
      class: 'acc-note-texte', rows: 2, maxlength: 2000, name: 'note', 'aria-label': 'Note pour l’assistant',
      placeholder: "J'étais à la salle, j'ai fini le setup mail, j'étais en retard…", enterkeyhint: 'send',
      value: brouillonNote, oninput: (e) => { brouillonNote = e.target.value; },
    });
    const envoyer = async (e) => {
      e.preventDefault();
      const texte = zone.value.trim();
      if (!texte) return zone.focus();
      bouton.disabled = true;
      try {
        const note = await api.post('/notes', { texte });
        // La page a pu se redessiner pendant l'envoi : on vide le champ affiché, sauf si autre chose y a été tapé.
        if (brouillonNote.trim() === texte) {
          brouillonNote = '';
          zone.value = '';
          const affiche = ctx.racine.querySelector('.acc-note-texte');
          if (affiche) affiche.value = '';
        }
        d.notes_en_attente = nbAttente() + 1;
        if (attenteOuverte) chargerAttente(); else { attente = null; majBoutonAttente(); }
        if (note?.assistant?.etat === 'en_cours') suivreAssistant(note.id);
        else toast('Noté. L’assistant en parlera au prochain bilan.');
      } catch (err) {
        toast(err.message || 'Note non envoyée', { type: 'erreur' });
      } finally {
        bouton.disabled = false;
      }
    };
    const bouton = h('button', { type: 'submit', class: 'acc-btn primaire' }, 'Envoyer');
    return h('form', { class: 'acc-blk acc-note', onsubmit: envoyer },
      h('p', { class: 'acc-label' }, 'Note pour l’assistant'),
      zone,
      h('div', { class: 'acc-actions' }, bouton),
      h('div', { id: 'acc-assistant', class: 'acc-assist', 'aria-live': 'polite' }, ...lignesSuivi()),
      blocAttente(),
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
        h('div', { class: 'acc-meteo-zone', id: 'acc-meteo-zone' }, ligneMeteo()),
        noteAssistant(),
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
    if (etat === 'arret' && b.lu && document.getElementById('ecoute-accueil') && ctx.actif()) rendre();
    else majEcoute();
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

  // Météo en direct : relevée à chaque ouverture de la page (pas de requête si la dernière date de moins d'1 minute ; le serveur réutilise aussi un relevé de moins d'1 minute).
  async function actualiserMeteo() {
    if (Date.now() - dernierReleveMeteo < DELAI_METEO_MS) return;
    dernierReleveMeteo = Date.now();
    try {
      const { meteo } = await api.get('/meteo');
      const zone = document.getElementById('acc-meteo-zone');
      if (!meteo || !zone || !ctx.actif()) return;
      d.meteo = meteo;
      remplir(zone, ligneMeteo());
    } catch { dernierReleveMeteo = 0; }
  }

  rendre();
  prechargerBilan();
  actualiserMeteo();
  const minuteur = setInterval(() => !document.hidden && rafraichir(), 60000);
  return {
    quitter() {
      clearInterval(minuteur);
      clearTimeout(relance);
      arreterSondage();
      desabonner();
    },
    rafraichir,
  };
}
