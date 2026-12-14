// Bilan du matin : lecteur du podcast, météo, actualités, mails, mot du jour, textes complets, bilans précédents.
import { h, remplir, md, icone, lecteur, boutonMusique, lienExterne, dateLocale, dateCourte, heureDe, aujourdhui, vide, quand } from '../ui.js';
import { api } from '../api.js';
import { formaterTemps, dureeParlee, VITESSES } from '../lecture.js';

const envoisLu = new Map(); // date → promesse (évite les doublons)
export function marquerLu(date) {
  if (!envoisLu.has(date)) {
    const p = api.post(`/bilans/${encodeURIComponent(date)}/lu`, {});
    p.catch(() => envoisLu.delete(date));
    envoisLu.set(date, p);
  }
  return envoisLu.get(date);
}

const RUBRIQUES = [['monde', 'Monde'], ['france', 'France'], ['informatique', 'Informatique']];

function sources(liste, classe = 'sources') {
  if (!liste?.length) return null;
  return h('p', { class: classe }, 'Sources : ', liste.flatMap((s, i) => [i ? ', ' : null, lienExterne(s.url, s.titre)]));
}

// Élément repliable : titre en gras + petite flèche ; un toucher déplie le reste.
function depliable(titre, apres, ...contenu) {
  return h('details', { class: 'depliable' },
    h('summary', {}, h('span', { class: 'depliable-titre' }, titre), apres || null, h('span', { class: 'fleche', 'aria-hidden': 'true' })),
    h('div', { class: 'depliable-corps' }, ...contenu));
}

function itemActu(a) {
  const rappel = a.rappel_memoire ? `il y a ${a.rappel_memoire.il_y_a_jours} j` : null;
  return depliable(a.titre, rappel ? h('span', { class: 'depliable-note' }, rappel) : null,
    a.rappel_memoire || a.verifie === false
      ? h('div', { class: 'etiquettes' },
          a.rappel_memoire ? h('span', { class: 'etiquette neutre' }, `on en parlait il y a ${a.rappel_memoire.il_y_a_jours} jour${a.rappel_memoire.il_y_a_jours > 1 ? 's' : ''}`) : null,
          a.verifie === false ? h('span', { class: 'etiquette p-important' }, 'non vérifié') : null)
      : null,
    h('p', {}, a.resume),
    a.contexte ? h('p', { class: 'contexte' }, a.contexte) : null,
    sources(a.sources),
  );
}

function sectionMeteo(m) {
  if (!m) return null;
  const temp = m.min_c != null && m.max_c != null ? `${m.min_c} à ${m.max_c} °C` : 'Températures non vérifiées';
  return [
    h('h2', {}, `Météo${m.ville ? ` à ${m.ville}` : ''}`),
    h('article', { class: 'carte' },
      h('p', { class: 'meteo-titre' }, [temp, m.conditions].filter(Boolean).join(' · ')),
      [m.pluie, m.vent, m.vigilances].filter(Boolean).map((x) => h('p', { class: 'meta' }, x)),
      m.tendance_demain ? h('p', { class: 'meta' }, `Demain : ${m.tendance_demain}`) : null,
      m.conseil ? h('p', { class: 'conseil-bloc' }, m.conseil) : null,
    ),
  ];
}

function sectionActus(actus) {
  if (!actus) return null;
  const blocs = RUBRIQUES.filter(([k]) => actus[k]?.length).map(([k, nom]) => [h('h2', {}, nom), h('div', { class: 'carte carte-liste' }, actus[k].map(itemActu))]);
  return blocs.length ? blocs : null;
}

