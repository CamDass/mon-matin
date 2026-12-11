// Écran d'arrivée : 3 étapes (Notion, Claude, À propos de toi), puis « C'est parti ».
import { h, remplir, icone, toast } from '../ui.js';
import { api } from '../api.js';
import { formulaireNotion, listePages, panneauClaude, champAPropos, messages, occupe } from './installation-commun.js';

export async function afficher(ctx) {
  const inst = await api.get('/installation');
  if (!ctx.actif()) return null;

  let etape = 1; // 1 à 3, puis 4 = fin
  let pages = inst.notion?.pages || null;
  const resume = { notion: !!inst.notion?.configure, claude: !!inst.claude?.connecte, aPropos: !!inst.a_propos?.rempli, source: inst.bilan_source || 'appli' };
  let modifierNotion = false;
  let texteAPropos = '';

  // Source « notion » : le bilan est rédigé ailleurs et lu tel quel, « À propos de toi » ne servirait à rien (étape sautée).
  const bilanNotion = () => resume.source === 'notion';
  const nombreEtapes = () => (bilanNotion() ? 2 : 3);

  const aller = (n) => {
    etape = n;
    rendre();
  };
  const retour = () => aller(etape === 4 && bilanNotion() ? 2 : etape - 1);

  function indicateur() {
    const total = nombreEtapes();
    const n = Math.min(etape, total);
    return h('div', { class: 'ins-indicateur' },
      h('p', { class: 'ins-etape' }, `Étape ${n}/${total}`),
      h('ol', { class: 'ins-points', 'aria-hidden': 'true' },
        Array.from({ length: total }, (_, k) => k + 1).map((i) => h('li', { class: i < n || etape === 4 ? 'fait' : i === n ? 'actuel' : '' }))));
  }

  function cadre(titre, ...contenu) {
    return h('div', { class: 'ins' },
      h('div', { class: 'ins-haut' },
        etape > 1
          ? h('button', { type: 'button', class: 'btn-retour', onclick: retour }, icone('retour', 20), 'Retour')
          : h('span'),
        indicateur()),
      h('h1', { class: 'ins-titre', id: 'ins-titre', tabindex: '-1' }, titre),
      ...contenu);
  }

  // ------------------------------------------------ Étape 1 : Notion
  function etape1() {
    const connecte = resume.notion && !modifierNotion;
    const corps = connecte
      ? [
          h('div', { class: 'ins-etat ok' },
            h('p', {}, h('span', { class: 'etiquette ok' }, 'Connecté'), ' Notion est relié à l’appli.'),
            listePages(pages)),
          h('div', { class: 'ins-actions' },
            h('button', { type: 'button', onclick: () => aller(2) }, 'Continuer'),
            h('button', { type: 'button', class: 'secondaire', onclick: () => { modifierNotion = true; rendre(); } }, 'Changer le jeton')),
        ]
      : [
          formulaireNotion({
            onSucces: (p, erreurs, source) => {
              pages = p;
              resume.notion = true;
              if (source) resume.source = source;
              modifierNotion = false;
              rendre();
              if (erreurs?.length) toast(erreurs.join(' '));
            },
          }),
          h('div', { class: 'ins-actions' }, h('button', { type: 'button', class: 'secondaire', onclick: () => aller(2) }, 'Plus tard')),
        ];
    return cadre('Relie ton Notion',
      h('p', { class: 'ins-intro' }, 'Tes objectifs, ton emploi du temps et la mémoire de l’assistant vivent dans des pages Notion. Colle ici le jeton de ton intégration, l’appli retrouve ou crée les pages.'),
      ...corps);
  }

  // ------------------------------------------------ Étape 2 : Claude
  function etape2() {
    const pied = h('div');
    const suite = () => aller(bilanNotion() ? 4 : 3); // source Notion : pas d'étape « À propos de toi »
    const majPied = () => remplir(pied,
      resume.claude ? null : h('div', { class: 'bandeau attention', role: 'status' },
        h('strong', {}, bilanNotion() ? 'Sans Claude, l’assistant des notes ne marche pas' : 'Sans Claude, pas de bilan du matin'),
        'Tu peux continuer et le connecter plus tard dans Réglages.'),
      h('div', { class: 'ins-actions' },
        h('button', { type: 'button', class: resume.claude ? '' : 'secondaire', onclick: suite }, resume.claude ? 'Continuer' : 'Plus tard')));
    majPied();
    const panneau = panneauClaude({ onChange: (e) => { resume.claude = !!e.connecte; majPied(); } });
    return cadre('Connecte Claude',
      h('p', { class: 'ins-intro' }, bilanNotion()
        ? 'Claude sert à l’assistant qui traite tes notes. Ton bilan du matin, lui, est lu dans Notion. Ton abonnement Claude suffit, pas besoin de clé d’API.'
        : 'C’est Claude qui rédige ton bilan chaque matin. Ton abonnement Claude suffit, pas besoin de clé d’API.'),
      panneau, pied);
  }

  // ------------------------------------------------ Étape 3 : À propos de toi
  function etape3() {
    const champ = champAPropos(texteAPropos);
    const msg = messages();
    const enregistrer = h('button', {
      type: 'button',
      onclick: () => occupe(enregistrer, async () => {
        msg.vider();
        const texte = champ.zone.value.trim();
        texteAPropos = champ.zone.value;
        if (!texte) return msg.erreur('Écris quelques lignes, ou choisis « Passer ».');
        try {
          await api.put('/reglages/a-propos', { texte });
          resume.aPropos = true;
          aller(4);
        } catch (e) {
          msg.erreur(e.message);
        }
      }),
    }, 'Enregistrer');
    return cadre('Parle-moi de toi',
      h('p', { class: 'ins-intro' }, 'Quelques lignes suffisent. Ça aide l’assistant à écrire un bilan qui te ressemble.'),
      champ.racine, msg.el,
      h('div', { class: 'ins-actions' },
        h('button', { type: 'button', class: 'secondaire', onclick: () => { texteAPropos = champ.zone.value; aller(4); } }, 'Passer'),
        enregistrer));
  }

  // ------------------------------------------------ Fin
  function fin() {
    const ligne = (ok, texteOk, texteAFaire) => h('li', { class: ok ? 'ok' : 'a-faire' },
      h('span', { class: `etiquette ${ok ? 'ok' : 'neutre'}` }, ok ? 'Fait' : 'Plus tard'), texteOk && ok ? texteOk : texteAFaire);
    const bouton = h('button', {
      type: 'button',
      onclick: () => occupe(bouton, async () => {
        try {
          await api.post('/installation/terminer');
          location.hash = '#/';
        } catch (e) {
          toast(e.message, { type: 'erreur' });
        }
      }),
    }, 'C’est parti');
    return cadre('Tout est prêt',
      h('ul', { class: 'ins-recap' },
        ligne(resume.notion, 'Notion est connecté.', 'Notion : à relier dans Réglages.'),
        bilanNotion() ? ligne(true, 'Bilans trouvés dans Notion : ils sont lus tels quels.', '') : null,
        ligne(resume.claude, 'Claude est connecté.', bilanNotion()
          ? 'Claude : à connecter dans Réglages, sans lui l’assistant des notes ne marche pas.'
          : 'Claude : à connecter dans Réglages, sans lui il n’y aura pas de bilan.'),
        bilanNotion() ? null : ligne(resume.aPropos, 'Ton texte « À propos de toi » est enregistré.', 'À propos de toi : à écrire dans Réglages.')),
      h('div', { class: 'ins-actions' }, bouton));
  }

  function rendre() {
    if (!ctx.actif()) return;
    const vue = etape === 1 ? etape1() : etape === 2 ? etape2() : etape === 3 ? etape3() : fin();
    remplir(ctx.racine, vue);
    ctx.titre(['', 'Relie ton Notion', 'Connecte Claude', 'Parle-moi de toi', 'Tout est prêt'][etape]);
    window.scrollTo(0, 0);
    document.getElementById('ins-titre')?.focus({ preventScroll: true });
  }

  // Si les infos de l'étape 3 existent déjà, on les précharge (sans bloquer l'affichage).
  if (inst.a_propos?.rempli) {
    api.get('/reglages').then((r) => {
      if (typeof r?.a_propos === 'string' && !texteAPropos) texteAPropos = r.a_propos;
    }).catch(() => {});
  }

  rendre();
  return {};
}
