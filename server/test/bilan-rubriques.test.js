// Découpage des bilans Notion en rubriques : balises, repères sans balise, texte ancien, texte lu, annonces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accrocheMeteo, decouperAnnonce, decouperBilan, segments } from '../src/bilan-rubriques.js';
import { accroche, bilanSortie, nombreMots, texteLu } from '../src/bilans.js';
import { analyserBlocs } from '../src/bilans-notion.js';
import { bloc, uuid } from './faux-notion.js';

const plat = (t) => t.replace(/\s+/g, ' ').trim();
const toutLu = (d) => d.rubriques.flatMap((r) => r.blocs.flatMap((b) => b.paragraphes)).join(' ');
const titres = (d) => d.rubriques.map((r) => r.id);

// Faux bilan complet, inventé, dans le style du podcast.
const PARAS = [
  'Samedi douze septembre deux mille vingt-six.',
  'À Exemple-Ville, huit degrés ce matin, quinze degrés cet après-midi. Ciel dégagé, pas de pluie. Vent faible. Prends une veste légère.',
  'Dans le monde, deux points. D\'abord Atlantis. Le sommet des ministres a été reporté à mardi, faute d\'accord sur le calendrier. Rien d\'autre de vérifié.',
  'Ensuite Borduria, où le parlement a voté la réforme des retraites hier soir, à une voix près.',
  'En France, le budget revient à l\'Assemblée cet après-midi. Les députés votent le texte article par article, et le vote final est attendu mardi.',
  'En informatique, une faille touche un serveur de messagerie très répandu. Un correctif est publié. Et Globex annonce son entrée en bourse lundi.',
  'Ta journée. Aujourd\'hui, cours de neuf heures à midi, travail de quatorze heures à dix-huit heures.',
  'Objectifs. Rien de critique. Deux importants à cocher : la lettre et le site. Ta matinée est occupée par les cours, alors vise le soir.',
  'Mot du jour : sérendipité. Fait de découvrir par hasard une chose qu\'on ne cherchait pas. Exemple : trouver un bon livre en cherchant autre chose.',
  'Une pensée de Sénèque, en substance : c\'est quand on commence qu\'on réussit à finir.',
  'Ce qui dépend de toi tient en deux cases : la lettre, puis le site.',
];
const TEXTE = PARAS.join('\n\n');
const SUJETS = [
  { rubrique: 'Météo', texte: 'Exemple-Ville, 8 à 15 °C, dégagé' },
  { rubrique: 'Monde', texte: 'Atlantis : sommet reporté à mardi ; Borduria : réforme des retraites votée ; Freedonia : rien de nouveau vérifié' },
  { rubrique: 'France', texte: 'budget 2027 : retour à l\'Assemblée samedi ; vote final mardi' },
  { rubrique: 'Informatique', texte: 'cybersécurité : faille de messagerie, correctif publié ; Globex : entrée en bourse lundi' },
];

test('sans balise : rubriques devinées, sujets titrés, amorces retirées', () => {
  const d = decouperBilan({ texte: TEXTE, sujets: SUJETS, annonces: [], annee: 2026 });
  assert.deepEqual(titres(d), ['meteo', 'journee', 'objectifs', 'monde', 'france', 'informatique', 'mot', 'pensee']);
  const r = (id) => d.rubriques.find((x) => x.id === id);
  assert.deepEqual(r('monde').blocs.map((b) => b.titre), ['Atlantis', 'Borduria']);
  assert.equal(r('monde').blocs[0].paragraphes[0].startsWith('D\'abord Atlantis.'), true);
  assert.deepEqual(r('france').blocs.map((b) => b.titre), ['Budget 2027']);
  assert.equal(r('journee').blocs[0].paragraphes[0].startsWith('Aujourd\'hui, cours'), true);
  assert.equal(r('objectifs').blocs[0].paragraphes[0].startsWith('Rien de critique.'), true);
  assert.equal(r('mot').blocs[0].paragraphes[0].startsWith('Sérendipité. Fait de découvrir'), true);
  assert.equal(r('pensee').blocs[0].paragraphes.length, 2);
  assert.equal(r('meteo').blocs[0].paragraphes.length, 1);
  // Le texte lu est intact (la date d'ouverture, omise de l'affichage, y reste).
  assert.equal(d.texteLu, TEXTE);
  assert.ok(!d.rubriques.some((x) => x.id === 'ouverture'));
});

