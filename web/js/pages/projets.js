// Projets, tâches et idées. Ajouts et modifications optimistes, retour arrière si le serveur refuse.
import {
  h, remplir, icone, toast, optimiste, feuille, confirmer, choixPriorite, progression, etiquettePriorite, vide,
  PRIORITES, STATUTS, dateLocale, quand, ilYa, maintenantIso, pluriel, joursDepuisAujourdhui,
} from '../ui.js';
import { api } from '../api.js';

const ORDRE_PRIO = { critique: 0, important: 1, rappel: 2 };
const tempId = (p) => `tmp_${p}_${Math.random().toString(16).slice(2, 10)}`;
const SEGMENT_CLE = 'monmatin.segment';

function lireSegment() {
  try {
    return localStorage.getItem(SEGMENT_CLE) || 'projets';
  } catch {
    return 'projets';
  }
}
function ecrireSegment(s) {
  try {
    localStorage.setItem(SEGMENT_CLE, s);
  } catch {}
}

function echeance(iso) {
  if (!iso) return null;
  const n = joursDepuisAujourdhui(iso);
  const txt = `échéance ${n >= -1 && n <= 6 ? quand(iso) : dateLocale(iso, { day: 'numeric', month: 'short' })}`;
  return h('span', { class: n < 0 ? 'en-retard' : n <= 2 ? 'proche' : '' }, txt);
}
const joindre = (morceaux, sep = ' · ') => morceaux.filter(Boolean).flatMap((m, i) => (i ? [sep, m] : [m]));

// ---------------------------------------------------------------- Ligne de tâche (partagée avec l'accueil)
export function ligneTache(t, { surCocher, surSupprimer, avecPriorite = false } = {}) {
  const id = `t-${t.id}`;
  const meta = joindre([
    avecPriorite ? h('span', { class: `p-${t.priorite}` }, PRIORITES[t.priorite]) : null,
    t.duree_min ? `${t.duree_min} min` : null,
    !t.fait ? echeance(t.echeance) : null,
    t.fait && t.fait_le ? `faite ${ilYa(t.fait_le)}` : null,
    t.origine === 'notion' ? h('span', { class: 'origine-notion', title: 'Case de ta page Notion « objectif » : la cocher ici la coche aussi dans Notion' }, 'Notion') : null,
  ]);
  return h('li', { class: `tache${t.fait ? ' faite' : ''}${t._temp ? ' en-attente' : ''}` },
    h('input', {
      type: 'checkbox', id, checked: t.fait, disabled: t._temp,
      onchange: (e) => surCocher?.(t, e.target.checked),
    }),
    h('label', { class: 'tache-texte', for: id },
      h('span', { class: 'tache-titre' }, t.titre),
      meta.length ? h('span', { class: 'meta' }, meta) : null,
    ),
    surSupprimer && !t._temp && t.origine !== 'notion'
      ? h('button', { type: 'button', class: 'btn-icone', 'aria-label': `Supprimer « ${t.titre} »`, onclick: () => surSupprimer(t) }, icone('croix', 18))
      : null,
  );
}

// Coche une tâche (optimiste). `liste` est le tableau qui contient la tâche, `rendre` réaffiche.
export function cocherTache(liste, rendre) {
  return (t, fait) => {
    const avant = { fait: t.fait, fait_le: t.fait_le };
    optimiste({
      appliquer: () => {
        Object.assign(t, { fait, fait_le: fait ? maintenantIso() : null });
        rendre();
      },
      requete: () => api.patch(`/taches/${t.id}`, { fait }),
      reussite: (r) => {
        const i = liste.indexOf(t);
        if (i >= 0 && r) liste[i] = r;
        rendre();
      },
      annuler: () => {
        Object.assign(t, avant);
        rendre();
      },
      erreur: 'Tâche non modifiée',
    });
  };
}

function supprimerTache(liste, rendre) {
  return async (t) => {
    if (!(await confirmer(`Supprimer la tâche « ${t.titre} » ?`, { titre: 'Supprimer la tâche' }))) return;
    const i = liste.indexOf(t);
    optimiste({
      appliquer: () => {
        liste.splice(liste.indexOf(t), 1);
        rendre();
      },
      requete: () => api.del(`/taches/${t.id}`),
      reussite: () => toast('Tâche supprimée.'),
      annuler: () => {
        liste.splice(Math.min(i, liste.length), 0, t);
        rendre();
      },
      erreur: 'Suppression refusée',
    });
  };
}