function sectionMails(m) {
  if (!m) return null;
  const urgents = m.urgent || [];
  const repondre = m.a_repondre || [];
  const itemMail = (x, urgent) => depliable(x.sujet, h('span', { class: `etiquette ${urgent ? 'p-critique' : 'p-important'}` }, urgent ? 'urgent' : 'à répondre'),
    x.de ? h('p', { class: 'meta' }, x.de) : null,
    h('p', { class: 'mail-resume' }, x.resume),
    x.lien ? lienExterne(x.lien, 'Ouvrir dans Gmail') : null);
  return [
    h('h2', {}, 'Mails'),
    m.acces_ok === false ? h('div', { class: 'bandeau attention' }, 'Gmail était inaccessible ce matin.') : null,
    urgents.length || repondre.length
      ? h('div', { class: 'carte carte-liste' }, urgents.map((x) => itemMail(x, true)), repondre.map((x) => itemMail(x, false)))
      : null,
    m.acces_ok !== false && !urgents.length && !repondre.length ? vide('Rien d’urgent ni de réponse attendue.') : null,
    m.information_nombre ? h('p', { class: 'meta' }, `${m.information_nombre} mail${m.information_nombre > 1 ? 's' : ''} pour information.`) : null,
  ];
}

function sectionMot(mot) {
  if (!mot?.mot && !mot?.citation && !mot?.philosophie) return null;
  const fidelite = { exacte: '', attribuee: ' (attribuée)', paraphrase: ' (paraphrase)' };
  return [
    h('h2', {}, 'Mot du jour'),
    h('div', { class: 'carte carte-liste mot' },
      depliable(mot.mot?.mot || 'Citation du jour', mot.mot?.nature ? h('span', { class: 'depliable-note' }, mot.mot.nature) : null,
        mot.mot ? [
          h('p', {}, mot.mot.definition),
          mot.mot.exemple ? h('p', { class: 'meta' }, h('em', {}, mot.mot.exemple)) : null,
        ] : null,
        mot.citation ? h('blockquote', { class: 'citation' }, h('p', {}, `« ${mot.citation.texte} »`), h('footer', {}, `— ${mot.citation.auteur}${fidelite[mot.citation.fidelite] ?? ''}`)) : null,
        mot.philosophie ? h('p', { class: 'philosophie' }, mot.philosophie) : null,
      ),
    ),
  ];
}

// ------------------------------------------------ Bilan lu dans Notion : une carte par rubrique
const ICONE_RUBRIQUE = { meteo: 'meteo', journee: 'journee', objectifs: 'objectifs', monde: 'monde', france: 'france', informatique: 'informatique', courrier: 'courrier', fait: 'fait', fait: 'fait', mot: 'mot', pensee: 'pensee' };

const paragraphes = (liste) => liste.map((p) => h('p', {}, p));

function blocsRubrique(rub) {
  return rub.blocs.map((bloc) => {
    if (rub.puces && !bloc.titre) return h('ul', { class: 'rub-puces' }, bloc.paragraphes.map((p) => h('li', {}, p)));
    return h('div', { class: 'rub-sujet' },
      bloc.titre ? h('h4', {}, bloc.titre) : null,
      rub.puces ? h('ul', { class: 'rub-puces' }, bloc.paragraphes.map((p) => h('li', {}, p))) : paragraphes(bloc.paragraphes));
  });
}

function teteRubrique(rub, icone_) {
  return h('span', { class: 'rub-tete' }, icone(icone_ || ICONE_RUBRIQUE[rub.id] || 'liste', 20), h('h3', {}, rub.titre));
}

// Rubriques pliables : état ouvert/plié mémorisé par id (localStorage), d'un jour à l'autre.
const CLE_PLIAGE = 'monmatin-rubriques-ouvertes';
function etatsPliage() {
  try { return JSON.parse(localStorage.getItem(CLE_PLIAGE)) || {}; } catch { return {}; }
}
function memoriserPliage(id, ouvert) {
  try { localStorage.setItem(CLE_PLIAGE, JSON.stringify({ ...etatsPliage(), [id]: ouvert })); } catch { /* stockage indisponible */ }
}

function apercuRubrique(rub) {
  const titres = rub.blocs.map((b) => b.titre).filter(Boolean);
  if (titres.length) return titres.join(' · ');
  return (rub.blocs.flatMap((b) => b.paragraphes)[0] || '').replace(/\s+/g, ' ').trim();
}

