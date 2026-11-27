// Données de démonstration FICTIVES, relatives à aujourd'hui (voir docs/API.md, bas de page).
// Usage : npm run seed   (refuse de tourner si MONMATIN_DATA pointe hors de ./data, sauf --force)
process.env.TZ = 'Europe/Paris';

const path = await import('node:path');
const fs = await import('node:fs');
const { lireConfig, RACINE } = await import('./src/config.js');
const { ouvrirBase, viderBase, ecrireParametre, nouvelId, transaction } = await import('./src/db.js');
const D = await import('./src/dates.js');
const { calculerJours, COURS_DEFAUT } = await import('./src/planning.js');
const { creerProjet, creerTache, creerIdee } = await import('./src/modeles.js');
const { ingererBilan, compterMots, marquerLu } = await import('./src/bilans.js');

const config = lireConfig();
const force = process.argv.includes('--force');
const dossierDev = path.join(RACINE, 'data');
const relatif = path.relative(dossierDev, config.dossierDonnees);
const dansData = relatif === '' || (!relatif.startsWith('..') && !path.isAbsolute(relatif));
if (!dansData && !force) {
  console.error(`Refus : MONMATIN_DATA (${config.dossierDonnees}) est hors de ${dossierDev}.`);
  console.error('Le seed vide la base. Relancer avec --force pour confirmer.');
  process.exit(1);
}

const maintenant = new Date();
const auj = D.dateLocale(maintenant);
const j = (n) => D.ajouterJours(auj, n);
const horo = (n, h) => D.iso(D.instantLocal(j(n), h));
const db = ouvrirBase(config.dossierDonnees);

// ------------------------------------------------------------ Remise à zéro
viderBase(db);
const dossierBilans = path.join(config.dossierDonnees, 'bilans');
fs.mkdirSync(dossierBilans, { recursive: true });
fs.mkdirSync(path.join(config.dossierDonnees, 'audio'), { recursive: true });
for (const f of fs.readdirSync(dossierBilans)) {
  if (/^\d{4}-\d{2}-\d{2}\.json$/.test(f)) fs.rmSync(path.join(dossierBilans, f));
}

// ------------------------------------------------------------ Planning
const MODELES_TRAVAIL = [
  [{ debut: '09:30', fin: '12:30' }],
  [{ debut: '08:00', fin: '12:00' }, { debut: '18:30', fin: '21:30' }],
  null, // repos
  [{ debut: '09:00', fin: '12:00' }],
  [{ debut: '19:00', fin: '22:00' }],
  [{ debut: '09:30', fin: '12:30' }],
  [{ debut: '10:00', fin: '13:00' }],
];

transaction(db, () => {
  ecrireParametre(db, 'cours', COURS_DEFAUT);
  ecrireParametre(db, 'travail_a_jour_jusqu_au', j(1));
  const ins = db.prepare('INSERT INTO travail_plages (date, debut, fin, libelle) VALUES (?, ?, ?, ?)');
  MODELES_TRAVAIL.forEach((plages, i) => {
    const date = j(i);
    if (!plages) {
      db.prepare('INSERT INTO travail_repos (date) VALUES (?)').run(date);
      return;
    }
    // Pas de travail le matin un jour de cours dès le matin : on le décale en soirée.
    const cours = COURS_DEFAUT[D.JOURS[D.jourSemaine(date)]] ?? [];
    const coursMatin = cours.some((c) => c.debut < '13:00');
    for (const p of plages) {
      const plage = coursMatin && p.debut < '18:00' ? { debut: '18:45', fin: '21:45' } : p;
      ins.run(date, plage.debut, plage.fin, 'Travail');
    }
  });

  const evt = db.prepare(`INSERT INTO evenements (id, titre, date, debut, fin, toute_journee, lieu, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'manuel')`);
  evt.run(nouvelId('evt'), 'Rendez-vous chez le dentiste (exemple)', j(0), '19:00', '20:00', 0, 'Cabinet fictif, Lille');
  evt.run(nouvelId('evt'), "Anniversaire d'un ami (exemple)", j(3), null, null, 1, null);

  db.prepare('INSERT INTO vacances (id, debut, fin, libelle) VALUES (?, ?, ?, ?)')
    .run(nouvelId('vac'), j(22), j(37), "Vacances de fin d'année (exemple)");
});