function ajouterTache(liste, rendre, corps) {
  const temp = {
    id: tempId('tch'), titre: corps.titre, priorite: corps.priorite || 'important', fait: false, fait_le: null,
    projet_id: corps.projet_id || null, echeance: null, duree_min: null, note: null, origine: 'appli', cree_le: maintenantIso(), ordre: 0, _temp: true,
  };
  return optimiste({
    appliquer: () => {
      liste.push(temp);
      rendre();
    },
    requete: () => api.post('/taches', corps),
    reussite: (r) => {
      const i = liste.indexOf(temp);
      if (i >= 0) liste[i] = r;
      rendre();
    },
    annuler: () => {
      const i = liste.indexOf(temp);
      if (i >= 0) liste.splice(i, 1);
      rendre();
    },
    erreur: 'Tâche non ajoutée',
  });
}

// ---------------------------------------------------------------- Page Projets (segments)
export async function afficher(ctx) {
  let segment = lireSegment();
  const zone = h('div', { class: 'segment-zone' });
  const boutons = {};
  const barre = h('div', { class: 'segments', role: 'tablist', 'aria-label': 'Afficher' },
    [['projets', 'Projets'], ['taches', 'Tâches'], ['idees', 'Idées']].map(([v, lib]) => {
      boutons[v] = h('button', { type: 'button', role: 'tab', id: `seg-${v}`, 'aria-controls': 'segment-zone', onclick: () => choisir(v) }, lib);
      return boutons[v];
    }));
  zone.id = 'segment-zone';
  zone.setAttribute('role', 'tabpanel');
  remplir(ctx.racine, barre, zone);

  let vue = null;
  let numero = 0;
  async function choisir(v, premier = false) {
    if (v === segment && !premier) return;
    segment = v;
    ecrireSegment(v);
    for (const [k, b] of Object.entries(boutons)) {
      b.setAttribute('aria-selected', String(k === v));
      b.tabIndex = k === v ? 0 : -1;
    }
    zone.setAttribute('aria-labelledby', `seg-${v}`);
    const n = ++numero;
    vue?.quitter?.();
    if (!premier) remplir(zone, h('p', { class: 'vide' }, 'Chargement…'));
    try {
      const f = { projets: vueProjets, taches: vueTaches, idees: vueIdees }[v];
      const r = await f(zone, () => ctx.actif() && n === numero);
      if (n === numero) vue = r;
    } catch (e) {
      if (n !== numero || !ctx.actif()) return;
      if (premier) throw e;
      remplir(zone, h('article', { class: 'carte erreur-carte', role: 'alert' }, h('p', {}, e.message), h('button', { type: 'button', onclick: () => { segment = ''; choisir(v); } }, 'Réessayer')));
    }
  }
  barre.addEventListener('keydown', (e) => {
    const ordre = ['projets', 'taches', 'idees'];
    const i = ordre.indexOf(segment);
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const j = (i + (e.key === 'ArrowRight' ? 1 : 2)) % 3;
      choisir(ordre[j]);
      boutons[ordre[j]].focus();
    }
  });
  await choisir(segment, true);
  return {
    quitter: () => vue?.quitter?.(),
    rafraichir: () => {
      const s = segment;
      segment = '';
      return choisir(s);
    },
  };
}

// ---------------------------------------------------------------- Segment Projets
function carteProjet(p) {
  const corps = [
    h('div', { class: 'carte-tete' }, h('h3', {}, p.titre), etiquettePriorite(p.priorite)),
    h('p', { class: 'meta' }, joindre([STATUTS[p.statut], `${p.avancement} %`, echeance(p.echeance), p.nb_taches ? `${p.nb_faites}/${p.nb_taches} tâches` : null])),
    progression(p.avancement, `Avancement de ${p.titre}`),
    p.prochaine_action ? h('p', { class: 'prochaine' }, h('span', { class: 'discret' }, 'Prochaine action : '), p.prochaine_action) : null,
  ];
  if (p._temp) return h('article', { class: 'carte en-attente', 'aria-busy': 'true' }, corps);
  return h('a', { class: 'carte carte-lien', href: `#/projets/${encodeURIComponent(p.id)}` }, corps, h('span', { class: 'chevron', 'aria-hidden': 'true' }, icone('suivant', 18)));
}