// Carte pliable : <details> natif, en-tête (icône, titre, aperçu, chevron) cliquable en entier.
function cartePliable(rub, classe, apercu, corps, apres) {
  const d = h('details', { class: 'rub-pli', open: etatsPliage()[rub.id] === true },
    h('summary', {}, teteRubrique(rub),
      h('span', { class: 'rub-apercu' }, apercu),
      h('span', { class: 'fleche', 'aria-hidden': 'true' })),
    h('div', { class: 'rub-corps' }, corps),
    apres);
  d.addEventListener('toggle', () => memoriserPliage(rub.id, d.open));
  return h('article', { class: `carte rub rub-p ${classe}` }, d);
}

function carteRubrique(rub) {
  const classe = `rub-${ICONE_RUBRIQUE[rub.id] || 'autre'}`;
  if (rub.id === 'ouverture') return h('article', { class: `carte rub ${classe}` }, h('div', { class: 'rub-corps' }, blocsRubrique(rub)));
  return cartePliable(rub, classe, apercuRubrique(rub), blocsRubrique(rub));
}

// Mot du jour : le mot en grand, puis le reste ; la pensée en citation dans la même carte.
function carteMot(mot, pensee) {
  const paras = mot.blocs.flatMap((b) => b.paragraphes);
  const m = /^([^.:!?\n]{1,40})\.(?:\s+([\s\S]*))?$/.exec(paras[0] ?? '');
  const grosPara = m && m[1].trim().split(/\s+/).length <= 3 ? m[1].trim() : null;
  // Repère « § titre » court : il sert de mot en grand (et n'est pas affiché une seconde fois).
  const titre = mot.blocs[0]?.titre;
  const grosTitre = !grosPara && titre && titre.split(/\s+/).length <= 3 ? titre : null;
  const gros = grosPara || grosTitre;
  const reste = grosPara ? [m[2], ...paras.slice(1)].filter(Boolean) : paras;
  return cartePliable(mot, 'rub-mot', gros || (reste[0] || '').replace(/\s+/g, ' ').trim(),
    [gros ? h('p', { class: 'rub-mot-gros' }, gros) : null, paragraphes(reste)],
    pensee ? h('blockquote', { class: 'rub-citation' }, paragraphes(pensee.blocs.flatMap((b) => b.paragraphes))) : null);
}

// Fait du jour : texte normal, aperçu = début du fait ; la pensée en citation dans la même carte.
function carteFait(fait, pensee) {
  const texte = fait.blocs.flatMap((b) => b.paragraphes);
  const titre = fait.blocs[0]?.titre;
  return cartePliable(fait, 'rub-fait', (texte[0] || titre || '').replace(/\s+/g, ' ').trim(),
    [titre ? h('h4', {}, titre) : null, paragraphes(texte)],
    pensee ? h('blockquote', { class: 'rub-citation' }, paragraphes(pensee.blocs.flatMap((b) => b.paragraphes))) : null);
}

function cartesRubriques(rubriques) {
  const fait = rubriques.find((r) => r.id === 'fait');
  const penseeFait = rubriques.find((r) => r.id === 'pensee');
  const ensembleFait = fait && penseeFait && rubriques.indexOf(penseeFait) === rubriques.indexOf(fait) + 1;
  const mot = rubriques.find((r) => r.id === 'mot');
  const pensee = rubriques.find((r) => r.id === 'pensee');
  const ensemble = mot && pensee && rubriques.indexOf(pensee) === rubriques.indexOf(mot) + 1;
  const cartes = rubriques.flatMap((r) => {
    if (ensembleFait && r === penseeFait) return [];
    if (r === fait) return [carteFait(fait, ensembleFait ? penseeFait : null)];
    if (ensemble && r === pensee) return [];
    if (ensemble && r === mot) return [carteMot(mot, pensee)];
    return [carteRubrique(r)];
  });
  const details = cartes.map((c) => c.querySelector('details.rub-pli')).filter(Boolean);
  if (!details.length) return cartes;
  const bouton = h('button', { type: 'button', class: 'lien-bouton rub-tout' });
  const maj = () => { bouton.textContent = details.every((d) => d.open) ? 'Tout plier' : 'Tout déplier'; };
  bouton.addEventListener('click', () => {
    const ouvrir = !details.every((d) => d.open);
    details.forEach((d) => { d.open = ouvrir; });
    maj();
  });
  details.forEach((d) => d.addEventListener('toggle', maj));
  maj();
  return [h('div', { class: 'rub-outils' }, bouton), ...cartes];
}