// ------------------------------------------------------------ Projets, tâches, idées
transaction(db, () => {
  const portfolio = creerProjet(db, {
    titre: 'Portfolio (exemple)', priorite: 'critique', statut: 'en_cours', echeance: j(9),
    description: 'Site personnel de démonstration : maquette, pages, mise en ligne.',
    prochaine_action: 'Rédiger la page « À propos »', cree_le: horo(-20, '20:10'),
  });
  creerTache(db, { titre: 'Maquette', priorite: 'important', projet_id: portfolio.id, fait: true, fait_le: horo(-12, '21:00'), cree_le: horo(-20, '20:12') });
  creerTache(db, { titre: 'Page projets', priorite: 'important', projet_id: portfolio.id, fait: true, fait_le: horo(-3, '19:40'), cree_le: horo(-20, '20:13') });
  creerTache(db, { titre: 'Page « À propos »', priorite: 'critique', projet_id: portfolio.id, echeance: j(5), duree_min: 45, cree_le: horo(-20, '20:14') });
  creerTache(db, { titre: 'Formulaire de contact', priorite: 'important', projet_id: portfolio.id, cree_le: horo(-20, '20:15') });
  creerTache(db, { titre: 'Mise en ligne', priorite: 'important', projet_id: portfolio.id, echeance: j(9), cree_le: horo(-20, '20:16') });

  creerProjet(db, {
    titre: 'Site pour un proche (exemple)', priorite: 'important', statut: 'a_demarrer',
    prochaine_action: 'Lister le besoin en 15 minutes', cree_le: horo(-6, '18:30'),
  });
  creerProjet(db, {
    titre: 'Révisions de fin de semestre (exemple)', priorite: 'important', statut: 'en_cours', echeance: j(20),
    prochaine_action: 'Relire les fiches du premier chapitre', avancement_manuel: 25, cree_le: horo(-10, '17:00'),
  });

  creerTache(db, { titre: 'Chercher un chargeur', priorite: 'critique', echeance: j(0), duree_min: 5, cree_le: horo(-1, '22:05') });
  creerTache(db, { titre: "Appeler l'administration (exemple)", priorite: 'important', echeance: j(2), duree_min: 20, note: 'Avoir le numéro de dossier (fictif) sous la main.', origine: 'notion', cree_le: horo(-5, '12:00') });
  creerTache(db, { titre: 'Lettre de motivation (exemple)', priorite: 'important', echeance: j(6), origine: 'notion', cree_le: horo(-24, '09:00') });
  creerTache(db, { titre: 'Ranger la chambre', priorite: 'rappel', origine: 'notion', cree_le: horo(-8, '10:00') });
  creerTache(db, { titre: 'Racheter du café', priorite: 'rappel', fait: true, fait_le: horo(-1, '18:50'), cree_le: horo(-2, '08:00') });

  creerIdee(db, { texte: 'Faire une version sombre du portfolio', tags: ['portfolio', 'design'], cree_le: horo(-4, '23:10') });
  creerIdee(db, { texte: "Tester un widget Scriptable pour l'écran verrouillé", tags: ['widget'], cree_le: horo(-2, '13:20') });
  creerIdee(db, { texte: 'Préparer un carnet de recettes rapides pour la semaine', tags: ['cuisine'], cree_le: horo(-15, '19:00'), archivee: true });
});

// ------------------------------------------------------------ Bilans
const { jours } = calculerJours(db, j(-1), 3); // hier, aujourd'hui, demain

/** JourPlanning de l'API → format agents (agents/schemas/commun.schema.json#jourPlanning). */
function jourAgent(jp) {
  return {
    date: jp.date,
    vacances: jp.vacances,
    cours: jp.cours,
    travail_statut: jp.travail_statut,
    travail: jp.travail,
    agenda: jp.evenements.filter((e) => !e.toute_journee && e.debut)
      .map((e) => ({ debut: e.debut, fin: e.fin ?? e.debut, libelle: e.titre })),
    creneaux_libres: jp.creneaux_libres,
    charge: jp.charge,
  };
}

