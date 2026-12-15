// Réglages : Notion, Claude, assistant, À propos de toi, bilan du matin, notifications, météo, Too Good To Go.
import { h, remplir, toast, confirmer, quand, isoDate, heureDe, lienExterne, icone, dateLocale } from '../ui.js';
import { api } from '../api.js';
import {
  champTexte, champZone, champAPropos, messages, occupe, copiable,
  formulaireNotion, listePages, panneauClaude,
} from './installation-commun.js';
import { sectionNotifications } from './reglages-notifications.js';

const ETAPES = {
  preparation: 'Préparation des données',
  agents: 'Rédaction par les agents',
  depot: 'Dépôt du bilan',
  voix: 'Version audio',
};

// Icônes raster de la coquille (fichiers de web/icons), avec une taille réglable selon le dessin.
const iconeImage = (nom, taille = 20) => h('img', {
  class: 'icone', src: `icons/${nom}`, alt: '', width: taille, height: taille, 'aria-hidden': 'true',
});

// Sections repliées par défaut : on les ouvre en touchant leur titre.
const section = (nomIcone, titre, ...contenu) => h('details', { class: 'carte ins-section' },
  h('summary', {},
    h('span', { class: 'ins-nom' }, typeof nomIcone === 'string' ? icone(nomIcone) : nomIcone, h('h3', {}, titre)),
    h('span', { class: 'fleche', 'aria-hidden': 'true' })), ...contenu);

