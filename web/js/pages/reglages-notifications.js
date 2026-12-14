// Réglages → Notifications : activation de cet appareil, choix des notifications et des heures, essai.
import { h, remplir, toast } from '../ui.js';
import { api } from '../api.js';
import { champTexte, messages, occupe } from './installation-commun.js';

const supportees = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext;
const iPhoneHorsEcranAccueil = () => /iPhone|iPad|iPod/.test(navigator.userAgent)
  && !navigator.standalone && !window.matchMedia('(display-mode: standalone)').matches;

/** Clé publique du serveur (base64url) → octets attendus par le navigateur. */
const octets = (base64url) => Uint8Array.from(atob(base64url.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** Même identifiant que le serveur : début de l'empreinte de l'adresse d'abonnement. */
async function idAbonnement(abonnement) {
  const empreinte = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(abonnement.endpoint));
  return [...new Uint8Array(empreinte)].map((o) => o.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

async function abonnementActuel() {
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

export function sectionNotifications(section) {
  const zone = h('div', {}, h('p', { class: 'meta' }, 'Chargement…'));
  const msg = messages();
  let etat = null;
  let ici = null; // identifiant de cet appareil s'il est activé

  async function activer() {
    // Demandé en premier : l'iPhone n'accepte la question que juste après le toucher.
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new Error('Les notifications sont bloquées pour cette appli : autorise-les dans les réglages de l’appareil.');
    const reg = await navigator.serviceWorker.ready;
    await (await reg.pushManager.getSubscription())?.unsubscribe();
    const abonnement = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: octets(etat.cle_publique) });
    const reponse = await api.post('/notifications/abonnement', abonnement.toJSON());
    ici = reponse.id;
    etat = reponse;
  }

  async function retirer(id) {
    etat = await api.del(`/notifications/appareils/${id}`);
    if (id === ici) {
      await (await abonnementActuel())?.unsubscribe();
      ici = null;
    }
  }

  // Bouton qui désactive pendant l'action, puis redessine.
  function bouton(libelle, action, attrs = {}) {
    const b = h('button', {
      type: 'button', ...attrs,
      onclick: () => occupe(b, async () => {
        msg.vider();
        try {
          await action();
          dessiner();
        } catch (e) {
          msg.erreur(e.message);
        }
      }),
    }, libelle);
    return b;
  }

  function appareil() {
    if (iPhoneHorsEcranAccueil()) {
      return h('p', { class: 'meta' }, 'Sur iPhone, ajoute d’abord l’appli à l’écran d’accueil (bouton Partager de Safari), puis ouvre-la depuis son icône.');
    }
    if (!supportees()) return h('p', { class: 'meta' }, 'Ce navigateur ne permet pas les notifications (il faut l’adresse en https).');
    const essai = bouton('Envoyer un essai', async () => {
      const r = await api.post('/notifications/essai', { id: ici });
      etat = r;
      if (r.envoyes) msg.ok('Essai envoyé : la notification arrive dans quelques secondes.');
      else msg.erreur(r.erreurs[0] || 'L’essai n’est pas parti.');
    }, { class: 'secondaire' });
    return h('div', {},
      h('p', {}, ici ? h('span', { class: 'etiquette ok' }, 'Activées sur cet appareil') : h('strong', {}, 'Pas encore activées sur cet appareil.')),
      h('div', { class: 'ins-actions' },
        ici ? [essai, bouton('Désactiver ici', () => retirer(ici), { class: 'secondaire' })] : bouton('Activer sur cet appareil', activer)));
  }

  function choix() {
    const r = etat.reglages;
    const caseACocher = (libelle, coche) => {
      const input = h('input', { type: 'checkbox', checked: coche });
      return { input, racine: h('label', { class: 'case' }, input, h('span', {}, libelle)) };
    };
    const heure = (libelle, valeur) => champTexte({ libelle, type: 'time', valeur });

    const actif = caseACocher('Envoyer des notifications', r.actif);
    const pendant = caseACocher('Même pendant un cours, le travail ou un événement', r.pendant_activite);
    const motivation = caseACocher('Motivation, au hasard', r.motivation.actif);
    const nombre = h('select', { id: 'notif-par-jour' },
      ...[1, 2, 3, 4, 5, 6].map((n) => h('option', { value: n, selected: n === r.motivation.par_jour }, String(n))));
    const debut = heure('Pas avant', r.motivation.debut);
    const fin = heure('Pas après', r.motivation.fin);
    const bilan = caseACocher('Bilan du matin prêt', r.bilan.actif);
    const heureBilan = heure('À partir de', r.bilan.heure);
    const echeances = caseACocher('Échéances du jour et du lendemain', r.echeances.actif);
    const heureEcheances = heure('À partir de', r.echeances.heure);
    const retard = caseACocher('Tâches et projets en retard', r.retard.actif);
    const heureRetard = heure('À partir de', r.retard.heure);

    const enregistrer = bouton('Enregistrer', async () => {
      etat = await api.put('/notifications', {
        actif: actif.input.checked,
        pendant_activite: pendant.input.checked,
        motivation: { actif: motivation.input.checked, par_jour: Number(nombre.value), debut: debut.input.value, fin: fin.input.value },
        bilan: { actif: bilan.input.checked, heure: heureBilan.input.value },
        echeances: { actif: echeances.input.checked, heure: heureEcheances.input.value },
        retard: { actif: retard.input.checked, heure: heureRetard.input.value },
      });
      toast('Notifications enregistrées.');
    });

    return h('div', {},
      actif.racine,
      pendant.racine,
      h('p', { class: 'meta' }, 'Décoché, la motivation, les échéances et le retard attendent un moment libre (trajets compris). Si ton planning de travail n’est pas à jour, l’appli ne peut pas savoir que tu travailles.'),
      h('p', { class: 'meta' }, 'La journée des notifications va de 6 h à 6 h : de 22:00 à 02:00 est une plage valable, 06:00 à 06:00 couvre tout.'),
      h('hr', { class: 'ins-sep' }),
      motivation.racine,
      h('div', { class: 'ins-champ' }, h('label', { for: 'notif-par-jour' }, 'Messages par jour'), nombre),
      h('div', { class: 'ins-heures' }, debut.racine, fin.racine),
      h('hr', { class: 'ins-sep' }),
      bilan.racine, heureBilan.racine,
      h('hr', { class: 'ins-sep' }),
      echeances.racine, heureEcheances.racine,
      retard.racine, heureRetard.racine,
      h('p', { class: 'meta' }, 'Échéances et retard : un résumé par jour, à l’heure choisie ou, si tu es occupé, au premier moment libre dans les 6 h qui suivent.'),
      h('div', { class: 'ins-actions' }, enregistrer));
  }

  function liste() {
    if (!etat.appareils.length) return null;
    return h('div', {},
      h('hr', { class: 'ins-sep' }),
      h('p', {}, h('strong', {}, 'Appareils activés')),
      etat.appareils.map((a) => h('div', { class: 'ins-appareil' },
        h('span', {}, a.id === ici ? `${a.nom}, celui-ci` : a.nom, a.erreur ? h('span', { class: 'meta' }, ` (${a.erreur})`) : null),
        bouton('Retirer', () => retirer(a.id), { class: 'petit' }))));
  }

  function dessiner() {
    remplir(zone, appareil(), msg.el, h('hr', { class: 'ins-sep' }), choix(), liste());
  }

  (async () => {
    try {
      etat = await api.get('/notifications');
      if (supportees()) {
        const abonnement = await abonnementActuel();
        if (abonnement) {
          const id = await idAbonnement(abonnement);
          if (etat.appareils.some((a) => a.id === id)) ici = id;
        }
      }
      dessiner();
    } catch (e) {
      remplir(zone, h('p', { class: 'ins-msg erreur', role: 'alert' }, e.message));
    }
  })();

  return section('cloche', 'Notifications', zone);
}