/** « travail de neuf heures trente à douze heures trente, puis cours de quatorze heures à dix-huit heures » */
function journeeEnLettres(jp) {
  const blocs = [
    ...jp.cours.map((p) => ({ ...p, nom: 'cours' })),
    ...jp.travail.map((p) => ({ ...p, nom: 'travail' })),
  ].sort((a, b) => a.debut.localeCompare(b.debut));
  const phrase = blocs.map((b) => `${b.nom} de ${D.heureEnLettres(b.debut)} à ${D.heureEnLettres(b.fin)}`).join(', puis ');
  if (jp.travail_statut === 'inconnu') return `${phrase || 'pas de cours'} ; ton travail n'est pas encore connu`;
  if (!blocs.length) return 'ni cours ni travail';
  return jp.travail_statut === 'repos' ? `${phrase}, et repos côté travail` : phrase;
}

function journeeCourte(jp) {
  const blocs = [
    ...jp.cours.map((p) => ({ ...p, nom: 'cours' })),
    ...jp.travail.map((p) => ({ ...p, nom: 'travail' })),
  ].sort((a, b) => a.debut.localeCompare(b.debut));
  const t = blocs.map((b) => `${b.nom} ${D.libelleHeure(b.debut).replace(/ /g, '')}-${D.libelleHeure(b.fin).replace(/ /g, '')}`).join(', ');
  if (jp.travail_statut === 'inconnu') return `${t || 'pas de cours'}, travail inconnu`;
  return t || 'ni cours ni travail';
}

const SOURCE_METEO = [{ titre: 'Météo-France, Lille (exemple)', url: 'https://meteofrance.com/' }];

function actualites(date) {
  const src = (slug) => [{ titre: 'Source fictive (exemple)', url: `https://example.org/actu/${slug}` }];
  return {
    monde: [
      {
        titre: 'Sommet imaginaire sur la gestion de l\'eau (exemple)',
        resume: 'Une trentaine de pays fictifs s\'accordent sur un partage des données de sécheresse. Texte inventé pour la démonstration.',
        contexte: 'Suite d\'une négociation commencée au printemps dans ce même scénario fictif.',
        verifie: false,
        rappel_memoire: { date: D.ajouterJours(date, -4), il_y_a_jours: 4 },
        sources: src('sommet-eau'),
      },
      {
        titre: 'Élections dans un pays fictif (exemple)',
        resume: 'Le dépouillement se poursuit, résultats attendus en fin de semaine. Donnée inventée.',
        verifie: false,
        sources: src('elections-fictives'),
      },
    ],
    france: [
      {
        titre: 'Nouvelle ligne de bus régionale annoncée (exemple)',
        resume: 'Une liaison fictive entre deux villes du Nord ouvrirait au printemps. Information de démonstration.',
        contexte: 'Projet évoqué à plusieurs reprises dans ce scénario fictif.',
        verifie: false,
        sources: src('ligne-bus'),
      },
      {
        titre: 'Calendrier des examens publié (exemple)',
        resume: 'Les dates de la session de janvier sont en ligne sur un site imaginaire.',
        verifie: false,
        sources: src('calendrier-examens'),
      },
    ],
    informatique: [
      {
        titre: 'Un langage fictif sort sa version 2.0 (exemple)',
        resume: 'Meilleure gestion des erreurs et compilation plus rapide, selon un communiqué inventé.',
        verifie: false,
        rappel_memoire: { date: D.ajouterJours(date, -9), il_y_a_jours: 9 },
        sources: src('langage-fictif-2'),
      },
      {
        titre: 'Faille corrigée dans un navigateur imaginaire (exemple)',
        resume: 'Mise à jour conseillée ; aucune exploitation connue dans ce scénario fictif.',
        verifie: false,
        sources: src('faille-navigateur'),
      },
    ],
  };
}