export async function afficher(ctx) {
  const [inst, regl0, google0, ics0] = await Promise.all([
    api.get('/installation'), api.get('/reglages'), api.get('/reglages/google').catch(() => null), api.get('/reglages/ics').catch(() => null),
  ]);
  if (!ctx.actif()) return null;
  let regl = regl0;
  let notion = inst.notion || {};
  let minuteur = null;
  const minuteurs = []; // arrêts de minuteries supplémentaires
  let rendreBilan = null; // réaffiche la section « Bilan du matin » (et masque ou montre les sections de rédaction)
  let groupeAppli = null; // Assistant, À propos de toi, Météo, Too Good To Go : utiles seulement si l'appli rédige le bilan

  // Enregistre via PUT /reglages/… ; la réponse est le GET /reglages complet.
  async function enregistrer(chemin, corps) {
    regl = await api.put(`/reglages/${chemin}`, corps);
    return regl;
  }

  // Bouton « Enregistrer » standard : valide, appelle, confirme.
  function boutonEnregistrer(msg, fn, libelle = 'Enregistrer') {
    const b = h('button', {
      type: 'button',
      onclick: () => occupe(b, async () => {
        msg.vider();
        try {
          const ok = await fn();
          if (ok !== false) msg.ok('Enregistré.');
        } catch (e) {
          msg.erreur(e.message);
        }
      }),
    }, libelle);
    return b;
  }

  // ------------------------------------------------ Notion
  function sectionNotion() {
    const zone = h('div');
    let changer = false;
    const msg = messages();
    const resultat = h('div', { 'aria-live': 'polite' }); // compte rendu de la dernière actualisation à la main

    const pluriel = (n, un, plusieurs) => `${n} ${n > 1 ? plusieurs : un}`;
    // Ce que l'actualisation a lu dans Notion, une ligne par page (planning en tête).
    function resumerActualisation(r) {
      const lignes = [];
      const edt = r.emploi_du_temps;
      if (edt) {
        lignes.push(`Planning de travail : à jour jusqu'au ${edt.a_jour_jusqu_au ? dateLocale(edt.a_jour_jusqu_au) : '(date inconnue)'} — ${pluriel(edt.plages, 'plage', 'plages')}, ${pluriel(edt.repos, 'jour de repos', 'jours de repos')}, ${pluriel(edt.vacances, 'période de vacances', 'périodes de vacances')}.`);
      } else if (!notion.pages?.emploi_du_temps?.url) {
        lignes.push('Planning de travail : la page « Emploi du temps » n’est pas reliée.');
      }
      if (r.objectifs) {
        const o = r.objectifs;
        const changes = [o.creees && pluriel(o.creees, 'créée', 'créées'), o.maj && pluriel(o.maj, 'mise à jour', 'mises à jour'), o.supprimees && pluriel(o.supprimees, 'supprimée', 'supprimées')].filter(Boolean);
        lignes.push(`Tâches et projets : ${pluriel(o.cases, 'case lue', 'cases lues')}${changes.length ? ` (${changes.join(', ')})` : ', rien de changé'}.`);
      }
      if (r.envoi) lignes.push(`Envoyé dans Notion : ${pluriel(r.envoi.taches || 0, 'tâche', 'tâches')}, ${pluriel(r.envoi.projets || 0, 'projet', 'projets')}.`);
      if (r.bilans) lignes.push(r.bilans.ok ? `Bilans : ${pluriel(r.bilans.nombre || 0, 'bilan lu', 'bilans lus')}.` : 'Bilans : la lecture a échoué.');
      return lignes;
    }

    function afficherActualisation(r) {
      const erreurs = [...(r.erreurs || []), ...(r.bilans && !r.bilans.ok ? (r.bilans.erreurs || []) : [])];
      remplir(resultat,
        h('ul', { class: 'meta ins-resume' }, ...resumerActualisation(r).map((l) => h('li', {}, l))),
        erreurs.length ? h('ul', { class: 'ins-msg erreur', role: 'alert' }, ...erreurs.map((e) => h('li', {}, e))) : null);
    }

    const actualiser = h('button', {
      type: 'button', class: 'secondaire',
      onclick: () => occupe(actualiser, async () => {
        msg.vider();
        remplir(resultat, h('p', { class: 'meta' }, 'Actualisation en cours…'));
        try {
          const r = await api.post('/notion/synchroniser', {});
          afficherActualisation(r);
          if (r.ok && (!r.bilans || r.bilans.ok)) toast('Notion est actualisé.');
        } catch (e) {
          remplir(resultat);
          msg.erreur(e.message);
        }
      }),
    }, 'Actualiser maintenant');

    function rendre() {
      if (!notion.configure || changer) {
        return remplir(zone,
          notion.configure ? h('p', { class: 'meta' }, 'Le nouveau jeton remplace l’ancien.') : h('p', { class: 'meta' }, 'Notion n’est pas encore relié.'),
          formulaireNotion({
            libelleBouton: notion.configure ? 'Remplacer le jeton' : 'Connecter',
            onSucces: async (pages) => {
              changer = false;
              try {
                notion = (await api.get('/installation')).notion || {};
              } catch {
                notion = { ...notion, configure: true, pages };
              }
              rendre();
              // La connexion a pu faire passer le bilan en source « Notion » toute seule : on relit les réglages.
              const avant = regl.bilan?.source;
              try {
                regl = await api.get('/reglages');
              } catch { /* on garde l'état affiché */ }
              if (ctx.actif()) rendreBilan?.();
              toast(avant !== 'notion' && regl.bilan?.source === 'notion'
                ? 'Notion est connecté. Tes bilans sont lus dans Notion.'
                : 'Notion est connecté.');
            },
          }),
          changer ? h('button', { type: 'button', class: 'lien-bouton', onclick: () => { changer = false; rendre(); } }, 'Annuler') : null);
      }
      const env = notion.source === 'env';
      remplir(zone,
        h('p', {}, h('span', { class: 'etiquette ok' }, 'Connecté'),
          notion.fin_jeton ? h('span', { class: 'meta' }, ` Jeton se terminant par ${notion.fin_jeton}`) : null),
        env ? h('p', { class: 'meta' }, 'Le jeton vient de la configuration du serveur : il ne se change pas d’ici.') : null,
        listePages(notion.pages),
        h('p', { class: 'meta' }, 'Notion est relu automatiquement toutes les 10 minutes : tâches, projets, planning de travail, vacances' + (regl.bilan?.source === 'notion' ? ' et bilans.' : '.')),
        h('div', { class: 'ins-actions' }, actualiser),
        resultat,
        env ? null : h('div', { class: 'ins-actions' },
          h('button', { type: 'button', class: 'secondaire', onclick: () => { changer = true; rendre(); } }, 'Changer le jeton'),
          h('button', {
            type: 'button', class: 'secondaire',
            onclick: async () => {
              if (!(await confirmer('Oublier le jeton Notion et les pages enregistrées dans l’appli ? Tes pages Notion ne sont pas supprimées.', { titre: 'Déconnecter Notion', ok: 'Déconnecter' }))) return;
              try {
                await api.del('/installation/notion');
                notion = (await api.get('/installation')).notion || { configure: false };
                rendre();
                toast('Notion est déconnecté.');
              } catch (e) {
                msg.erreur(e.message);
              }
            },
          }, 'Déconnecter')),
        msg.el);
    }
    rendre();
    return section('page', 'Notion', zone);
  }

  // ------------------------------------------------ Claude
  const sectionClaude = () => section(iconeImage('claude.png'), 'Claude', panneauClaude({ titre: 'Compte Claude' }));

  // ------------------------------------------------ Assistant
  function sectionAssistant(messageOk) {
    const p = regl.personnalite || {};
    const modeles = p.modeles?.length ? p.modeles : [{ id: 'aube', nom: 'Aube', local: false }];
    const msg = messages();
    if (messageOk) msg.ok(messageOk);
    const modele = h('select', { id: 'reglage-modele' },
      ...modeles.map((m) => h('option', { value: m.id, selected: m.id === (p.modele || 'aube') }, m.local ? `${m.nom} (sur cette machine)` : m.nom)));
    const champModele = h('div', { class: 'ins-champ' }, h('label', { for: 'reglage-modele' }, 'Modèle'), modele);
    const nom = champTexte({ libelle: 'Nom de l’assistant', valeur: p.nom || '', maxlength: 60 });
    const prompt = champZone({
      libelle: 'Personnalité',
      valeur: p.prompt ?? p.prompt_defaut ?? '',
      lignes: 12,
      aide: h('p', {}, 'Les consignes données à l’assistant qui rédige ton bilan : sa façon de parler, son ton, ce qu’il met en avant. Le texte affiché est celui qui est utilisé en ce moment.'),
    });
    const sauver = boutonEnregistrer(msg, async () => {
      const texte = prompt.zone.value.trim();
      const defaut = (regl.personnalite?.prompt_defaut || '').trim();
      const n = nom.input.value.trim();
      await enregistrer('personnalite', { nom: n || undefined, prompt: !texte || texte === defaut ? null : texte });
    });
    const defaut = h('button', {
      type: 'button', class: 'secondaire',
      onclick: () => occupe(defaut, async () => {
        msg.vider();
        try {
          await enregistrer('personnalite', { prompt: null });
          prompt.zone.value = regl.personnalite?.prompt_defaut ?? '';
          msg.ok('Texte du modèle rétabli.');
        } catch (e) {
          msg.erreur(e.message);
        }
      }),
    }, 'Revenir au texte du modèle');
    const racine = section('bulle', 'Assistant', champModele, nom.racine, prompt.racine, msg.el, h('div', { class: 'ins-actions' }, defaut, sauver));
    // Changer de modèle remet le nom et le texte à ceux du modèle, puis réaffiche la section.
    modele.addEventListener('change', async () => {
      msg.vider();
      modele.disabled = true;
      try {
        await enregistrer('personnalite', { modele: modele.value });
        const neuve = sectionAssistant('Modèle changé : nom et texte remis à ceux du modèle.');
        neuve.open = racine.open;
        racine.replaceWith(neuve);
      } catch (e) {
        modele.disabled = false;
        modele.value = regl.personnalite?.modele || 'aube';
        msg.erreur(e.message);
      }
    });
    return racine;
  }

  // ------------------------------------------------ Assistant des notes : modèles et règles personnelles
  function sectionAssistantNotes() {
    const a = regl.assistant || {};
    const choix = a.modeles?.length ? a.modeles : ['haiku', 'sonnet', 'opus'];
    const msg = messages();
    const liste = (id, libelle, valeur, aide) => {
      const options = choix.includes(valeur) ? choix : [...choix, valeur];
      const select = h('select', { id }, ...options.map((m) => h('option', { value: m, selected: m === valeur }, m)));
      return { select, racine: h('div', { class: 'ins-champ' }, h('label', { for: id }, libelle), select, h('p', { class: 'meta' }, aide)) };
    };
    const modele = liste('reglage-notes-modele', 'Modèle des choix et des paramètres', a.modele || 'haiku', 'Les deux petites étapes de chaque demande. Haiku : rapide et économe.');
    const escalade = liste('reglage-notes-escalade', 'Modèle de la seconde chance', a.modele_escalade || 'sonnet', 'Utilisé quand la première réponse est invalide, incertaine ou ambiguë.');
    const routeur = liste('reglage-notes-routeur', 'Modèle du routeur', a.modele_routeur || 'sonnet', 'Découpe la note en demandes : c’est lui qui décide de tout, mieux vaut un modèle solide.');
    const regles = champZone({
      libelle: 'Règles personnelles',
      valeur: a.regles || '',
      lignes: 10,
      maxlength: a.regles_max || 3000,
      aide: h('p', {}, 'Tes habitudes pour l’assistant des notes : durée d’une activité, temps de trajet, priorités, vocabulaire. Une règle par ligne, relues à chaque note. Ce texte reste sur ta machine.'),
      placeholder: 'Par exemple : « Une séance de lecture dure 1 h 30. » ou « Après les cours, compter 30 minutes de trajet. »',
    });
    const sauver = boutonEnregistrer(msg, () => enregistrer('assistant', {
      modele: modele.select.value, modele_escalade: escalade.select.value, modele_routeur: routeur.select.value, regles: regles.zone.value.trim(),
    }));
    return section('crayon', 'Assistant des notes', modele.racine, escalade.racine, routeur.racine, regles.racine, msg.el, h('div', { class: 'ins-actions' }, sauver));
  }

  // ------------------------------------------------ À propos de toi
  function sectionAPropos() {
    const champ = champAPropos(regl.a_propos || '');
    const msg = messages();
    const sauver = boutonEnregistrer(msg, () => enregistrer('a-propos', { texte: champ.zone.value.trim() }));
    return section('personne', 'À propos de toi', champ.racine, msg.el, h('div', { class: 'ins-actions' }, sauver));
  }

  // ------------------------------------------------ Bilan du matin
  // Bilan rédigé par l'appli : heure, lancement, suivi de l'exécution. → liste d'éléments
  function contenuBilanAppli() {
    const b = regl.bilan || {};
    const msg = messages();
    const actif = h('input', { type: 'checkbox', id: 'reglage-bilan-actif', checked: b.actif !== false });
    const heure = champTexte({ libelle: 'Heure du bilan', type: 'time', valeur: b.heure || '05:00' });
    const sauver = boutonEnregistrer(msg, async () => {
      if (!heure.input.value) {
        msg.erreur('Choisis une heure.');
        return false;
      }
      await enregistrer('bilan', { actif: actif.checked, heure: heure.input.value });
      await lireExecution();
    });

    // Suivi de l'exécution : sondage toutes les 3 s tant que le bilan tourne.
    const statut = h('p', { class: 'ins-suivi-statut' });
    const prochain = h('p', { class: 'meta' });
    const journal = h('pre', { class: 'ins-journal', tabindex: '0', 'aria-label': 'Fin du journal du bilan' });
    const details = h('details', { class: 'replie ins-journal-zone', hidden: true }, h('summary', {}, 'Fin du journal'), journal);
    const lancer = h('button', { type: 'button', class: 'secondaire', onclick: demarrer }, 'Lancer le bilan maintenant');

    function afficherSuivi(ex) {
      if (!ex) return;
      lancer.disabled = !!ex.en_cours;
      if (ex.en_cours) {
        statut.textContent = `Bilan en cours${ex.etape ? ` : ${ETAPES[ex.etape] || ex.etape}` : ''}…`;
      } else if (ex.fin) {
        statut.textContent = ex.code === 0 || ex.code === null
          ? `Dernier bilan terminé à ${heureDe(ex.fin)}.`
          : `Le dernier bilan a échoué (code ${ex.code}). Regarde la fin du journal.`;
      } else {
        statut.textContent = 'Aucun bilan lancé depuis le démarrage du serveur.';
      }
      statut.classList.toggle('erreur', !ex.en_cours && !!ex.fin && ex.code !== 0 && ex.code !== null);
      journal.textContent = ex.journal || '';
      details.hidden = !ex.journal;
      if (ex.prochain) {
        const d = new Date(ex.prochain);
        prochain.textContent = Number.isNaN(d.getTime()) ? '' : `Prochaine exécution : ${quand(isoDate(d))} à ${heureDe(ex.prochain)}.`;
      } else {
        prochain.textContent = regl.bilan?.actif === false ? 'Le bilan automatique est désactivé.' : '';
      }
    }

    async function lireExecution() {
      try {
        const ex = await api.get('/bilan/execution');
        if (!ctx.actif()) return;
        afficherSuivi(ex);
        if (ex.en_cours) planifier();
      } catch {
        if (ctx.actif() && statut.textContent) planifier(); // réseau coupé : on réessaie
      }
    }
    function planifier() {
      clearTimeout(minuteur);
      minuteur = setTimeout(() => {
        if (!ctx.actif()) return;
        if (document.hidden) planifier();
        else lireExecution();
      }, 3000);
    }
    async function demarrer() {
      msg.vider();
      lancer.disabled = true;
      try {
        const r = await api.post('/bilan/lancer');
        afficherSuivi({ en_cours: true, debut: r?.debut, etape: 'preparation' });
        planifier();
      } catch (e) {
        if (e.statut === 409) {
          toast('Le bilan tourne déjà.');
          lireExecution();
        } else {
          lancer.disabled = false;
          msg.erreur(e.message);
        }
      }
    }
    lireExecution();

    return [
      h('label', { class: 'case', for: 'reglage-bilan-actif' }, actif, h('span', {}, 'Lancer le bilan automatiquement chaque matin')),
      heure.racine, msg.el,
      h('div', { class: 'ins-actions' }, sauver),
      h('hr', { class: 'ins-sep' }),
      h('div', { class: 'ins-actions' }, lancer),
      statut, prochain, details,
    ];
  }

  // Bilan lu dans Notion : page trouvée, dernière récupération, erreurs, adresse facultative. → liste d'éléments
  function contenuBilanNotion(rendre) {
    const n = regl.bilan?.notion || {};
    const msg = messages();
    const quandLe = (isoTs) => {
      const d = new Date(isoTs);
      return Number.isNaN(d.getTime()) ? '' : `${quand(isoDate(d))} à ${heureDe(isoTs)}`;
    };
    const adresse = champTexte({
      libelle: 'Adresse de la page Notion', facultatif: true, maxlength: 500, inputmode: 'url',
      valeur: n.page && !n.page.auto ? (n.page.url || regl.bilan?.page_bilans || '') : (regl.bilan?.page_bilans || ''),
      placeholder: 'Laisse vide pour la chercher toute seule',
      aide: h('p', {}, 'La page s’appelle « Mémoire des 7 derniers bilans ». Elle doit être partagée avec l’intégration Notion.'),
    });
    const sauver = boutonEnregistrer(msg, async () => {
      await enregistrer('bilan', { page_bilans: adresse.input.value.trim() || null });
      rendre();
      return false;
    });
    const recuperer = h('button', {
      type: 'button', class: 'secondaire',
      onclick: () => occupe(recuperer, async () => {
        msg.vider();
        try {
          const r = await api.post('/bilans/notion');
          regl = await api.get('/reglages');
          rendre();
          if (r.ok) toast('Bilans récupérés depuis Notion.');
        } catch (e) {
          msg.erreur(e.message);
        }
      }),
    }, 'Récupérer depuis Notion');
    recuperer.disabled = !!n.en_cours;

    return [
      h('p', {}, 'Ton bilan est rédigé par ton automatisation et lu dans Notion, tel quel.'),
      h('p', { class: 'meta' }, 'L’appli le relit toutes les 10 minutes (toutes les 2 minutes entre 6 h et 10 h tant que le texte du podcast manque).'),
      n.page
        ? h('p', {}, 'Page : ', n.page.url ? lienExterne(n.page.url, n.page.titre || 'Page Notion') : (n.page.titre || 'Page Notion'),
            h('span', { class: 'meta' }, n.page.auto ? ' (trouvée automatiquement)' : ' (adresse enregistrée)'))
        : h('p', { class: 'meta' }, n.derniere_synchro ? 'Aucune page trouvée.' : 'Page pas encore cherchée.'),
      n.page?.auto && n.page.autres > 0
        ? h('p', { class: 'meta' }, `${n.page.autres} autre${n.page.autres > 1 ? 's' : ''} page${n.page.autres > 1 ? 's' : ''} du même genre : la plus récemment modifiée est utilisée. Colle une adresse pour en choisir une.`)
        : null,
      n.derniere_synchro
        ? h('p', { class: `ins-suivi-statut${n.ok === false ? ' erreur' : ''}` },
            `${n.ok === false ? 'Dernière récupération en échec' : 'Dernière récupération'} ${quandLe(n.derniere_synchro)}${n.ok !== false ? ` : ${n.nombre} bilan${n.nombre > 1 ? 's' : ''} lu${n.nombre > 1 ? 's' : ''}` : ''}.`)
        : h('p', { class: 'meta' }, 'Rien n’a encore été récupéré.'),
      n.erreurs?.length ? h('ul', { class: 'ins-msg erreur', role: 'alert' }, n.erreurs.map((x) => h('li', {}, x))) : null,
      adresse.racine, msg.el,
      h('div', { class: 'ins-actions' }, sauver, recuperer),
    ];
  }

  // ------------------------------------------------ Bilan du matin : choix de la source
  function sectionBilan() {
    const racine = section('lever', 'Bilan du matin');
    const msgSource = messages();
    async function changerSource(valeur) {
      clearTimeout(minuteur);
      msgSource.vider();
      if (valeur === 'notion') msgSource.info('Récupération depuis Notion…');
      try {
        await enregistrer('bilan', { source: valeur });
      } catch (e) {
        msgSource.erreur(e.message);
      }
      if (ctx.actif()) rendre();
    }
    function rendre() {
      const notion = regl.bilan?.source === 'notion';
      if (groupeAppli) groupeAppli.hidden = notion; // rien n'est effacé : elles reviennent avec « Rédigé par cette appli »
      const choix = (valeur, libelle) => h('label', { class: 'case' },
        h('input', { type: 'radio', name: 'reglage-bilan-source', checked: (notion ? 'notion' : 'appli') === valeur, onchange: () => changerSource(valeur) }),
        h('span', {}, libelle));
      remplir(racine,
        racine.querySelector('summary'),
        choix('appli', 'Rédigé par cette appli'),
        choix('notion', 'Lu dans Notion'),
        msgSource.el,
        h('hr', { class: 'ins-sep' }),
        ...(notion ? contenuBilanNotion(rendre) : contenuBilanAppli()));
    }
    rendre();
    rendreBilan = rendre;
    return racine;
  }

  // ------------------------------------------------ Météo
  // ------------------------------------------------ Voix du podcast (Azure AI Speech)
  function sectionVoix() {
    const zone = h('div');
    const msg = messages();
    const nb = (n) => Number(n || 0).toLocaleString('fr-FR');
    const dateHeure = (iso) => `${quand(isoDate(new Date(iso)))} à ${heureDe(iso)}`;
    function rendre(v) {
      if (!v?.configuree) {
        remplir(zone,
          h('p', {}, h('strong', {}, 'Non configurée.')),
          h('p', { class: 'meta' }, 'Le podcast est alors lu par la voix du téléphone. Pour une voix Azure, la clé (SPEECH_KEY) et la région (SPEECH_REGION) se règlent dans l’environnement du serveur (/etc/mon-matin/env), jamais ici.'));
        return;
      }
      remplir(zone,
        h('p', {}, h('strong', {}, 'Configurée'), ` · région ${v.region}`),
        h('p', { class: 'meta' }, v.derniere
          ? `Dernier audio : ${v.derniere.voix} (bilan du ${v.derniere.date}, ${nb(v.derniere.caracteres)} caractères).`
          : `Aucun audio fabriqué pour l’instant. Voix prévue : ${v.voix_configuree}.`),
        h('p', { class: 'meta' }, `Ce mois-ci : ${nb(v.mois?.caracteres)} caractères sur ${nb(v.mois?.gratuits)} gratuits en voix neurales ; les voix HD peuvent être facturées.`),
        v.derniere_erreur ? h('p', { class: 'meta erreur' }, `Dernière erreur (${dateHeure(v.derniere_erreur.le)}) : ${v.derniere_erreur.message}`) : null,
        v.en_cours ? h('p', { class: 'meta' }, 'Génération en cours…') : null);
    }
    rendre(regl.voix);
    const bouton = h('button', {
      type: 'button', class: 'secondaire',
      onclick: () => occupe(bouton, async () => {
        msg.vider();
        try {
          const avant = regl.voix?.derniere?.genere_le;
          regl.voix = await api.post('/reglages/voix/regenerer', {});
          rendre(regl.voix);
          if (regl.voix.derniere?.genere_le && regl.voix.derniere.genere_le !== avant) msg.ok('Audio du jour régénéré.');
          else msg.erreur(regl.voix.derniere_erreur?.message || 'L’audio n’a pas pu être régénéré.');
        } catch (e) {
          msg.erreur(e.message);
        }
      }),
    }, 'Régénérer l’audio du jour');
    bouton.disabled = !regl.voix?.configuree;
    return section('micro', 'Voix du podcast', zone, msg.el, h('div', { class: 'ins-actions' }, bouton));
  }

  // ------------------------------------------------ Musique de fond du podcast
  function sectionMusique() {
    const msg = messages();
    const statut = h('p');
    const detail = h('p', { class: 'meta', 'aria-live': 'polite' });
    const choix = h('input', { type: 'file', accept: 'audio/mpeg,.mp3', 'aria-label': 'Choisir un fichier MP3' });
    const valeur = h('strong');
    const volume = h('input', { type: 'range', 'aria-label': 'Volume de la musique de fond' });
    const retirer = h('button', { type: 'button', class: 'secondaire' }, 'Retirer la musique');
    const pourcent = () => `${String(volume.value).replace('.', ',')} %`;
    function rendre() {
      const m = regl.musique || {};
      statut.textContent = m.nom ? `Morceau : ${m.nom}` : 'Aucun morceau : le podcast est lu sans musique.';
      Object.assign(volume, { min: String(m.volume_min ?? 0.5), max: String(m.volume_max ?? 10), step: '0.5' });
      volume.value = String(m.volume ?? 2);
      valeur.textContent = pourcent();
      retirer.hidden = !m.nom;
      detail.textContent = m.erreur ? `Dernière erreur : ${m.erreur}` : m.en_cours ? 'La version avec musique se prépare…' : '';
    }
    async function appeler(requete, message) {
      msg.vider();
      try {
        regl.musique = await requete();
        msg.ok(message);
      } catch (e) {
        msg.erreur(e.message);
      }
      rendre();
    }
    choix.addEventListener('change', async () => {
      const f = choix.files?.[0];
      if (!f) return;
      if (f.size > 30 * 1024 * 1024) return msg.erreur('Fichier trop lourd (30 Mo maximum).');
      choix.disabled = true;
      detail.textContent = 'Envoi et préparation du morceau…';
      await appeler(() => api.post(`/reglages/musique?nom=${encodeURIComponent(f.name)}`, f), 'Musique enregistrée.');
      choix.disabled = false;
      choix.value = '';
    });
    volume.addEventListener('input', () => { valeur.textContent = pourcent(); });
    volume.addEventListener('change', () => appeler(() => api.put('/reglages/musique', { volume: Number(volume.value) }), 'Volume enregistré.'));
    retirer.addEventListener('click', async () => {
      if (await confirmer('Le podcast sera lu sans musique.', { titre: 'Retirer la musique ?', ok: 'Retirer' })) {
        await appeler(() => api.del('/reglages/musique'), 'Musique retirée.');
      }
    });
    rendre();
    return section('note', 'Musique de fond',
      h('p', { class: 'meta' }, 'Jouée en boucle sous la voix du podcast. La note de musique du lecteur la coupe ou la remet.'),
      statut, choix,
      h('p', {}, 'Volume : ', valeur), volume,
      h('p', { class: 'meta' }, 'De 1 à 3 % conseillé.'),
      detail, msg.el, h('div', { class: 'ins-actions' }, retirer));
  }

  function sectionMeteo() {
    const ville = champTexte({ libelle: 'Ville', valeur: regl.meteo?.ville || '', placeholder: 'Par exemple : Lyon', maxlength: 80, autocomplete: 'address-level2' });
    const msg = messages();
    const sauver = boutonEnregistrer(msg, async () => {
      const v = ville.input.value.trim();
      if (!v) {
        msg.erreur('Écris le nom d’une ville.');
        return false;
      }
      try {
        await enregistrer('meteo', { ville: v });
      } catch (e) {
        throw e.statut === 404 ? new Error('Ville introuvable. Essaie avec un autre nom.') : e;
      }
      ville.input.value = regl.meteo?.ville || v;
    });
    return section('lieu', 'Ville du bilan', h('p', { class: 'meta' }, 'La météo du bilan rédigé par l’appli est celle de cette ville.'), ville.racine, msg.el, h('div', { class: 'ins-actions' }, sauver));
  }

  // ------------------------------------------------ Météo du jour écrite dans Notion
  function sectionMeteoNotion() {
    const m = regl.meteo_notion || {};
    const msg = messages();
    const zone = h('div');
    const dateHeure = (iso) => `${quand(isoDate(new Date(iso)))} à ${heureDe(iso)}`;
    const actif = h('input', { type: 'checkbox', checked: !!m.actif });
    const ville = champTexte({ libelle: 'Ville', valeur: m.ville || '', placeholder: 'Par exemple : Paris', maxlength: 100 });
    const pays = champTexte({ libelle: 'Pays', valeur: m.pays_nom || '', placeholder: 'Par exemple : France ou FR', maxlength: 100 });
    const heure = champTexte({ libelle: 'Heure du relevé (Paris)', type: 'time', valeur: m.heure || '06:00' });
    const page = champTexte({
      libelle: 'Adresse de la page Notion', facultatif: true, maxlength: 500, inputmode: 'url', valeur: m.page || '',
      placeholder: 'Laisse vide pour la chercher ou la créer',
      aide: h('p', {}, 'La page doit s’appeler « Météo du jour » et être partagée avec l’intégration Notion. Son contenu est remplacé chaque matin.'),
    });
    function rendre(etat) {
      remplir(zone,
        etat.cle_presente
          ? h('p', { class: 'meta' }, 'Clé OpenWeather : présente.')
          : h('p', { class: 'meta' }, 'Clé OpenWeather : absente. Ajoute OPENWEATHER_API_KEY dans l’environnement du serveur (/etc/mon-matin/env), jamais ici.'),
        h('p', { class: 'meta' }, etat.dernier_succes ? `Dernier succès : ${dateHeure(etat.dernier_succes)}.` : 'Pas encore de relevé réussi.'),
        etat.derniere_erreur ? h('p', { class: 'meta erreur' }, `Dernière erreur (${dateHeure(etat.derniere_erreur.le)}) : ${etat.derniere_erreur.message}`) : null,
        etat.page_url ? h('p', {}, lienExterne(etat.page_url, 'Ouvrir la page Notion')) : null);
    }
    rendre(m);
    const sauver = boutonEnregistrer(msg, async () => {
      await enregistrer('meteo-notion', {
        actif: actif.checked, ville: ville.input.value.trim() || null, pays: pays.input.value.trim() || null,
        heure: heure.input.value || undefined, page: page.input.value.trim() || null,
      });
      pays.input.value = regl.meteo_notion.pays_nom || '';
      rendre(regl.meteo_notion);
    });
    const actualiser = h('button', {
      type: 'button', class: 'secondaire',
      onclick: () => occupe(actualiser, async () => {
        msg.vider();
        try {
          regl.meteo_notion = await api.post('/reglages/meteo-notion/actualiser');
          rendre(regl.meteo_notion);
          if (!regl.meteo_notion.derniere_erreur) msg.ok('Page « Météo du jour » mise à jour.');
        } catch (e) {
          msg.erreur(e.message);
        }
      }),
    }, 'Actualiser maintenant');
    return section('meteo', 'Météo',
      h('p', { class: 'meta' }, 'Chaque matin, le serveur écrit la météo dans la page Notion « Météo du jour ».'),
      zone,
      h('label', { class: 'case' }, actif, h('span', {}, 'Relever la météo chaque matin')),
      ville.racine, pays.racine, heure.racine, page.racine, msg.el,
      h('div', { class: 'ins-actions' }, sauver, actualiser));
  }

  // ------------------------------------------------ Too Good To Go
  function sectionTgtg() {
    const t = regl.too_good_to_go || {};
    const lien = champTexte({ libelle: 'Lien', type: 'url', valeur: t.lien || '', placeholder: 'https://…', inputmode: 'url', facultatif: true });
    const libelle = champTexte({ libelle: 'Libellé', valeur: t.libelle || '', placeholder: 'Par exemple : Panier de la boulangerie', maxlength: 80, facultatif: true });
    const msg = messages();
    const sauver = boutonEnregistrer(msg, async () => {
      const l = lien.input.value.trim();
      if (l && !/^https:\/\//i.test(l)) {
        msg.erreur('Le lien doit commencer par https://');
        return false;
      }
      await enregistrer('too-good-to-go', l ? { lien: l, libelle: libelle.input.value.trim() || 'Too Good To Go' } : null);
    });
    return section('panier', 'Too Good To Go',
      h('p', { class: 'meta' }, 'Facultatif : un lien affiché dans ton bilan. Laisse vide pour ne rien afficher.'),
      lien.racine, libelle.racine, msg.el, h('div', { class: 'ins-actions' }, sauver));
  }

  // ------------------------------------------------ Google Agenda
  function sectionGoogle() {
    let etat = google0 || { configure: false, client_email: null, agendas: {}, derniere: null };
    let resultats = null; // résultat du test d'accès, par agenda, après un enregistrement
    let oubli = false; // confirmation de la déconnexion, dans la page
    const zone = h('div');
    const msg = messages();
    const NOMS = { principal: 'Agenda principal', travail: 'Agenda Travail', cours: 'Agenda Cours' };

    const heureSynchro = (iso) => {
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? '' : `${quand(isoDate(d))} à ${heureDe(iso)}`;
    };

    function rendre() {
      const a = etat.agendas || {};
      const cle = champZone({
        libelle: 'Clé du compte de service (JSON)',
        lignes: 6,
        placeholder: etat.client_email ? 'Laisse vide pour garder la clé enregistrée' : '{ "type": "service_account", … }',
        aide: h('p', {}, 'Colle ici le contenu du fichier JSON téléchargé depuis Google Cloud. Il reste sur ton serveur et n’est jamais réaffiché.'),
      });
      const principal = champTexte({ libelle: 'Agenda principal', valeur: a.principal || '', placeholder: 'toi@gmail.com', inputmode: 'email', aide: h('p', {}, 'Ton adresse Gmail : c’est l’agenda des événements, et celui où l’assistant écrit.') });
      const travail = champTexte({ libelle: 'Agenda Travail', valeur: a.travail || '', facultatif: true, aide: h('p', {}, 'Facultatif. « ID de l’agenda », dans ses paramètres Google Agenda (section « Intégrer l’agenda »).') });
      const cours = champTexte({ libelle: 'Agenda Cours', valeur: a.cours || '', facultatif: true, aide: h('p', {}, 'Facultatif. « ID de l’agenda », dans ses paramètres Google Agenda (section « Intégrer l’agenda »).') });

      const enregistrerBtn = h('button', {
        type: 'button',
        onclick: () => occupe(enregistrerBtn, async () => {
          msg.vider();
          const corps = { agendas: { principal: principal.input.value.trim() || null, travail: travail.input.value.trim() || null, cours: cours.input.value.trim() || null } };
          const texte = cle.zone.value.trim();
          if (texte) corps.cle_json = texte;
          try {
            const r = await api.put('/reglages/google', corps);
            resultats = r.resultats || null;
            etat = r;
            rendre();
            toast('Google Agenda enregistré.');
          } catch (e) {
            msg.erreur(e.message);
          }
        }),
      }, 'Enregistrer');
      const synchro = h('button', {
        type: 'button', class: 'secondaire', disabled: !etat.configure,
        onclick: () => occupe(synchro, async () => {
          msg.vider();
          try {
            etat = await api.post('/reglages/google/synchroniser');
            resultats = null;
            rendre();
            toast('Google Agenda est synchronisé.');
          } catch (e) {
            msg.erreur(e.message);
          }
        }),
      }, 'Synchroniser');
      const deconnecter = etat.client_email ? h('button', { type: 'button', class: 'secondaire', onclick: () => { oubli = true; rendre(); } }, 'Déconnecter') : null;

      const confirmation = oubli ? h('div', { class: 'ins-msg info', role: 'alert' },
        h('p', {}, 'Oublier la clé et retirer d’ici les événements venus de Google ? Tes agendas Google ne sont pas touchés.'),
        h('div', { class: 'ins-actions' },
          h('button', {
            type: 'button', class: 'danger',
            onclick: async (ev) => {
              await occupe(ev.currentTarget, async () => {
                try {
                  etat = await api.del('/reglages/google');
                  resultats = null;
                  oubli = false;
                  rendre();
                  toast('Google Agenda est déconnecté.');
                } catch (e) {
                  msg.erreur(e.message);
                }
              });
            },
          }, 'Oui, déconnecter'),
          h('button', { type: 'button', class: 'secondaire', onclick: () => { oubli = false; rendre(); } }, 'Annuler'))) : null;

      const statut = etat.configure
        ? h('span', { class: 'etiquette ok' }, 'Connecté')
        : h('span', { class: 'etiquette' }, etat.client_email ? 'Clé enregistrée, agenda principal à indiquer' : 'Pas connecté');
      const d = etat.derniere;
      const suivi = d ? h('p', { class: d.ok ? 'meta' : 'ins-msg erreur' },
        d.ok ? `Dernière synchro ${heureSynchro(d.le)} : ${d.nombre} événement${d.nombre > 1 ? 's' : ''}.` : `La dernière synchro ${heureSynchro(d.le)} a rencontré des erreurs :`) : null;
      const erreurs = d && d.erreurs?.length ? h('ul', { class: 'meta' }, ...d.erreurs.map((e) => h('li', {}, e))) : null;
      const verifs = resultats ? h('ul', {}, ...Object.entries(resultats).map(([nom, r]) => h('li', { class: r.ok ? 'meta' : 'ins-msg erreur' },
        `${NOMS[nom] || nom} : ${r.ok ? 'accès vérifié' : r.erreur}`))) : null;
      const adresse = etat.client_email ? h('div', { class: 'ins-champ' },
        h('p', {}, h('strong', {}, 'Adresse du compte de service')),
        copiable(etat.client_email),
        h('p', { class: 'meta' }, 'Partage ton agenda avec cette adresse, avec le droit « Apporter des modifications aux événements » (Google Agenda, paramètres de l’agenda, « Partager avec des personnes »).')) : null;

      const aide = h('details', { class: 'replie' }, h('summary', {}, 'Comment obtenir la clé'),
        h('ol', {},
          h('li', {}, 'Ouvre console.cloud.google.com et crée un nouveau projet.'),
          h('li', {}, 'Dans « API et services », active « Google Calendar API ».'),
          h('li', {}, 'Va dans « IAM et administration », puis « Comptes de service », et crée un compte de service (aucun rôle n’est nécessaire).'),
          h('li', {}, 'Ouvre ce compte, onglet « Clés » : « Ajouter une clé », type JSON. Un fichier est téléchargé.'),
          h('li', {}, 'Ouvre ce fichier, copie tout son contenu et colle-le dans le champ ci-dessus, puis enregistre.'),
          h('li', {}, 'Partage ton agenda avec l’adresse du compte de service qui s’affiche (droit « Apporter des modifications aux événements »).')));

      remplir(zone,
        h('p', {}, statut), suivi, erreurs, verifs, adresse,
        cle.racine, principal.racine, travail.racine, cours.racine,
        h('div', { class: 'ins-actions' }, enregistrerBtn, synchro, deconnecter),
        confirmation, aide);
    }
    rendre();
    return section('journee', 'Google Agenda',
      h('p', { class: 'meta' }, 'Lit tes agendas Google et y écrit (l’assistant ajoute, déplace et supprime tes événements). Sans écran de connexion : un compte de service auquel tu partages ton agenda.'),
      zone, msg.el);
  }

  // ------------------------------------------------ Calendriers iCal (cours, travail, événements)
  function sectionCalendriers() {
    let etat = ics0 || { flux: [] };
    const zone = h('div');
    const msg = messages();
    const TYPES = { cours: 'Cours', travail: 'Travail', evenement: 'Événements' };
    const heureLue = (iso) => {
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? '' : `${quand(isoDate(d))} à ${heureDe(iso)}`;
    };

    function ligne(f) {
      const d = f.derniere;
      const suivi = !d ? 'pas encore lu'
        : d.ok ? `${d.nombre} événement${d.nombre > 1 ? 's' : ''}, lu ${heureLue(d.le)}`
          : `erreur ${heureLue(d.le)} : ${d.erreur}`;
      const retirer = f.source === 'env'
        ? h('span', { class: 'meta' }, 'réglé sur le serveur')
        : h('button', {
          type: 'button', class: 'secondaire petit', 'aria-label': `Retirer le calendrier ${f.nom}`,
          onclick: async (ev) => {
            if (!(await confirmer(`Retirer « ${f.nom} » ? Ses événements disparaissent de l’appli ; le calendrier lui-même n’est pas touché.`, { titre: 'Retirer le calendrier', ok: 'Retirer' }))) return;
            await occupe(ev.currentTarget, async () => {
              msg.vider();
              try {
                etat = await api.del(`/reglages/ics/${f.id}`);
                rendre();
                toast('Calendrier retiré.');
              } catch (e) {
                msg.erreur(e.message);
              }
            });
          },
        }, 'Retirer');
      return h('li', {},
        h('span', { class: 'ins-page-titre' }, f.nom, ' ', h('span', { class: 'etiquette' }, TYPES[f.genre] || f.genre)),
        retirer,
        h('span', { class: d && !d.ok ? 'ins-flux-suivi erreur' : 'ins-flux-suivi meta' }, [f.hote, suivi].filter(Boolean).join(' · ')));
    }

    function formulaire() {
      const nom = champTexte({ libelle: 'Nom', placeholder: 'Mes cours', maxlength: 60, facultatif: true });
      const url = champTexte({
        libelle: 'Adresse du calendrier', type: 'url', placeholder: 'https://… ou webcal://…', inputmode: 'url',
        aide: h('p', {}, 'HyperPlanning (école) : Emploi du temps, bouton « iCal », puis « Copier l’adresse ». Google Agenda : paramètres de l’agenda, « Adresse secrète au format iCal ». Cette adresse contient ton identifiant : ne la partage pas. Elle reste sur ton serveur et n’est jamais réaffichée.'),
      });
      const genre = h('select', { id: 'ics-genre' },
        h('option', { value: 'cours' }, 'Mes cours (matière et salle)'),
        h('option', { value: 'travail' }, 'Mon planning de travail'),
        h('option', { value: 'evenement' }, 'Des événements'));
      const ajouter = h('button', {
        type: 'button',
        onclick: () => occupe(ajouter, async () => {
          msg.vider();
          try {
            const r = await api.post('/reglages/ics', { nom: nom.input.value.trim() || undefined, url: url.input.value.trim(), genre: genre.value });
            etat = r;
            rendre();
            toast(`Calendrier ajouté : ${r.ajoute.nombre} événement${r.ajoute.nombre > 1 ? 's' : ''} lu${r.ajoute.nombre > 1 ? 's' : ''}.`);
          } catch (e) {
            msg.erreur(e.message);
          }
        }),
      }, 'Ajouter');
      return [
        url.racine, nom.racine,
        h('div', { class: 'ins-champ' }, h('label', { for: 'ics-genre' }, 'Ce calendrier contient'), genre),
        h('div', { class: 'ins-actions' }, ajouter)];
    }

    function rendre() {
      const actualiser = h('button', {
        type: 'button', class: 'secondaire', disabled: !etat.flux.length,
        onclick: () => occupe(actualiser, async () => {
          msg.vider();
          try {
            etat = await api.post('/reglages/ics/actualiser', {});
            rendre();
            toast('Calendriers relus.');
          } catch (e) {
            msg.erreur(e.message);
          }
        }),
      }, 'Relire maintenant');
      remplir(zone,
        etat.flux.length ? h('ul', { class: 'ins-pages' }, ...etat.flux.map(ligne)) : h('p', { class: 'meta' }, 'Aucun calendrier ajouté.'),
        etat.flux.length ? h('div', { class: 'ins-actions' }, actualiser) : null,
        h('h4', { class: 'ins-sous-titre' }, 'Ajouter un calendrier'),
        ...formulaire());
    }
    rendre();
    return section('journee', 'Calendriers iCal',
      h('p', { class: 'meta' }, 'Branche l’emploi du temps de ton école ou de ton travail s’il propose une adresse iCal. Les cours y sont lus avec leur matière et leur salle. Ordre de confiance — cours : Google Agenda, puis ces calendriers, puis tes horaires habituels ; travail : Google Agenda, puis ces calendriers, puis la page Notion « Emploi du temps ». Relus toutes les 15 minutes.'),
      zone, msg.el);
  }

  // ------------------------------------------------ Mise à jour
  function sectionMaj() {
    const MAX_ATTENTE_MS = 3 * 60 * 1000;
    const explication = h('p', { class: 'meta' });
    const statut = h('p', { class: 'ins-suivi-statut' });
    const detail = h('p', { class: 'meta' });
    const msg = messages();
    const journal = h('pre', { class: 'ins-journal', tabindex: '0', 'aria-label': 'Journal de la mise à jour' });
    const details = h('details', { class: 'replie ins-journal-zone', hidden: true }, h('summary', {}, 'Journal'), journal);
    const bouton = h('button', { type: 'button', class: 'secondaire', onclick: demarrer }, 'Mise à jour');
    let attente = null; // début du suivi d'une mise à jour lancée ou en cours
    let lecture = null;

    function dateHeure(iso) {
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? '' : `${quand(isoDate(d))} à ${heureDe(iso)}`;
    }

    function afficher(m) {
      explication.textContent = m.mode === 'serveur'
        ? 'Récupère la dernière version sur GitHub, lance les tests, sauvegarde la base puis redémarre. Si un test échoue, rien ne change.'
        : m.mode === 'local'
          ? 'Récupère la dernière version (git pull). Relance ensuite npm start.'
          : (m.message || '');
      const enCours = m.etat === 'en_cours';
      bouton.disabled = enCours || m.mode === 'indisponible';
      const versions = m.version_avant ? (m.version_apres && m.version_apres !== m.version_avant ? ` (${m.version_avant} → ${m.version_apres})` : ` (${m.version_avant})`) : '';
      let texte = '';
      if (enCours) texte = 'Mise à jour en cours…';
      else if (m.etat === 'ok') texte = `Dernière mise à jour réussie ${dateHeure(m.fin)}${versions}.`;
      else if (m.etat === 'deja_a_jour') texte = `Déjà à jour, vérifié ${dateHeure(m.fin)}${versions}.`;
      else if (m.etat === 'echec') texte = `La dernière mise à jour a échoué${m.fin ? ` ${dateHeure(m.fin)}` : ''}. Rien n’a changé : regarde le journal.`;
      statut.textContent = texte;
      statut.classList.toggle('erreur', m.etat === 'echec');
      detail.textContent = m.mode !== 'indisponible' && !enCours && m.etat === 'ok' && m.message ? m.message : '';
      journal.textContent = m.journal || '';
      details.hidden = !m.journal;
    }

    async function lire() {
      let m;
      try {
        m = await api.get('/maj');
      } catch {
        // L'appli redémarre pendant une mise à jour : on ignore les erreurs et on réessaie (3 min au plus).
        if (ctx.actif() && attente && Date.now() - attente < MAX_ATTENTE_MS) planifier();
        return;
      }
      if (!ctx.actif()) return;
      afficher(m);
      if (m.etat === 'en_cours') {
        if (!attente) attente = Date.now();
        if (Date.now() - attente < MAX_ATTENTE_MS) planifier();
        return;
      }
      const suivait = !!attente;
      attente = null;
      if (suivait && m.etat === 'ok' && m.mode === 'serveur') location.reload(); // nouvelle interface
    }
    function planifier() {
      clearTimeout(lecture);
      lecture = setTimeout(() => {
        if (!ctx.actif()) return;
        if (document.hidden) planifier();
        else lire();
      }, 3000);
    }
    async function demarrer() {
      msg.vider();
      bouton.disabled = true;
      try {
        await api.post('/maj');
        attente = Date.now();
        statut.textContent = 'Mise à jour en cours…';
        statut.classList.remove('erreur');
        planifier();
      } catch (e) {
        if (e.statut === 409) {
          toast('Une mise à jour est déjà en cours.');
          attente = Date.now();
          lire();
        } else {
          bouton.disabled = false;
          msg.erreur(e.message);
        }
      }
    }
    minuteurs.push(() => clearTimeout(lecture));
    lire();

    return section(iconeImage('maj.png', 16), 'Mise à jour', explication, statut, detail, msg.el, h('div', { class: 'ins-actions' }, bouton), details);
  }

  groupeAppli = h('div', { class: 'ins-groupe' }, sectionAssistant(), sectionAssistantNotes(), sectionAPropos(), sectionMeteo(), sectionTgtg());
  groupeAppli.hidden = regl.bilan?.source === 'notion';
  remplir(ctx.racine, h('div', { class: 'ins-reglages' },
    sectionNotion(), sectionClaude(), sectionBilan(), sectionMeteoNotion(), sectionNotifications(section), sectionVoix(), sectionMusique(), groupeAppli, sectionGoogle(), sectionCalendriers(), sectionMaj()));
  ctx.titre('Réglages');

  return {
    quitter() {
      clearTimeout(minuteur);
      for (const arreter of minuteurs) arreter();
    },
  };
}