const CHAMPS_PROJET = (p = {}) => [
  { nom: 'titre', libelle: 'Titre', requis: true, max: 120, valeur: p.titre },
  { type: 'priorite', nom: 'priorite', valeur: p.priorite || 'important' },
  { type: 'choix', nom: 'statut', libelle: 'Statut', valeur: p.statut || 'a_demarrer', classe: 'quatre', options: Object.entries(STATUTS) },
  { nom: 'prochaine_action', libelle: 'Prochaine action', max: 160, valeur: p.prochaine_action, placeholder: "Une action de moins d'une heure" },
  { type: 'date', nom: 'echeance', libelle: 'Échéance', valeur: p.echeance },
  { type: 'zone', nom: 'description', libelle: 'Description', max: 2000, valeur: p.description },
];

async function vueProjets(zone, actif) {
  const projets = await api.get('/projets');
  if (!actif()) return null;
  const rendre = () => {
    if (!actif()) return; // un autre segment a pris la place entre-temps
    const encours = projets.filter((p) => p.statut !== 'termine');
    const termines = projets.filter((p) => p.statut === 'termine');
    remplir(zone, 
      h('button', { type: 'button', class: 'btn-ajout', onclick: nouveau }, icone('plus', 18), 'Nouveau projet'),
      encours.length ? h('div', { class: 'pile' }, encours.map(carteProjet)) : vide('Aucun projet en cours. Crée le premier.'),
      termines.length ? h('details', { class: 'replie' }, h('summary', {}, `Terminés (${termines.length})`), h('div', { class: 'pile' }, termines.map(carteProjet))) : null,
    );
  };
  async function nouveau() {
    const v = await feuille({ titre: 'Nouveau projet', champs: CHAMPS_PROJET(), valider: 'Créer' });
    if (!v) return;
    const corps = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null));
    const temp = {
      id: tempId('prj'), description: null, echeance: null, prochaine_action: null, avancement_manuel: null, statut: 'a_demarrer',
      ...corps, avancement: 0, nb_taches: 0, nb_faites: 0, cree_le: maintenantIso(), maj_le: maintenantIso(), _temp: true,
    };
    optimiste({
      appliquer: () => {
        projets.unshift(temp);
        rendre();
      },
      requete: () => api.post('/projets', corps),
      reussite: (p) => {
        projets[projets.indexOf(temp)] = p;
        rendre();
        toast('Projet créé.', { action: 'Ouvrir', surAction: () => (location.hash = `#/projets/${p.id}`) });
      },
      annuler: () => {
        projets.splice(projets.indexOf(temp), 1);
        rendre();
      },
      erreur: 'Projet non créé',
    });
  }
  rendre();
  return null;
}

// ---------------------------------------------------------------- Segment Tâches (sans projet)
function formAjoutRapide({ placeholder, libelle, avecPriorite = false, surAjout }) {
  const input = h('input', { type: 'text', name: 'titre', placeholder, maxlength: 200, autocomplete: 'off', enterkeyhint: 'done', 'aria-label': libelle });
  const form = h('form', { class: 'ajout-rapide' },
    h('div', { class: 'ajout-ligne' }, input, h('button', { type: 'submit', 'aria-label': 'Ajouter' }, icone('plus', 20))),
    avecPriorite ? choixPriorite('priorite', 'important', 'Priorité') : null,
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const titre = input.value.trim();
    if (!titre) return input.focus();
    const priorite = avecPriorite ? form.elements.priorite.value : undefined;
    input.value = '';
    surAjout(titre, priorite);
    input.focus();
  });
  return form;
}