function bilanDuJour(date, jp, jpDemain, { genereA, avecValidations }) {
  const dColis = D.ajouterJours(date, 2);
  const dRdv = D.ajouterJours(date, 4);
  const dFacture = D.ajouterJours(date, 5);
  const dConcert = D.ajouterJours(date, 8);
  const aJour = j(1);
  const capture = aJour <= D.ajouterJours(date, 1)
    ? { demandee: true, message: `Ton planning de travail s'arrête ${aJour === D.ajouterJours(date, 1) ? 'demain' : 'le'} ${D.libelleDate(aJour)}. Envoie ta capture dans la conversation, ou dépose-la dans la page Notion Emploi du temps.` }
    : { demandee: false };
  const libre = jp.creneaux_libres.filter((c) => D.enMinutes(c.fin) - D.enMinutes(c.debut) >= 30);
  const creneauSoir = libre.find((c) => c.debut >= '18:00' && D.enMinutes(c.fin) - D.enMinutes(c.debut) >= 45)
    ?? libre.find((c) => D.enMinutes(c.fin) - D.enMinutes(c.debut) >= 45);
  const creneauMidi = libre.find((c) => c.debut >= '11:00' && c.debut < '15:00') ?? libre[0];

  const rappels = avecValidations
    ? [
      { id: `rappel-colis-${dColis.replace(/-/g, '')}`, texte: `Colis attendu ${D.libelleDate(dColis)} (point relais).`, date: dColis, lie_a: 'date-colis', a_valider: true, question: 'Garder ce rappel ?', notification: { envoyee: false, canal: 'aucun' } },
      { id: `rappel-rdv-${dRdv.replace(/-/g, '')}`, texte: `Rendez-vous possible ${D.libelleDate(dRdv)} à 10 h 30.`, date: dRdv, heure: '10:30', lie_a: 'date-rdv', a_valider: true, question: "L'ajouter à l'agenda ?", notification: { envoyee: false, canal: 'aucun' } },
      { id: `rappel-facture-${dFacture.replace(/-/g, '')}`, texte: `Facture fictive à régler avant le ${D.libelleDate(dFacture)}.`, date: dFacture, lie_a: 'date-facture', a_valider: true, question: 'Garder ce rappel ?', notification: { envoyee: false, canal: 'aucun' } },
      { id: 'rappel-reponse-mail', texte: 'Un mail attend ta réponse : « Question sur ton dossier » (exemple).', a_valider: false, notification: { envoyee: false, canal: 'aucun' } },
    ]
    : [
      { id: `rappel-bibliotheque-${date.replace(/-/g, '')}`, texte: 'Rendre les livres de la bibliothèque (exemple).', date: D.ajouterJours(date, 1), a_valider: true, question: 'Garder ce rappel ?', notification: { envoyee: true, canal: 'push_routine' } },
    ];

  const nbValider = rappels.filter((r) => r.a_valider).length;
  const meteo = avecValidations
    ? { min_c: 4, max_c: 9, conditions: 'Couvert, éclaircies l\'après-midi', pluie: "Averses faibles jusqu'à 10 h", vent: 'Sud-ouest, 20 km/h, rafales 45 km/h', tendance: 'Plus sec, 3 à 8 °C', conseil: 'Manteau, écharpe, parapluie compact le matin' }
    : { min_c: 6, max_c: 11, conditions: 'Nuageux', pluie: 'Pas de pluie prévue', vent: 'Ouest, 15 km/h', tendance: 'Averses le matin, 4 à 9 °C', conseil: 'Veste chaude suffit' };

  const enLettresDegres = (n) => `${D.enLettres(n)} degré${n > 1 ? 's' : ''}`;
  const podcast = [
    `Bonjour, nous sommes le ${D.dateEnLettres(date)} ${D.enLettres(Number(date.slice(0, 4)))}. Ceci est un podcast de démonstration : toutes les informations qui suivent sont fictives.`,
    avecValidations
      ? `D'abord, ${D.enLettres(nbValider)} éléments t'attendent dans l'appli : un colis attendu ${D.dateEnLettres(dColis)}, un rendez-vous possible ${D.dateEnLettres(dRdv)} à dix heures trente, et une facture à régler avant le ${D.dateEnLettres(dFacture)}. Aucune notification n'a pu partir, c'est pour ça que je t'en parle en premier.`
      : 'D\'abord, un seul élément à valider : rendre les livres de la bibliothèque demain. La notification est déjà partie.',
    `Météo à Lille : ${enLettresDegres(meteo.min_c)} au réveil, ${enLettresDegres(meteo.max_c)} l'après-midi. ${meteo.pluie.replace('10 h', 'dix heures')}. ${meteo.conseil}.`,
    `Ta journée : ${journeeEnLettres(jp)}.${jp.evenements.length ? ` Dans l'agenda : ${jp.evenements.map((e) => (e.debut ? `${e.titre.replace(' (exemple)', '')} à ${D.heureEnLettres(e.debut)}` : e.titre.replace(' (exemple)', ''))).join(', ')}.` : ''} Demain, ${D.JOURS[D.jourSemaine(jpDemain.date)]} : ${journeeEnLettres(jpDemain)}.`,
    `Côté objectifs : ${creneauMidi ? `entre ${D.heureEnLettres(creneauMidi.debut)} et ${D.heureEnLettres(creneauMidi.fin)}, cherche le chargeur, cinq minutes suffisent. ` : ''}${creneauSoir ? `À ${D.heureEnLettres(creneauSoir.debut)}, quarante-cinq minutes de portfolio sur la page à propos : c'est le projet critique, il est à quarante pour cent.` : 'Pas de grand créneau aujourd\'hui : garde le portfolio pour demain.'}`,
    'Dans l\'actualité, toujours fictive : un sommet imaginaire sur l\'eau aboutit à un accord de partage des données, on en parlait il y a quatre jours. En France, une nouvelle ligne de bus régionale est annoncée pour le printemps. En informatique, un langage inventé sort sa version deux.',
    `Le mot du jour : ${avecValidations ? 'alacrité, nom féminin, une vivacité joyeuse et entraînante. Par exemple : il a attaqué sa liste de tâches avec alacrité.' : 'sérendipité, nom féminin, l\'art de trouver ce qu\'on ne cherchait pas.'}`,
    capture.demandee
      ? 'Dernière chose : ton planning de travail s\'arrête demain. Envoie la capture des prochains jours pour que je puisse t\'aider à placer tes objectifs. Bonne journée.'
      : 'C\'est tout pour ce matin. Bonne journée.',
  ].join('\n\n');

  const md = [
    capture.demandee ? `**Planning de travail à jour jusqu'au ${D.libelleDate(aJour)}** : envoie ta capture dans la conversation, ou dépose-la dans la page Notion Emploi du temps.` : null,
    `**Météo Lille** : ${meteo.min_c} à ${meteo.max_c} °C, ${meteo.pluie.toLocaleLowerCase('fr')}, vent ${meteo.vent.split(',')[1]?.trim() ?? ''}. ${meteo.conseil}.`,
    `**Aujourd'hui** : ${journeeCourte(jp)}.\n**Demain** : ${journeeCourte(jpDemain)}.`,
    '**Critique** : Portfolio, page « À propos »' + (creneauSoir ? `, ${creneauSoir.debut.replace(':', 'h')}` : '') + '\n**Critique** : Chercher un chargeur, 5 min\n**Important** : Appeler l\'administration (exemple), 20 min',
    avecValidations ? '**Mot du jour** : alacrité\nVivacité joyeuse et entraînante.\n*Exemple fictif.*' : '**Mot du jour** : sérendipité\n*Exemple fictif.*',
    `Sources : [Météo-France (exemple)](https://meteofrance.com/), [Actualités fictives (exemple)](https://example.org/actu/)`,
  ].filter(Boolean).join('\n\n');

  return {
    version: 1,
    agent: 'synthese',
    date,
    genere_le: D.iso(D.instantLocal(date, genereA)),
    demo: true,
    inbox_appliquee: [],
    meteo: {
      ville: 'Lille', verifie: false, min_c: meteo.min_c, max_c: meteo.max_c, conditions: meteo.conditions, pluie: meteo.pluie,
      vent: meteo.vent, vigilances: 'Aucune vigilance (exemple)', tendance_demain: meteo.tendance, conseil: meteo.conseil, sources: SOURCE_METEO,
    },
    planning: {
      a_jour_jusqu_au: aJour,
      capture,
      jours: [jourAgent(jp), jourAgent(jpDemain)],
      recommandations: [
        ...(creneauSoir ? [{ ref_id: 'projet-portfolio', type: 'projet', action: 'Rédiger la page « À propos » (jalon 3)', format: 'creneau_court', creneau: { date, debut: creneauSoir.debut, fin: D.enHeure(D.enMinutes(creneauSoir.debut) + 45) } }] : []),
        ...(creneauMidi ? [{ ref_id: 'tache-chargeur', type: 'tache', action: 'Chercher le chargeur', format: 'micro_action', creneau: { date, debut: creneauMidi.debut, fin: D.enHeure(D.enMinutes(creneauMidi.debut) + 10) } }] : []),
        { ref_id: 'tache-lettre-motivation', type: 'tache', action: 'Plan de la lettre en 10 minutes', format: 'micro_action', report: { date: D.ajouterJours(date, 2), raison: 'Jour de repos : rédaction complète en une heure.' } },
      ],
      too_good_to_go: { applicable: jp.travail.some((p) => p.debut < '12:00'), lien: 'https://www.toogoodtogo.com/fr' },
    },
    taches: [
      { id: 'tache-chargeur', titre: 'Chercher un chargeur', priorite: 'critique', fait: false, origine: 'appli', duree_estimee_min: 5 },
      { id: 'tache-appel-administration', titre: "Appeler l'administration (exemple)", priorite: 'important', fait: false, origine: 'notion', duree_estimee_min: 20 },
      { id: 'tache-lettre-motivation', titre: 'Lettre de motivation (exemple)', priorite: 'important', fait: false, origine: 'notion', non_cochee_depuis: D.ajouterJours(date, -24) },
      { id: 'tache-ranger', titre: 'Ranger la chambre', priorite: 'rappel', fait: false, origine: 'notion' },
    ],
    projets: [
      {
        id: 'projet-portfolio', titre: 'Portfolio (exemple)', priorite: 'critique', statut: 'en_cours', avancement: 40,
        jalons: [
          { id: 'jalon-maquette', titre: 'Maquette', fait: true },
          { id: 'jalon-projets', titre: 'Page projets', fait: true },
          { id: 'jalon-apropos', titre: 'Page « À propos »', fait: false, echeance: j(5) },
          { id: 'jalon-contact', titre: 'Formulaire de contact', fait: false },
          { id: 'jalon-mise-en-ligne', titre: 'Mise en ligne', fait: false, echeance: j(9) },
        ],
        prochaine_action: 'Rédiger la page « À propos »', echeance: j(9), origine: 'appli', maj_le: D.ajouterJours(date, -1),
      },
      {
        id: 'projet-site-proche', titre: 'Site pour un proche (exemple)', priorite: 'important', statut: 'a_demarrer', avancement: 0,
        jalons: [{ id: 'jalon-besoin', titre: 'Lister le besoin', fait: false }], prochaine_action: 'Lister le besoin en 15 minutes', origine: 'appli',
      },
    ],
    dates_detectees: avecValidations
      ? [
        { id: 'date-colis', titre: "Livraison d'un colis (exemple)", date: dColis, categorie: 'colis', source: { type: 'gmail', ref: 'msg-exemple-001', expediteur: 'Transporteur (exemple)' }, doute: 'sur', interet_agenda: 'non', raison: 'Livraison en point relais, pas d\'heure fixe.' },
        { id: 'date-concert', titre: 'Concert (exemple)', date: dConcert, heure: '20:00', heure_fin: '23:00', lieu: 'Lille', categorie: 'concert', source: { type: 'gmail', ref: 'msg-exemple-002', expediteur: 'Billetterie (exemple)' }, doute: 'sur', interet_agenda: 'oui' },
        { id: 'date-rdv', titre: 'Rendez-vous à confirmer (exemple)', date: dRdv, heure: '10:30', categorie: 'rendez_vous', source: { type: 'gmail', ref: 'msg-exemple-003' }, doute: 'incertain', interet_agenda: 'a_demander', raison: 'Le mail propose une date sans la confirmer.' },
        { id: 'date-facture', titre: 'Échéance de facture (exemple)', date: dFacture, categorie: 'facture', source: { type: 'gmail', ref: 'msg-exemple-004' }, doute: 'probable', interet_agenda: 'a_demander' },
      ]
      : [],
    decisions_dates: avecValidations
      ? [
        { date_id: 'date-colis', avis_planning: 'non', statut: 'rappel_a_valider', raison: 'Simple rappel la veille.' },
        { date_id: 'date-concert', avis_planning: 'oui', statut: 'lien_agenda_propose', raison: 'Soirée fixe, à bloquer.' },
        { date_id: 'date-rdv', avis_planning: 'a_demander', statut: 'question_utilisateur', raison: 'Travail inconnu ce jour-là (planning non couvert).' },
        { date_id: 'date-facture', avis_planning: 'non', statut: 'rappel_a_valider', raison: 'Échéance sans heure : rappel suffisant.' },
      ]
      : [],
    rappels,
    mails: {
      acces_ok: true,
      urgent: [],
      a_repondre: avecValidations ? [{ id: 'msg-exemple-005', de: 'Secrétariat (exemple)', sujet: 'Question sur ton dossier', resume: 'Demande une pièce manquante avant la fin de semaine.' }] : [],
      information_nombre: avecValidations ? 7 : 4,
    },
    mot_du_jour: avecValidations
      ? {
        mot: { mot: 'Alacrité', nature: 'nom féminin', definition: 'Vivacité joyeuse et entraînante.', exemple: 'Exemple fictif : il a attaqué sa liste avec alacrité.' },
        citation: { texte: 'Exemple de citation pour la démonstration.', auteur: 'Auteur fictif', fidelite: 'paraphrase' },
        philosophie: 'Texte de démonstration : commencer petit, mais commencer aujourd\'hui.',
      }
      : {
        mot: { mot: 'Sérendipité', nature: 'nom féminin', definition: 'Art de trouver ce que l\'on ne cherchait pas.', exemple: 'Exemple fictif.' },
        citation: { texte: 'Autre citation de démonstration.', auteur: 'Auteur fictif', fidelite: 'paraphrase' },
        philosophie: 'Texte de démonstration.',
      },
    podcast: { texte: podcast, mots: compterMots(podcast) },
    bilan_rapide: { markdown: md, sources: [SOURCE_METEO[0], { titre: 'Actualités fictives (exemple)', url: 'https://example.org/actu/' }] },
    actualites: actualites(date),
    notifications: {
      envoyees: rappels.filter((r) => r.notification.envoyee).map((r) => r.id),
      non_envoyees: rappels.filter((r) => r.a_valider && !r.notification.envoyee).map((r) => r.id),
    },
    erreurs: [],
  };
}

const [hier, aujourdhui, demain] = jours;
const bilanHier = bilanDuJour(j(-1), hier, aujourdhui, { genereA: '06:31', avecValidations: false });
const bilanAuj = bilanDuJour(auj, aujourdhui, demain, { genereA: '06:34', avecValidations: true });

ingererBilan(db, config.dossierDonnees, bilanHier, D.instantLocal(j(-1), '06:32'));
marquerLu(db, j(-1), D.iso(D.instantLocal(j(-1), '07:28')));
// La validation d'hier a été répondue (elle ne compte plus dans les « à valider »).
db.prepare("UPDATE validations SET statut = 'oui', repondu_le = ? WHERE bilan_date = ?").run(D.iso(D.instantLocal(j(-1), '07:30')), j(-1));
const res = ingererBilan(db, config.dossierDonnees, bilanAuj, D.instantLocal(auj, '06:35'));

db.close();
console.log(`Seed terminé dans ${config.dossierDonnees} : bilans du ${j(-1)} (lu) et du ${auj} (non lu, ${res.validations_creees} validations), `
  + '3 projets, 10 tâches, 3 idées, travail sur 7 jours, 2 événements, 1 vacances. Données fictives.');