test('sans balise : paragraphes intacts (hors amorces) et aucun retour en arrière', () => {
  const d = decouperBilan({ texte: TEXTE, sujets: SUJETS });
  const affiche = plat(toutLu(d));
  for (const p of PARAS.slice(1)) {
    const corps = p.replace(/^(Dans le monde, deux points|Ta journée|Objectifs|Mot du jour :?)\.?\s*/, '');
    assert.ok(affiche.toLowerCase().includes(plat(corps).slice(0, 60).toLowerCase()), `paragraphe perdu : ${corps.slice(0, 30)}`);
  }
  // Un « Aujourd'hui, … cours » après les objectifs ne ramène pas à la journée.
  const d2 = decouperBilan({ texte: `${PARAS.slice(1, 8).join('\n\n')}\n\nAujourd'hui, cours de dix heures, rien d'autre.`, sujets: SUJETS });
  assert.equal(d2.rubriques.find((r) => r.id === 'journee').blocs[0].paragraphes.length, 1);
  assert.match(d2.rubriques.find((r) => r.id === 'objectifs').blocs[0].paragraphes.at(-1), /^Aujourd'hui, cours de dix heures/);
});

test('sans balise : moins de 3 rubriques → « Le bilan » ; titres jamais répétés', () => {
  const d = decouperBilan({ texte: 'Bonjour.\n\nUn texte libre sans plan.\n\nEn France, le budget avance.' });
  assert.deepEqual(d.rubriques, [{ id: 'bilan', titre: 'Le bilan', blocs: [{ titre: null, paragraphes: ['Bonjour.', 'Un texte libre sans plan.', 'En France, le budget avance.'] }] }]);
  const deux = decouperBilan({
    texte: 'Dans le monde, trois points. Atlantis : première nouvelle.\n\nEncore Atlantis, suite.\n\nEn France, rien. Les choses avancent.\n\nEn informatique, calme.\n\nTa journée. Cours.',
    sujets: [{ rubrique: 'Monde', texte: 'Atlantis : sommet' }],
  });
  const monde = deux.rubriques.find((r) => r.id === 'monde');
  assert.equal(monde.blocs.length, 1);
  assert.equal(monde.blocs[0].paragraphes.length, 2);
});

test('avec balises : rubriques, sujets, texte lu sans balise', () => {
  const texte = [
    'Bonjour, voici le bilan du jour, il y a beaucoup à dire ce matin, alors installe-toi bien.',
    '§§ METEO\nÀ Exemple-Ville, huit degrés. Ciel dégagé.',
    '§§ Monde',
    '§ Atlantis\nLe sommet est reporté.',
    'Deuxième paragraphe sur Atlantis.',
    '§ Borduria',
    'La réforme est votée.',
    '§§ mot du jour\nSérendipité : découverte heureuse.',
    '§§ Courrier',
    'Un mail à traiter.',
    '§§ Jardinage\nArroser les tomates.',
  ].join('\n\n');
  const d = decouperBilan({ texte });
  assert.deepEqual(titres(d), ['ouverture', 'meteo', 'monde', 'courrier', 'x-jardinage', 'mot']);
  const monde = d.rubriques.find((r) => r.id === 'monde');
  assert.deepEqual(monde.blocs.map((b) => [b.titre, b.paragraphes.length]), [['Atlantis', 2], ['Borduria', 1]]);
  assert.equal(d.rubriques.find((r) => r.id === 'x-jardinage').titre, 'Jardinage');
  assert.equal(d.rubriques.find((r) => r.id === 'meteo').blocs[0].paragraphes[0], 'À Exemple-Ville, huit degrés. Ciel dégagé.');
  assert.ok(!d.texteLu.includes('§'));
  assert.ok(!JSON.stringify(d.rubriques).includes('§'));
});

test('avec balises : amorces redondantes retirées de l\'affichage, texteLu intact', () => {
  const texte = '§§ Ma journée\nTa journée. Tu es au travail.\n\n§§ Objectifs\n§ Sport\nObjectifs. Rien de neuf.\n\n§§ Monde\nDans le monde, deux points.\n\nLe sommet est reporté.\n\n§§ Mot du jour\nMot du jour : alacrité. Entrain vif.\n\n§§ Pensée\nUne phrase.';
  const d = decouperBilan({ texte });
  const para = (id) => d.rubriques.find((r) => r.id === id).blocs.flatMap((b) => b.paragraphes);
  assert.deepEqual(para('journee'), ['Tu es au travail.']);
  assert.deepEqual(para('objectifs'), ['Rien de neuf.']);
  assert.deepEqual(para('monde'), ['Le sommet est reporté.']);
  assert.deepEqual(para('mot'), ['Alacrité. Entrain vif.']);
  assert.deepEqual(para('pensee'), ['Une phrase.']);
  assert.equal(d.rubriques.find((r) => r.id === 'objectifs').blocs[0].titre, 'Sport');
  assert.ok(d.texteLu.includes('Ta journée. Tu es au travail.') && d.texteLu.includes('Mot du jour : alacrité.'));
});

test('balises : insensibles à la casse et aux accents, jamais lues, paragraphes intacts', () => {
  const sans = 'À Exemple-Ville, huit degrés.\n\nLe sommet est reporté.\n\nUn mot : sérendipité.';
  const avec = '§§ MÉTÉO\nÀ Exemple-Ville, huit degrés.\n\n  §§   monde  \nLe sommet est reporté.\n\n§§ Mot du jour\nUn mot : sérendipité.';
  const d = decouperBilan({ texte: avec });
  assert.equal(d.texteLu, sans);
  assert.deepEqual(titres(d), ['meteo', 'monde', 'mot']);
  assert.equal(plat(toutLu(d)), plat(sans));
  // La voix et le compteur de mots ne voient jamais une balise.
  const bilan = { source: 'notion', date: '2026-09-12', podcast: { texte: avec, mots: 99 }, notion: { sujets: [], annonces: [] } };
  assert.equal(texteLu(bilan), sans);
  assert.equal(nombreMots(bilan), plat(sans).split(' ').length);
  const sortie = bilanSortie({ date: bilan.date, contenu: JSON.stringify(bilan), lu_le: null }, '/inexistant');
  assert.equal(sortie.podcast.texte, sans);
  assert.equal(sortie.podcast.mots, plat(sans).split(' ').length);
  assert.ok(!JSON.stringify(sortie).includes('§'));
  // Les autres bilans ne sont pas touchés.
  assert.equal(texteLu({ source: 'agents', podcast: { texte: '§§ X\nabc' } }), '§§ X\nabc');
});

test('texte ancien sans podcast : une rubrique par sujet, puces, puces sans intérêt retirées', () => {
  const sujets = [
    { rubrique: 'Météo', texte: 'Exemple-Ville (8 à 15 °C ; dégagé) ; vent faible' },
    { rubrique: 'Monde', texte: 'Atlantis : sommet reporté à mardi ; Borduria : réforme votée ; Freedonia : rien de nouveau vérifié' },
    { rubrique: 'Emploi du temps', texte: 'cours 9h-12h ; section vacances vide, rien à supprimer ; Courrier du jour : page non trouvée, ignorée' },
    { rubrique: 'Autre', texte: 'une note libre' },
  ];
  const d = decouperBilan({ texte: '', sujets, annonces: [] });
  assert.equal(d.texteLu, '');
  assert.deepEqual(titres(d), ['meteo', 'journee', 'monde', 'autres']);
  const meteo = d.rubriques[0];
  assert.equal(meteo.puces, true);
  assert.deepEqual(meteo.blocs[0].paragraphes, ['Exemple-Ville (8 à 15 °C ; dégagé)', 'vent faible']);
  const monde = d.rubriques.find((r) => r.id === 'monde');
  assert.deepEqual(monde.blocs.map((b) => b.titre), ['Atlantis', 'Borduria']);
  assert.deepEqual(d.rubriques.find((r) => r.id === 'journee').blocs.flatMap((b) => b.paragraphes), ['cours 9h-12h']);
  assert.deepEqual(segments('a (b ; c) ; « d ; e » ; f'), ['a (b ; c)', '« d ; e »', 'f']);
  // Si tout est sans intérêt, on garde.
  const tout = decouperBilan({ texte: '', sujets: [{ rubrique: 'Monde', texte: 'Espagne : rien de nouveau vérifié' }] });
  assert.equal(tout.rubriques.length, 1);
});

test('à venir : date en tête, année courante omise, sinon texte entier', () => {
  const d = decouperBilan({ texte: '', sujets: [], annee: 2026, annonces: [
    'Samedi 12 décembre 2026 : travail 14h-17h, pas de cours',
    '18 et 19 décembre 2026 : adoption visée',
    'Janvier 2027 : investiture ; expiration de la trêve (10 janvier)',
    'Dans les prochains jours : suites du budget',
    'Rappel : appeler le médecin',
    'Sans date du tout',
  ] });
  assert.deepEqual(d.venir, [
    { quand: 'Samedi 12 décembre', texte: 'travail 14h-17h, pas de cours' },
    { quand: '18 et 19 décembre', texte: 'adoption visée' },
    { quand: 'Janvier 2027', texte: 'investiture ; expiration de la trêve (10 janvier)' },
    { quand: 'Dans les prochains jours', texte: 'suites du budget' },
    { quand: '', texte: 'Rappel : appeler le médecin' },
    { quand: '', texte: 'Sans date du tout' },
  ]);
  assert.deepEqual(decouperAnnonce('Lundi 1er mars 2027 : x', 2026), { quand: 'Lundi 1er mars 2027', texte: 'x' });
});

test('accroche : début de la météo du texte, 110 caractères au plus', () => {
  const d = decouperBilan({ texte: TEXTE, sujets: SUJETS });
  assert.equal(accrocheMeteo(d.rubriques), 'À Exemple-Ville, huit degrés ce matin, quinze degrés cet après-midi. Ciel dégagé, pas de pluie.');
  assert.ok(accrocheMeteo(d.rubriques).length <= 110);
  const bilan = { source: 'notion', date: '2026-09-12', accroche: 'Exemple-Ville, 8 à 15 °C…', podcast: { texte: TEXTE }, notion: { sujets: SUJETS, annonces: [] } };
  assert.match(accroche(bilan), /^À Exemple-Ville, huit degrés/);
  assert.equal(accroche({ ...bilan, podcast: undefined }), 'Exemple-Ville, 8 à 15 °C…');
  const sortie = bilanSortie({ date: bilan.date, contenu: JSON.stringify(bilan), lu_le: null }, '/inexistant');
  assert.match(sortie.accroche, /^À Exemple-Ville/);
  assert.ok(sortie.rubriques.length >= 3);
  assert.equal(sortie.rubriques[0].id, 'meteo');
});

test('analyse Notion : balises et titres de rubrique gardés dans le texte du podcast', () => {
  let n = 0;
  const b = (type, texte) => bloc(uuid(++n + 9000), type, texte);
  const { entrees, erreurs } = analyserBlocs([
    b('heading_2', 'Bilan du samedi 12 septembre 2026'),
    b('heading_3', 'Sujets traités'), b('bulleted_list_item', 'Monde : calme'),
    b('heading_3', 'Texte du podcast envoyé'),
    b('paragraph', 'Samedi douze septembre.'),
    b('paragraph', '§§ METEO'),
    b('paragraph', '§§ MONDE\nAtlantis : le sommet.'),
    b('heading_3', 'Informatique'),
    b('paragraph', 'Une faille.'),
    b('heading_3', 'Annoncé pour la suite'), b('bulleted_list_item', 'Lundi 14 septembre 2026 : réunion'),
  ]);
  assert.deepEqual(erreurs, []);
  assert.equal(entrees[0].podcast, 'Samedi douze septembre.\n\n§§ METEO\n\n§§ MONDE\nAtlantis : le sommet.\n\n§§ Informatique\n\nUne faille.');
  assert.deepEqual(entrees[0].annonces, ['Lundi 14 septembre 2026 : réunion']);
  const d = decouperBilan({ texte: entrees[0].podcast });
  assert.deepEqual(d.rubriques.map((r) => r.id), ['monde', 'informatique']);
  assert.ok(!d.texteLu.includes('§'));
});

test('fait du jour : repère, détection sans balise, amorce retirée, ordre avant le mot', () => {
  const avec = '§§ Courrier\nRien.\n\n§§ Mot du jour\nMot du jour : alacrité. Entrain vif.\n\n§§ Fait du jour\nLe fait du jour : le miel ne périme pas.\n\n§§ Pensée\nUne phrase.';
  const d = decouperBilan({ texte: avec, sujets: [], annonces: [] });
  assert.deepEqual(titres(d), ['courrier', 'fait', 'mot', 'pensee']);
  const f = d.rubriques.find((x) => x.id === 'fait');
  assert.equal(f.titre, 'Fait du jour');
  assert.deepEqual(f.blocs[0].paragraphes, ['Le miel ne périme pas.']);
  const sans = decouperBilan({ texte: TEXTE.replace(/Mot du jour :?/, 'Fait du jour. Mot du jour :'), sujets: SUJETS });
  assert.ok(sans.rubriques.some((x) => x.id === 'fait'));
});