async function vueTaches(zone, actif) {
  const taches = await api.get('/taches?projet=aucun');
  if (!actif()) return null;
  const liste = h('div');
  const rendre = () => {
    const ouvert = liste.querySelector('details.replie')?.open;
    const afaire = taches.filter((t) => !t.fait);
    const faites = taches.filter((t) => t.fait).sort((a, b) => String(b.fait_le).localeCompare(String(a.fait_le)));
    const options = { surCocher: cocherTache(taches, rendre), surSupprimer: supprimerTache(taches, rendre) };
    const groupes = ['critique', 'important', 'rappel'].map((prio) => {
      const l = afaire.filter((t) => t.priorite === prio).sort((a, b) => (a.echeance || '9').localeCompare(b.echeance || '9') || a.ordre - b.ordre);
      if (!l.length) return null;
      return [h('h2', { class: `titre-prio p-${prio}` }, `${PRIORITES[prio]} · ${l.length}`), h('div', { class: 'carte carte-liste' }, h('ul', { class: 'liste' }, l.map((t) => ligneTache(t, options))))];
    });
    remplir(liste, 
      afaire.length ? groupes : vide('Rien à faire hors projets. Ajoute une tâche ci-dessus.'),
      faites.length ? h('details', { class: 'replie', open: ouvert }, h('summary', {}, `Faites (${faites.length})`), h('div', { class: 'carte carte-liste' }, h('ul', { class: 'liste' }, faites.map((t) => ligneTache(t, options))))) : null,
    );
  };
  remplir(zone, 
    formAjoutRapide({ placeholder: 'Nouvelle tâche…', libelle: 'Titre de la nouvelle tâche', avecPriorite: true, surAjout: (titre, priorite) => ajouterTache(taches, rendre, { titre, priorite }) }),
    liste,
  );
  rendre();
  return null;
}

