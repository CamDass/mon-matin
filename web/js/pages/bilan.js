// Bilan du matin : lecteur du podcast, météo, actualités, mails, mot du jour, textes complets, bilans précédents.
import { h, remplir, md, icone, lecteur, lienExterne, dateLocale, dateCourte, heureDe, aujourdhui, vide, quand } from '../ui.js';
import { api } from '../api.js';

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
  const audioUrl = b.podcast?.audio_url || null;
  const nbMots = b.podcast?.mots || texte.split(/\s+/).filter(Boolean).length;
  const zoneBoutons = h('div', { class: 'lecteur' });
  const charger = () => lecteur.charger({ cle: b.date, texte, audioUrl });
  function majBoutons() {
    if (audioUrl) return;
    const ici = lecteur.cle === b.date;
    const e = ici ? lecteur.etat : 'arret';
    remplir(zoneBoutons, 
      h('button', { type: 'button', onclick: () => { charger(); e === 'lecture' ? lecteur.pause() : lecteur.ecouter(); } },
        icone(e === 'lecture' ? 'pause' : 'ecouter', 18), e === 'lecture' ? 'Pause' : e === 'pause' ? 'Reprendre' : 'Écouter'),
      h('button', { type: 'button', class: 'secondaire', disabled: e === 'arret', onclick: () => lecteur.arreter() }, icone('stop', 16), 'Arrêter'),
    );
  }
  let lecteurAudio = null;
  if (audioUrl) {
    // Le fichier audio garde sa position si la lecture vient d'ailleurs.
    if (lecteur.cle !== b.date) charger();
    lecteurAudio = lecteur.elementAudio();
    lecteurAudio.setAttribute('aria-label', 'Podcast du matin');
    remplir(zoneBoutons, lecteurAudio);
  }
  majBoutons();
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
    h('p', { class: 'meta' }, [b.date === aujourdhui() ? null : dateLocale(b.date), genere].filter(Boolean).join(' · ')), etatLu, versPrecedents);

  // ------------------------------------------------ Textes repliés : ouvrir le texte = lu
  const detailsTexte = h('details', { class: 'carte replie-carte' }, h('summary', {}, 'Texte complet du podcast'), h('div', { class: 'texte-long' }, texte));
  detailsTexte.addEventListener('toggle', () => detailsTexte.open && lu());
  const detailsRapide = b.bilan_rapide?.markdown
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
    h('article', { class: 'carte podcast' },
      h('div', { class: 'carte-tete' }, h('h3', {}, 'Podcast du matin'), h('span', { class: 'meta' }, `${nbMots} mots · ${Math.max(1, Math.round(nbMots / 150))} min`)),
      zoneBoutons,
      audioUrl ? null : h('p', { class: 'meta' }, 'Lu par la voix française de ton téléphone.'),
    ),
    sectionMeteo(b.meteo),
    sectionActus(b.actualites),
    sectionMails(b.mails),
    sectionMot(b.mot_du_jour),
    h('h2', {}, 'En entier'),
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
      nettoyages.forEach((f) => f());
      // L'élément audio partagé est retiré de la page mais garde sa lecture en cours.
      lecteurAudio?.remove();
    },
  };
}
