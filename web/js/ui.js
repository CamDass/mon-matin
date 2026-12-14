// Outils d'interface : création DOM sûre, Markdown minimal, dates FR, toasts, feuilles modales, lecteur.
import { creerLecteur } from './lecteur.js';

// ---------------------------------------------------------------- DOM
// h('a', { href, class, onclick }, enfants…) : jamais d'innerHTML, le texte est inséré tel quel.
export function h(tag, attrs = {}, ...enfants) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'checked' || k === 'disabled' || k === 'value' || k === 'open' || k === 'selected') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  ajouter(el, enfants);
  return el;
}
// Typographie française : espaces insécables avant « : ; ? ! » et dans les guillemets.
const typo = (s) => String(s).replace(/« /g, '« ').replace(/ »/g, ' »').replace(/ ([:;?!])(?=\s|$)/g, ' $1');
function ajouter(el, enfants) {
  for (const e of enfants.flat(Infinity)) if (e !== null && e !== undefined && e !== false) el.append(e instanceof Node ? e : typo(e));
}
// Remplace le contenu d'un élément (accepte des tableaux imbriqués et des valeurs nulles, comme h()).
export function remplir(el, ...enfants) {
  el.replaceChildren();
  ajouter(el, enfants);
  return el;
}

const SVG = 'http://www.w3.org/2000/svg';
const ICONES = {
  retour: 'M15 5l-7 7 7 7',
  plus: 'M12 5.5v13M5.5 12h13',
  croix: 'M6 6l12 12M18 6L6 18',
  suivant: 'M9 5l7 7-7 7',
  precedent: 'M15 5l-7 7 7 7',
  ecouter: 'M7 4.5v15l12.5-7.5z',
  pause: 'M8 5v14M16 5v14',
  stop: 'M6 6h12v12H6z',
  note: 'M9 18V6l11-2v12M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  note_coupee: 'M9 18V6l11-2v12M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM3 3l18 18',
  externe: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  journee: 'M5 6h14v13H5zM5 10h14M9 4v4M15 4v4',
  objectifs: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM12 16.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9zM12 12h.01',
  monde: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z',
  france: 'M5 21V4M5 5h13l-2.5 4 2.5 4H5',
  informatique: 'M3.5 5h17v11h-17zM8 20h8M12 16v4',
  courrier: 'M3.5 6h17v12h-17zM3.5 7l8.5 6.5L20.5 7',
  mot: 'M5 4.5h10a3 3 0 0 1 3 3V20H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h10',
  fait: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z',
  pensee: 'M9 8H6.5A1.5 1.5 0 0 0 5 9.5V13h4v-3.5M9 13c0 2-1 3.2-3 3.5M19 8h-2.5A1.5 1.5 0 0 0 15 9.5V13h4v-3.5M19 13c0 2-1 3.2-3 3.5',
  liste: 'M5 6h14M5 12h14M5 18h9',
  meteo: 'M7.5 15.5a4 4 0 0 1 .3-8 5 5 0 0 1 9.4 1.6 3.3 3.3 0 0 1-.2 6.4zM9 18.5l-.8 2M13 18.5l-.8 2M17 18.5l-.8 2',
  page: 'M6 3h9l4 4v14H6zM15 3v4h4M9 12h7M9 16h7',
  etincelle: 'M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z',
  lever: 'M12 4v4M4.5 10l2.2 2.2M19.5 10l-2.2 2.2M7.5 18a4.5 4.5 0 0 1 9 0M3 18h18',
  cloche: 'M6 17v-6a6 6 0 0 1 12 0v6l1.5 1.5h-15zM10 21.5h4',
  micro: 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7',
  bulle: 'M4 5h16v11H10l-5 4v-4H4z',
  crayon: 'M4 20l1-4.5L15.5 5 19 8.5 8.5 19zM13.5 7l3.5 3.5',
  personne: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 21a7.5 7.5 0 0 1 15 0',
  lieu: 'M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21zM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  panier: 'M4 9h16l-1.5 11h-13zM8.5 9l2-5M15.5 9l-2-5M9.5 13v3M14.5 13v3',};
export function icone(nom, taille = 20) {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', taille);
  s.setAttribute('height', taille);
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('class', 'icone');
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', ICONES[nom] || '');
  // Icônes pleines (lecture) : remplies, comme dans la maquette Aube.
  const plein = nom === 'ecouter';
  p.setAttribute('fill', plein ? 'currentColor' : 'none');
  p.setAttribute('stroke', plein ? 'none' : 'currentColor');
  p.setAttribute('stroke-width', nom === 'plus' ? '2.2' : '2');
  p.setAttribute('stroke-linecap', 'round');
  p.setAttribute('stroke-linejoin', 'round');
  s.append(p);
  return s;
}

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Markdown minimal et sûr : tout est échappé d'abord, puis gras, italique, liens https uniquement.
export function md(texte) {
  const div = h('div', { class: 'md' });
  div.innerHTML = String(texte || '')
    .split(/\n{2,}/)
    .map((para) => {
      let s = esc(para);
      s = s.replace(/\[([^\]]+)\]\((https:\/\/[^\s)"]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
      s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
      return `<p>${s.replace(/\n/g, '<br>')}</p>`;
    })
    .join('');
  return div;
}

export const lienExterne = (href, ...enfants) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, ...enfants);

// ---------------------------------------------------------------- Horloge
// L'heure peut être simulée (mode maquette, ?maintenant=…) : tout le calcul relatif passe par maintenant().
let decalage = 0;
export function definirMaintenant(iso) {
  const t = new Date(iso).getTime();
  if (!Number.isNaN(t)) decalage = t - Date.now();
}
export const maintenant = () => new Date(Date.now() + decalage);

export const pad = (n) => String(n).padStart(2, '0');
export const isoDate = (d = maintenant()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const aujourdhui = () => isoDate();
export function maintenantIso(d = maintenant()) {
  const off = -d.getTimezoneOffset();
  const signe = off >= 0 ? '+' : '-';
  return `${isoDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${signe}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}
export function dateDe(iso) {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d);
}
export const ajouterJours = (iso, n) => {
  const d = dateDe(iso);
  d.setDate(d.getDate() + n);
  return isoDate(d);
};
export function dateLocale(iso, opts = { weekday: 'long', day: 'numeric', month: 'long' }) {
  if (!iso) return '';
  return dateDe(iso).toLocaleDateString('fr-FR', opts);
}
export const dateCourte = (iso) => dateLocale(iso, { weekday: 'short', day: 'numeric', month: 'short' });
export function joursDepuisAujourdhui(iso) {
  const t = dateDe(aujourdhui());
  return Math.round((dateDe(iso) - t) / 86400000);
}
// « 09:30 » → « 9 h 30 », « 14:00 » → « 14 h »
export const heure = (hm) => (hm ? hm.replace(/^0(\d)/, '$1').replace(':', ' h ').replace(/ h 00$/, ' h') : '');
export const plage = (p) => (p.debut && p.fin ? `${heure(p.debut)} – ${heure(p.fin)}` : heure(p.debut || p.fin));
// Heure locale d'un horodatage ISO : « 7 h 12 »
export function heureDe(isoTs) {
  const d = new Date(isoTs);
  return Number.isNaN(d.getTime()) ? '' : heure(`${pad(d.getHours())}:${pad(d.getMinutes())}`);
}
export function quand(iso) {
  const n = joursDepuisAujourdhui(iso);
  if (n === 0) return "aujourd'hui";
  if (n === 1) return 'demain';
  if (n === -1) return 'hier';
  if (n > 1 && n < 7) return `dans ${n} jours`;
  if (n < -1 && n > -7) return `il y a ${-n} jours`;
  return dateCourte(iso);
}
// « dans 2 jours · jeudi 19 novembre », ou la date complète seule si elle est lointaine.
export function quandDate(iso) {
  const n = joursDepuisAujourdhui(iso);
  const complet = dateLocale(iso);
  return n > -7 && n < 7 ? `${quand(iso)} · ${complet}` : complet;
}
// Horodatage passé : « à l'instant », « il y a 5 min », « il y a 3 h », « hier », « il y a 4 jours », date.
export function ilYa(isoTs) {
  const d = new Date(isoTs);
  if (Number.isNaN(d.getTime())) return '';
  const min = Math.round((maintenant() - d) / 60000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  const jours = -joursDepuisAujourdhui(isoDate(d));
  if (jours === 0) return `il y a ${Math.round(min / 60)} h`;
  if (jours === 1) return 'hier';
  if (jours < 7) return `il y a ${jours} jours`;
  return `le ${d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}`;
}
export const pluriel = (n, un, plusieurs = `${un}s`) => `${n} ${n > 1 ? plusieurs : un}`;

export const PRIORITES = { critique: 'Critique', important: 'Important', rappel: 'Rappel' };
export const STATUTS = { a_demarrer: 'À démarrer', en_cours: 'En cours', en_pause: 'En pause', termine: 'Terminé' };
export const etiquettePriorite = (p) => h('span', { class: `etiquette p-${p}` }, PRIORITES[p] || p);

export function progression(pct, libelle = 'Avancement') {
  const v = Math.max(0, Math.min(100, Math.round(pct || 0)));
  return h('div', { class: 'progression', role: 'progressbar', 'aria-label': libelle, 'aria-valuenow': v, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('div', { style: `width:${v}%` }));
}

export const vide = (texte) => h('p', { class: 'vide' }, texte);

// ---------------------------------------------------------------- Toasts
export function toast(message, { type = 'info', action, surAction, duree = 4500 } = {}) {
  const zone = document.getElementById('toasts');
  if (!zone) return;
  const el = h('div', { class: `toast${type === 'erreur' ? ' erreur' : ''}`, role: type === 'erreur' ? 'alert' : 'status' }, h('span', {}, message));
  const fermer = () => {
    el.classList.add('sortie');
    setTimeout(() => el.remove(), 180);
  };
  if (action) {
    el.append(h('button', { type: 'button', onclick: () => { fermer(); surAction?.(); } }, action));
  }
  zone.append(el);
  while (zone.children.length > 3) zone.firstElementChild.remove();
  setTimeout(fermer, action ? duree + 2000 : duree);
}

// Modification optimiste : appliquer() tout de suite, requete() ensuite, annuler() + toast si le serveur refuse.
export async function optimiste({ appliquer, requete, reussite, annuler, erreur = 'Modification refusée' }) {
  appliquer?.();
  try {
    const r = await requete();
    reussite?.(r);
    return r;
  } catch (e) {
    annuler?.();
    toast(`${erreur} : ${e.message}`, { type: 'erreur' });
    return undefined;
  }
}

// ---------------------------------------------------------------- Feuille modale
let compteur = 0;
const uid = (p) => `${p}-${++compteur}`;

function segment(nom, options, valeur, legende, classe = '') {
  return h('fieldset', { class: `segment ${classe}` },
    h('legend', {}, legende),
    h('div', { class: 'segment-choix' }, options.map(([v, lib, cls]) => h('label', {},
      h('input', { type: 'radio', name: nom, value: v, checked: v === valeur }),
      h('span', { class: cls || '' }, lib),
    ))),
  );
}
export const choixPriorite = (nom = 'priorite', valeur = 'important', legende = 'Priorité') =>
  segment(nom, Object.entries(PRIORITES).map(([v, l]) => [v, l, `p-${v}`]), valeur, legende);

function champ(c) {
  const id = uid('ch');
  if (c.type === 'priorite') return choixPriorite(c.nom, c.valeur || 'important', c.libelle || 'Priorité');
  if (c.type === 'choix') return segment(c.nom, c.options, c.valeur, c.libelle, c.classe);
  if (c.type === 'case') {
    return h('label', { class: 'case', for: id }, h('input', { id, type: 'checkbox', name: c.nom, checked: !!c.valeur }), h('span', {}, c.libelle));
  }
  const attrs = { id, name: c.nom, required: c.requis, maxlength: c.max, placeholder: c.placeholder, autocomplete: 'off', value: c.valeur ?? '' };
  const input = c.type === 'zone' ? h('textarea', { ...attrs, rows: c.lignes || 3 }) : h('input', { ...attrs, type: c.type || 'text' });
  return h('label', { for: id }, h('span', {}, c.libelle, c.requis ? null : h('span', { class: 'facultatif' }, ' (facultatif)')), input);
}

// feuille({ titre, champs, valider }) → Promise<objet | null>. Les champs vides valent null.
export function feuille({ titre, champs = [], valider = 'Enregistrer', danger = false, texte, verifier } = {}) {
  return new Promise((resolve) => {
    const idTitre = uid('ft');
    const msg = h('p', { class: 'feuille-msg', role: 'alert' });
    const form = h('form', { method: 'dialog', novalidate: false },
      h('div', { class: 'feuille-poignee', 'aria-hidden': 'true' }),
      h('h2', { id: idTitre }, titre),
      texte ? h('p', { class: 'feuille-texte' }, texte) : null,
      champs.map(champ),
      msg,
      h('div', { class: 'actions' },
        h('button', { type: 'submit', value: 'annuler', formnovalidate: true, class: 'secondaire' }, 'Annuler'),
        h('button', { type: 'submit', value: 'ok', class: danger ? 'danger' : '' }, valider),
      ),
    );
    const dlg = h('dialog', { class: 'feuille', 'aria-labelledby': idTitre }, form);
    let resultat = null;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (e.submitter?.value === 'annuler') return dlg.close();
      if (!form.reportValidity()) return;
      const valeurs = {};
      for (const c of champs) {
        const el = form.elements[c.nom];
        if (c.type === 'case') valeurs[c.nom] = !!el?.checked;
        else {
          const v = (el?.value ?? '').trim();
          valeurs[c.nom] = v === '' ? null : v;
        }
      }
      const probleme = verifier?.(valeurs);
      if (probleme) {
        msg.textContent = probleme;
        return;
      }
      resultat = valeurs;
      dlg.close();
    });
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close();
    });
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve(resultat);
    });
    document.body.append(dlg);
    dlg.showModal();
  });
}

export async function confirmer(texte, { titre = 'Confirmer', ok = 'Supprimer', danger = true } = {}) {
  return (await feuille({ titre, texte, valider: ok, danger })) !== null;
}

// ---------------------------------------------------------------- Lecteur (fichier audio ou synthèse vocale)
// Un seul lecteur pour toute l'appli : l'écoute lancée depuis l'accueil continue sur la page Bilan.
// Le moteur (lecteur.js) ne touche pas au navigateur : on lui fournit ici ce dont il a besoin.
function voixFr() {
  const voix = speechSynthesis.getVoices().filter((v) => v.lang?.toLowerCase().startsWith('fr'));
  return voix.find((v) => /fr-FR/i.test(v.lang) && /premium|enhanced|amélioré/i.test(v.name)) || voix.find((v) => /fr-FR/i.test(v.lang)) || voix[0];
}
// Écran verrouillé et centre de contrôle (iOS, Android) : titre, play / pause / déplacement, position.
const sessionMedia = 'mediaSession' in navigator ? {
  metadonnees(cle) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: `Bilan du ${dateLocale(cle, { day: 'numeric', month: 'long' })}`, artist: 'Mon matin' });
  },
  actions(gestionnaires) {
    for (const [nom, f] of Object.entries(gestionnaires)) {
      try { navigator.mediaSession.setActionHandler(nom, f); } catch { /* action non gérée par ce navigateur */ }
    }
  },
  etat(e) {
    navigator.mediaSession.playbackState = e;
  },
  position({ duree, vitesse, position }) {
    navigator.mediaSession.setPositionState({ duration: duree, playbackRate: vitesse, position });
  },
} : null;
export const lecteur = creerLecteur({
  session: sessionMedia,
  synthese: () => ('speechSynthesis' in window ? speechSynthesis : null),
  creerEnonce(texte) {
    const u = new SpeechSynthesisUtterance(texte);
    u.lang = 'fr-FR';
    const v = voixFr();
    if (v) u.voice = v;
    return u;
  },
  // « playsinline » : sans lui, iOS peut ouvrir le lecteur plein écran. L'élément reste hors de la page (caché).
  creerAudio: () => h('audio', { preload: 'none', playsinline: true, 'webkit-playsinline': true }),
  stockage: {
    lire: (cle) => localStorage.getItem(cle),
    ecrire: (cle, valeur) => localStorage.setItem(cle, valeur),
  },
  avertir: (message) => toast(message, { type: 'erreur' }),
});

/** Note de musique du lecteur : active par défaut, barrée quand la musique de fond est coupée (choix mémorisé). */
export function boutonMusique(classe, apres) {
  const active = lecteur.musique;
  return h('button', {
    type: 'button', class: `${classe} btn-musique`, 'aria-pressed': String(active), 'aria-label': 'Musique de fond',
    title: active ? 'Couper la musique de fond' : 'Activer la musique de fond',
    onclick: () => { lecteur.reglerMusique(!active); apres(); },
  }, icone(active ? 'note' : 'note_coupee', 18));
}