function blocVenir(venir) {
  if (!venir?.length) return null;
  return h('div', { class: 'carte carte-liste' }, depliable('À venir', h('span', { class: 'depliable-note' }, String(venir.length)),
    h('dl', { class: 'venir' }, venir.map((v) => h('div', { class: 'venir-ligne' }, h('dt', {}, v.quand || '·'), h('dd', {}, v.texte))))));
}

export async function afficher(ctx) {
  const dateDemandee = ctx.params[0] || null;
  const [rBilan, rListe] = await Promise.allSettled([
    api.get(dateDemandee ? `/bilans/${dateDemandee}` : '/bilans/dernier'),
    api.get('/bilans'),
  ]);
  if (!ctx.actif()) return null;
  if (rBilan.status === 'rejected' && rBilan.reason?.statut !== 404) throw rBilan.reason;
  const b = rBilan.status === 'fulfilled' ? rBilan.value : null;
  const liste = rListe.status === 'fulfilled' ? rListe.value || [] : [];

  const nettoyages = [];
  const etatLu = h('span', { class: 'etat-lu' });
  const majEtatLu = () => {
    remplir(etatLu, b?.lu_le ? h('span', { class: 'etiquette ok' }, `lu à ${heureDe(b.lu_le)}`) : h('span', { class: 'etiquette p-rappel' }, 'non lu'));
  };
  const lu = () => {
    if (!b || b.lu_le) return;
    b.lu_le = 'en_cours';
    marquerLu(b.date).then((r) => {
      b.lu_le = r?.lu_le || null;
      const item = liste.find((x) => x.date === b.date);
      if (item) item.lu_le = b.lu_le;
      majEtatLu();
      majListe();
    }).catch(() => (b.lu_le = null));
  };

  // ------------------------------------------------ Bilans précédents
  const zoneListe = h('div');
  function majListe() {
    remplir(zoneListe, 
      h('h2', {}, 'Bilans précédents'),
      liste.length
        ? h('article', { class: 'carte carte-liste' }, h('ul', { class: 'liste bilans' }, liste.map((x) => {
            const courant = b && x.date === b.date;
            return h('li', {}, h('a', { href: `#/bilan/${x.date}`, class: 'bilan-item', 'aria-current': courant ? 'page' : null },
              h('span', { class: 'bilan-item-date' }, dateCourte(x.date)),
              h('span', { class: 'bilan-item-mot' }, x.mot_du_jour || x.accroche || ''),
              x.lu_le ? h('span', { class: 'etiquette neutre' }, 'lu') : h('span', { class: 'etiquette p-rappel' }, 'non lu'),
            ));
          })))
        : vide('Aucun bilan enregistré.'),
    );
  }
  majListe();

  if (!b) {
    ctx.titre('Bilan');
    remplir(ctx.racine, 
      h('article', { class: 'carte' }, h('h3', {}, dateDemandee ? `Pas de bilan pour le ${dateLocale(dateDemandee)}` : 'Aucun bilan pour l’instant'),
        h('p', { class: 'meta' }, 'Les agents déposent le bilan chaque matin.')),
      zoneListe,
    );
    return null;
  }

  ctx.titre(dateDemandee ? `Bilan du ${dateLocale(b.date, { day: 'numeric', month: 'long' })}` : 'Bilan');
  majEtatLu();

  // ------------------------------------------------ Lecteur
  const texte = b.podcast?.texte || '';
  let audioUrl = b.podcast?.audio_url || null;
  let audioEtat = audioUrl ? null : b.podcast?.audio_etat || null; // 'en_preparation' | 'echec' | null
  let audioMusiqueUrl = b.podcast?.audio_musique_url || null; // le même podcast avec la musique de fond
  let musiqueEtat = b.podcast?.musique_etat || null;
  const nbMots = b.podcast?.mots || texte.split(/\s+/).filter(Boolean).length;
  const zoneBoutons = h('div', { class: 'lecteur' });
  // Mention de la source : fichier audio (voix du bilan), en préparation (voix du téléphone en attendant), ou voix du téléphone.
  const mention = h('p', { class: 'meta', 'aria-live': 'polite' });
  const majMention = () => {
    mention.textContent = audioUrl ? 'Lu avec la voix du bilan (fichier audio).'
      : audioEtat === 'en_preparation' ? 'Audio en préparation… En attendant, la voix française de ton téléphone peut lire le texte.'
        : audioEtat === 'echec' ? 'L’audio n’a pas pu être préparé : lu par la voix française de ton téléphone.'
          : 'Lu par la voix française de ton téléphone.';
  };
  majMention();
  const charger = () => lecteur.charger({ cle: b.date, texte, audioUrl, audioMusiqueUrl });
  function majBoutons() {
    if (!audioUrl && !texte) return;
    const ici = lecteur.cle === b.date;
    const e = ici ? lecteur.etat : 'arret';
    remplir(zoneBoutons, 
      h('button', { type: 'button', onclick: () => { charger(); e === 'lecture' ? lecteur.pause() : lecteur.ecouter(); } },
        icone(e === 'lecture' ? 'pause' : 'ecouter', 18), e === 'lecture' ? 'Pause' : e === 'pause' ? 'Reprendre' : 'Écouter'),
      h('button', { type: 'button', class: 'secondaire', disabled: e === 'arret', onclick: () => lecteur.arreter() }, icone('stop', 16), 'Arrêter'),
      audioMusiqueUrl ? boutonMusique('secondaire', () => { majBoutons(); rafraichir(); }) : null,
    );
  }

  // Barre de progression et vitesse : construites une fois, mises à jour sur place (jamais reconstruites à chaque tick).
  const tempsEcoule = h('span', { class: 'lecteur-temps', 'aria-hidden': 'true' }, '0:00');
  const tempsTotal = h('span', { class: 'lecteur-temps droite', 'aria-hidden': 'true' }, '0:00');
  const curseur = h('input', { type: 'range', class: 'lecteur-curseur', min: '0', max: '1', step: '1', value: '0', 'aria-label': 'Position dans le podcast' });
  let glisse = false;
  let finGlisse = null;
  const aller = (secondes) => {
    charger();
    lecteur.allerA(secondes);
    rafraichir();
  };
  function rafraichir() {
    const ici = lecteur.cle === b.date;
    const dur = ici ? lecteur.duree() : audioUrl ? 0 : lecteur.estimerDuree(texte);
    const pos = glisse ? Number(curseur.value) : ici ? Math.min(lecteur.position(), dur) : 0;
    const max = Math.max(1, Math.ceil(dur));
    if (curseur.max !== String(max)) curseur.max = String(max);
    if (!glisse) curseur.value = String(Math.round(pos));
    curseur.style.setProperty('--progres', `${Math.min(100, (pos / max) * 100).toFixed(2)}%`);
    const t1 = formaterTemps(pos);
    const t2 = formaterTemps(dur);
    if (tempsEcoule.textContent !== t1) tempsEcoule.textContent = t1;
    if (tempsTotal.textContent !== t2) tempsTotal.textContent = t2;
    const parle = `${dureeParlee(pos)} sur ${dureeParlee(dur)}`;
    if (curseur.getAttribute('aria-valuetext') !== parle) curseur.setAttribute('aria-valuetext', parle);
    for (const [v, bouton] of boutonsVitesse) {
      const actif = String(v === lecteur.vitesse);
      if (bouton.getAttribute('aria-pressed') !== actif) bouton.setAttribute('aria-pressed', actif);
    }
  }
  curseur.addEventListener('pointerdown', () => {
    glisse = true;
    clearTimeout(finGlisse);
  });
  const finDuGeste = () => {
    clearTimeout(finGlisse);
    finGlisse = setTimeout(() => { glisse = false; rafraichir(); }, 200); // laisse « change » passer d'abord
  };
  curseur.addEventListener('pointerup', finDuGeste);
  curseur.addEventListener('pointercancel', finDuGeste);
  curseur.addEventListener('blur', () => { glisse = false; });
  curseur.addEventListener('input', () => {
    glisse = true;
    curseur.style.setProperty('--progres', `${Math.min(100, (Number(curseur.value) / Math.max(1, Number(curseur.max))) * 100).toFixed(2)}%`);
    tempsEcoule.textContent = formaterTemps(Number(curseur.value));
    curseur.setAttribute('aria-valuetext', `${dureeParlee(Number(curseur.value))} sur ${dureeParlee(Number(curseur.max))}`);
  });
  curseur.addEventListener('change', () => {
    clearTimeout(finGlisse);
    glisse = false;
    aller(Number(curseur.value));
  });
  curseur.addEventListener('keydown', (e) => {
    const pas = { ArrowLeft: -10, ArrowDown: -10, ArrowRight: 10, ArrowUp: 10 }[e.key];
    if (!pas) return;
    e.preventDefault(); // les flèches font 10 s (le pas natif serait de 1 s)
    aller(Math.max(0, Math.min(Number(curseur.value) + pas, Number(curseur.max))));
  });
  const boutonsVitesse = VITESSES.map((v) => {
    const libelle = `${String(v).replace('.', ',')}×`;
    const bouton = h('button', {
      type: 'button', class: 'vitesse', 'aria-pressed': 'false',
      'aria-label': `Vitesse ${String(v).replace('.', ',')} fois`,
      onclick: () => { lecteur.reglerVitesse(v); rafraichir(); },
    }, libelle);
    return [v, bouton];
  });
  const zoneBarre = h('div', { class: 'lecteur-barre' }, tempsEcoule, curseur, tempsTotal);
  const zoneVitesse = h('div', { class: 'lecteur-vitesse', role: 'group', 'aria-label': 'Vitesse de lecture' }, boutonsVitesse.map(([, bouton]) => bouton));
  majBoutons();
  rafraichir();
  nettoyages.push(lecteur.abonnerProgres(rafraichir));
  // Audio ou musique en préparation : on relit le bilan toutes les 15 s ; dès que le fichier existe, le lecteur bascule
  // (sans interrompre une lecture en cours : il sert à la suivante).
  if (audioEtat === 'en_preparation' || musiqueEtat === 'en_preparation') {
    const debutAttente = Date.now();
    const sonde = setInterval(async () => {
      if (document.hidden) return;
      if (Date.now() - debutAttente > 20 * 60 * 1000) return clearInterval(sonde);
      try {
        const x = await api.get(`/bilans/${encodeURIComponent(b.date)}`);
        if (x.podcast?.audio_url) {
          audioUrl = x.podcast.audio_url;
          audioEtat = null;
          audioMusiqueUrl = x.podcast.audio_musique_url || null;
          musiqueEtat = x.podcast.musique_etat || null;
          if (musiqueEtat !== 'en_preparation') clearInterval(sonde);
          if (lecteur.cle === b.date) charger();
        } else if (x.podcast?.audio_etat !== 'en_preparation') {
          clearInterval(sonde);
          audioEtat = x.podcast?.audio_etat || null;
        } else return;
        majMention();
        majBoutons();
        rafraichir();
      } catch { /* hors ligne : on réessaie */ }
    }, 15000);
    nettoyages.push(() => clearInterval(sonde));
  }
  nettoyages.push(() => clearTimeout(finGlisse));
  nettoyages.push(lecteur.abonner((etat, cle) => {
    if (cle !== b.date) return;
    if (etat === 'lecture') lu();
    majBoutons();
  }));
  if (lecteur.cle === b.date && lecteur.etat === 'lecture') lu();

  const genere = b.genere_le ? `préparé à ${heureDe(b.genere_le)}` : null;
  // Accès direct aux bilans précédents sans tout faire défiler.
  const versPrecedents = liste.length > 1
    ? h('button', { type: 'button', class: 'lien-bouton', onclick: () => zoneListe.scrollIntoView({ behavior: 'smooth', block: 'start' }) }, 'Bilans précédents')
    : null;
  const enTete = h('div', { class: 'bilan-entete' },
    h('p', { class: 'meta' }, [b.date === aujourdhui() ? null : dateLocale(b.date), genere].filter(Boolean).join(' · ')),
    b.source === 'notion' ? h('span', { class: 'etiquette neutre' }, 'Depuis Notion') : null, etatLu, versPrecedents);

  // ------------------------------------------------ Textes repliés : ouvrir le texte = lu
  const detailsTexte = texte
    ? h('details', { class: 'carte replie-carte' }, h('summary', {}, 'Texte complet du podcast'), h('div', { class: 'texte-long' }, texte))
    : null;
  detailsTexte?.addEventListener('toggle', () => detailsTexte.open && lu());
  // Bilan lu dans Notion : le résumé des sujets est le contenu principal, pas un détail replié.
  const avecRubriques = b.source === 'notion' && b.rubriques?.length;
  const resumeNotion = avecRubriques
    ? [...cartesRubriques(b.rubriques), blocVenir(b.venir)]
    : b.source === 'notion' && b.bilan_rapide?.markdown
      ? [h('h2', {}, 'Au programme'), h('article', { class: 'carte' }, md(b.bilan_rapide.markdown))]
      : null;
  const detailsRapide = !resumeNotion && b.bilan_rapide?.markdown
    ? h('details', { class: 'carte replie-carte' }, h('summary', {}, 'Bilan rapide'), md(b.bilan_rapide.markdown))
    : null;
  detailsRapide?.addEventListener('toggle', () => detailsRapide.open && lu());

  const toutesSources = [];
  const vues = new Set();
  for (const s of [...(b.bilan_rapide?.sources || []), ...(b.meteo?.sources || [])]) {
    if (s?.url && !vues.has(s.url)) {
      vues.add(s.url);
      toutesSources.push(s);
    }
  }
  const detailsSources = toutesSources.length
    ? h('details', { class: 'carte replie-carte' }, h('summary', {}, `Sources (${toutesSources.length})`), h('ul', { class: 'liste-sources' }, toutesSources.map((s) => h('li', {}, lienExterne(s.url, s.titre)))))
    : null;

  const ancien = !dateDemandee && b.date !== aujourdhui();
  remplir(ctx.racine, 
    enTete,
    ancien ? h('div', { class: 'bandeau attention' }, h('strong', {}, `Bilan ${quand(b.date) === 'hier' ? 'd’hier' : `du ${dateLocale(b.date)}`}`), 'Celui d’aujourd’hui n’est pas encore arrivé.') : null,
    b.erreurs?.length ? h('div', { class: 'bandeau alerte', role: 'alert' }, h('strong', {}, b.erreurs.length > 1 ? 'Problèmes ce matin' : 'Problème ce matin'), b.erreurs.length > 1 ? h('ul', {}, b.erreurs.map((e) => h('li', {}, e))) : b.erreurs[0]) : null,
    texte || audioUrl
      ? h('article', { class: 'carte podcast' },
          h('div', { class: 'carte-tete' }, h('h3', {}, 'Podcast du matin'), h('span', { class: 'meta' }, `${nbMots} mots · ${Math.max(1, Math.round(nbMots / 150))} min`)),
          h('div', { class: 'lecteur-bloc' }, zoneBoutons, zoneBarre, zoneVitesse),
          mention,
        )
      : h('article', { class: 'carte podcast' },
          h('div', { class: 'carte-tete' }, h('h3', {}, 'Podcast du matin')),
          h('p', { class: 'meta' }, 'Le texte du podcast n’est pas encore là. Il apparaîtra ici dès qu’il sera écrit.')),
    resumeNotion,
    sectionMeteo(b.meteo),
    sectionActus(b.actualites),
    sectionMails(b.mails),
    sectionMot(b.mot_du_jour),
    detailsTexte || detailsRapide || detailsSources ? h('h2', {}, 'En entier') : null,
    detailsTexte,
    detailsRapide,
    detailsSources,
    zoneListe,
  );

  // Défilement jusqu'en bas = lu.
  const surDefilement = () => {
    if (window.scrollY > 40 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 160) lu();
  };
  window.addEventListener('scroll', surDefilement, { passive: true });
  nettoyages.push(() => window.removeEventListener('scroll', surDefilement));

  return {
    quitter() {
      // Le moteur partagé garde sa lecture en cours ; la page se désabonne seulement.
      nettoyages.forEach((f) => f());
    },
  };
}