// ---------------------------------------------------------------- Segment Idées
// « #mot » dans le texte devient un tag.
function lireIdee(brut) {
  const tags = [...brut.matchAll(/(^|\s)#([\p{L}\p{N}_-]{1,30})/gu)].map((m) => m[2].toLowerCase());
  const texte = brut.replace(/(^|\s)#[\p{L}\p{N}_-]{1,30}/gu, '$1').replace(/\s{2,}/g, ' ').trim();
  return { texte: texte || brut.trim(), tags: [...new Set(tags)] };
}

async function vueIdees(zone, actif) {
  const idees = await api.get('/idees');
  if (!actif()) return null;
  const liste = h('div');

  const remplacer = (avant, apres) => {
    const i = idees.indexOf(avant);
    if (i >= 0) idees[i] = apres;
  };

  function convertir(idee, vers) {
    const avant = { archivee: idee.archivee, convertie_en: idee.convertie_en };
    optimiste({
      appliquer: () => {
        Object.assign(idee, { archivee: true, convertie_en: { type: vers, id: null }, _temp: true });
        rendre();
      },
      requete: () => api.post(`/idees/${idee.id}/convertir`, { vers }),
      reussite: (r) => {
        remplacer(idee, r.idee);
        rendre();
        if (vers === 'projet' && r.projet) toast('Projet créé à partir de l’idée.', { action: 'Ouvrir', surAction: () => (location.hash = `#/projets/${r.projet.id}`) });
        else toast('Tâche créée dans « Tâches ».', { action: 'Voir', surAction: () => document.getElementById('seg-taches')?.click() });
      },
      annuler: () => {
        Object.assign(idee, avant);
        delete idee._temp;
        rendre();
      },
      erreur: 'Conversion refusée',
    });
  }
  function archiver(idee, archivee) {
    optimiste({
      appliquer: () => {
        idee.archivee = archivee;
        rendre();
      },
      requete: () => api.patch(`/idees/${idee.id}`, { archivee }),
      reussite: (r) => {
        remplacer(idee, r);
        rendre();
      },
      annuler: () => {
        idee.archivee = !archivee;
        rendre();
      },
      erreur: 'Idée non modifiée',
    });
  }
  function ajouter(brut) {
    const corps = lireIdee(brut);
    const temp = { id: tempId('ide'), ...corps, cree_le: maintenantIso(), archivee: false, convertie_en: null, _temp: true };
    optimiste({
      appliquer: () => {
        idees.unshift(temp);
        rendre();
      },
      requete: () => api.post('/idees', corps),
      reussite: (r) => {
        remplacer(temp, r);
        rendre();
      },
      annuler: () => {
        idees.splice(idees.indexOf(temp), 1);
        rendre();
      },
      erreur: 'Idée non ajoutée',
    });
  }

  function carteIdee(i) {
    const tags = i.tags?.length ? h('span', { class: 'tags' }, i.tags.map((t) => h('span', { class: 'tag' }, `#${t}`))) : null;
    if (i.archivee) {
      const devenue = i.convertie_en
        ? i.convertie_en.type === 'projet' && i.convertie_en.id
          ? h('a', { href: `#/projets/${encodeURIComponent(i.convertie_en.id)}` }, 'devenue projet')
          : `devenue ${i.convertie_en.type === 'projet' ? 'projet' : 'tâche'}`
        : 'archivée';
      return h('li', { class: 'idee archivee' },
        h('p', { class: 'idee-texte' }, i.texte),
        h('p', { class: 'meta' }, joindre([tags, ilYa(i.cree_le), devenue])),
        !i.convertie_en && !i._temp ? h('button', { type: 'button', class: 'lien-bouton', onclick: () => archiver(i, false) }, 'Restaurer') : null,
      );
    }
    return h('li', { class: `idee${i._temp ? ' en-attente' : ''}` },
      h('p', { class: 'idee-texte' }, i.texte),
      h('p', { class: 'meta' }, joindre([tags, ilYa(i.cree_le)])),
      i._temp ? null : h('div', { class: 'idee-actions' },
        h('button', { type: 'button', class: 'petit', onclick: () => convertir(i, 'tache'), 'aria-label': `Transformer en tâche : ${i.texte}` }, '→ Tâche'),
        h('button', { type: 'button', class: 'petit', onclick: () => convertir(i, 'projet'), 'aria-label': `Transformer en projet : ${i.texte}` }, '→ Projet'),
        h('button', { type: 'button', class: 'petit discret-btn', onclick: () => archiver(i, true), 'aria-label': `Archiver : ${i.texte}` }, 'Archiver'),
      ),
    );
  }

  function rendre() {
    const ouvert = liste.querySelector('details.replie')?.open;
    const tri = (a, b) => String(b.cree_le).localeCompare(String(a.cree_le));
    const actives = idees.filter((i) => !i.archivee).sort(tri);
    const archivees = idees.filter((i) => i.archivee).sort(tri);
    remplir(liste, 
      actives.length ? h('ul', { class: 'liste-idees' }, actives.map(carteIdee)) : vide('Aucune idée en attente. Note la prochaine dès qu’elle arrive.'),
      archivees.length ? h('details', { class: 'replie', open: ouvert }, h('summary', {}, `Archivées (${archivees.length})`), h('ul', { class: 'liste-idees' }, archivees.map(carteIdee))) : null,
    );
  }

  remplir(zone, 
    formAjoutRapide({ placeholder: 'Une idée… (#tag pour classer)', libelle: 'Nouvelle idée', surAjout: ajouter }),
    liste,
  );
  rendre();
  return null;
}

// ---------------------------------------------------------------- Détail d'un projet
function recalculer(p) {
  p.nb_taches = p.taches.length;
  p.nb_faites = p.taches.filter((t) => t.fait).length;
  p.avancement = p.nb_taches ? Math.round((100 * p.nb_faites) / p.nb_taches) : p.avancement_manuel ?? 0;
}

export async function afficherDetail(ctx) {
  const id = ctx.params[0];
  const p = await api.get(`/projets/${encodeURIComponent(id)}`);
  if (!ctx.actif()) return null;
  p.taches ||= [];
  ctx.titre(p.titre);

  const zoneInfos = h('div');
  const zoneTaches = h('div');

  function rendre() {
    recalculer(p);
    ctx.titre(p.titre);
    rendreInfos();
    rendreTaches();
  }

  function patcher(champs, message = 'Projet non modifié') {
    const avant = Object.fromEntries(Object.keys(champs).map((k) => [k, p[k]]));
    return optimiste({
      appliquer: () => {
        Object.assign(p, champs);
        rendre();
      },
      requete: () => api.patch(`/projets/${encodeURIComponent(p.id)}`, champs),
      reussite: (r) => {
        if (r) {
          const { taches, ...reste } = r;
          Object.assign(p, reste);
        }
        rendre();
      },
      annuler: () => {
        Object.assign(p, avant);
        rendre();
      },
      erreur: message,
    });
  }

  async function modifier() {
    const v = await feuille({ titre: 'Modifier le projet', champs: CHAMPS_PROJET(p), valider: 'Enregistrer' });
    if (!v) return;
    const champs = {};
    for (const [k, val] of Object.entries(v)) if ((p[k] ?? null) !== val) champs[k] = val;
    if (!champs.titre && 'titre' in champs) delete champs.titre;
    if (Object.keys(champs).length) patcher(champs);
  }

  async function supprimer() {
    const n = p.taches.length;
    const ok = await confirmer(`Supprimer « ${p.titre} »${n ? ` et ses ${pluriel(n, 'tâche')}` : ''} ? C’est définitif.`, { titre: 'Supprimer le projet' });
    if (!ok) return;
    try {
      await api.del(`/projets/${encodeURIComponent(p.id)}`);
      toast('Projet supprimé.');
      location.hash = '#/projets';
    } catch (e) {
      toast(`Suppression refusée : ${e.message}`, { type: 'erreur' });
    }
  }

  function reglerAvancement(valeur) {
    const v = Math.max(0, Math.min(100, Math.round(valeur / 5) * 5));
    if (v !== (p.avancement_manuel ?? 0)) patcher({ avancement_manuel: v }, 'Avancement non enregistré');
  }

  function rendreInfos() {
    const manuel = !p.taches.length
      ? h('div', { class: 'avancement-manuel' },
          h('p', { class: 'meta' }, 'Pas de tâche : règle l’avancement à la main.'),
          h('div', { class: 'pas' },
            h('button', { type: 'button', class: 'secondaire', 'aria-label': 'Moins 10 %', onclick: () => reglerAvancement(p.avancement - 10) }, '− 10'),
            h('input', {
              type: 'range', min: 0, max: 100, step: 5, value: String(p.avancement), 'aria-label': 'Avancement en pourcentage',
              oninput: (e) => (zoneInfos.querySelector('.pct').textContent = `${e.target.value} %`),
              onchange: (e) => reglerAvancement(Number(e.target.value)),
            }),
            h('button', { type: 'button', class: 'secondaire', 'aria-label': 'Plus 10 %', onclick: () => reglerAvancement(p.avancement + 10) }, '+ 10'),
          ),
        )
      : null;
    remplir(zoneInfos, h('article', { class: 'carte' },
      h('div', { class: 'etiquettes' }, etiquettePriorite(p.priorite), h('span', { class: 'etiquette neutre' }, STATUTS[p.statut]), p.echeance ? h('span', { class: 'etiquette neutre' }, echeance(p.echeance)) : null),
      p.description ? h('p', { class: 'description' }, p.description) : h('p', { class: 'meta' }, 'Pas de description.'),
      h('div', { class: 'avancement' }, h('span', { class: 'pct' }, `${p.avancement} %`), h('span', { class: 'meta' }, p.nb_taches ? `${p.nb_faites}/${p.nb_taches} tâches faites` : 'avancement manuel')),
      progression(p.avancement, `Avancement de ${p.titre}`),
      manuel,
      h('p', { class: 'prochaine' }, h('span', { class: 'discret' }, 'Prochaine action : '), p.prochaine_action || h('em', { class: 'discret' }, 'à définir')),
      h('div', { class: 'rangee' },
        h('button', { type: 'button', class: 'secondaire', onclick: modifier }, 'Modifier'),
        p.statut !== 'termine'
          ? h('button', { type: 'button', class: 'secondaire', onclick: () => patcher({ statut: 'termine' }) }, 'Marquer terminé')
          : h('button', { type: 'button', class: 'secondaire', onclick: () => patcher({ statut: 'en_cours' }) }, 'Reprendre'),
      ),
    ));
  }

  const options = () => ({ surCocher: cocherTache(p.taches, rendre), surSupprimer: supprimerTache(p.taches, rendre), avecPriorite: true });
  function rendreTaches() {
    const afaire = p.taches.filter((t) => !t.fait).sort((a, b) => ORDRE_PRIO[a.priorite] - ORDRE_PRIO[b.priorite] || a.ordre - b.ordre);
    const faites = p.taches.filter((t) => t.fait);
    const o = options();
    remplir(zoneTaches, 
      p.taches.length
        ? h('div', { class: 'carte carte-liste' }, h('ul', { class: 'liste' }, [...afaire, ...faites].map((t) => ligneTache(t, o))))
        : vide('Aucune tâche. Découpe le projet en petites actions.'),
    );
  }

  const ajout = formAjoutRapide({
    placeholder: 'Ajouter une tâche, puis Entrée',
    libelle: 'Nouvelle tâche du projet',
    surAjout: (titre) => ajouterTache(p.taches, rendre, { titre, projet_id: p.id, priorite: p.priorite }),
  });

  remplir(ctx.racine, 
    zoneInfos,
    h('h2', {}, 'Tâches'),
    ajout,
    zoneTaches,
    h('div', { class: 'zone-danger' }, h('button', { type: 'button', class: 'danger-discret', onclick: supprimer }, 'Supprimer le projet')),
  );
  rendre();
  return null;
}
