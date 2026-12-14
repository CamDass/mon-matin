// Voix Azure : requête SSML, découpage, reprises, repli, plafond ; intégration (génération en arrière-plan,
// empreinte, arrêt après 2 échecs) ; Range 206. Faux fetch : aucun appel réseau réel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { demarrerApp } from './aide.js';
import { bloc, fauxNotion, uuid } from './faux-notion.js';
import {
  construireSsml, decouper, echapperXml, ErreurAzure, genererAudio, nettoyerPourVoix, plafonner,
  VOIX_DEFAUT, VOIX_REPLI,
} from '../src/azure-tts.js';
import { partiesParis } from '../src/bilan-quotidien.js';

const CLE = 'cle-azure-secrete-0123456789';
const attendre = async () => {};

/** Faux Azure : `comportement(appel)` renvoie { statut, corps, type, entetes } ou lève ; sinon un mp3 « MP3[n] ». */
function fauxAzure(comportement = () => null) {
  const appels = [];
  const fetch = async (url, init) => {
    const appel = { url, init, ssml: init.body, voix: /voice name='([^']*)'/.exec(init.body)?.[1], n: appels.length + 1 };
    appels.push(appel);
    const c = await comportement(appel);
    if (c instanceof Error) throw c;
    const statut = c?.statut ?? 200;
    const corps = c?.corps ?? Buffer.from(`[${appel.voix}#${appel.n}]`);
    return new Response(statut === 204 ? null : corps, { status: statut, headers: { 'Content-Type': c?.type ?? 'audio/mpeg', ...(c?.entetes ?? {}) } });
  };
  return { fetch, appels };
}

const opts = (faux, extra = {}) => ({ cle: CLE, region: 'westeurope', fetch: faux.fetch, attendre, ...extra });

// ------------------------------------------------------------------ requête

test('requête : URL, en-têtes, SSML sans autre balise, texte échappé', async () => {
  const faux = fauxAzure();
  const r = await genererAudio(`Rock & roll <b>"fort"</b> d'accord > 3`, opts(faux));
  assert.equal(faux.appels.length, 1);
  const { url, init } = faux.appels[0];
  assert.equal(url, 'https://westeurope.tts.speech.microsoft.com/cognitiveservices/v1');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['Ocp-Apim-Subscription-Key'], CLE);
  assert.equal(init.headers['Content-Type'], 'application/ssml+xml');
  assert.equal(init.headers['X-Microsoft-OutputFormat'], 'audio-24khz-160kbitrate-mono-mp3');
  assert.equal(init.headers['User-Agent'], 'mon-matin');
  assert.equal(init.body,
    `<speak version='1.0' xml:lang='fr-FR'><voice name='${VOIX_DEFAUT}'>Rock &amp; roll &lt;b&gt;&quot;fort&quot;&lt;/b&gt; d&apos;accord &gt; 3</voice></speak>`);
  assert.equal(r.voix, VOIX_DEFAUT);
  assert.equal(r.morceaux, 1);
  assert.ok(Buffer.isBuffer(r.mp3));
});

test('échappement : « & » d\'abord, puis < > " \' ; caractères de contrôle retirés', () => {
  assert.equal(echapperXml(`&lt; < > " '`), `&amp;lt; &lt; &gt; &quot; &apos;`);
  assert.equal(echapperXml('a\u0001b\u000Bc\td'), 'abc\td');
  assert.equal(construireSsml('v', 'x'), `<speak version='1.0' xml:lang='fr-FR'><voice name='v'>x</voice></speak>`);
});

test('nettoyage : balises §§, titres, gras, liens et puces retirés', () => {
  const t = nettoyerPourVoix('§§ Météo\n# Titre\nUn **gras** et [un lien](https://exemple.fr/x) ici.\n- une puce\n\n\nFin `code`.');
  assert.equal(t, 'Titre\n\nUn gras et un lien ici.\n\nune puce\n\nFin code.');
  assert.ok(!/§|\*\*|\]\(|#/.test(t));
});

// ------------------------------------------------------------------ découpage et concaténation

test('découpage : paragraphes regroupés ≤ 1 500, paragraphe trop long recoupé aux phrases, mp3 concaténés dans l\'ordre', async () => {
  const phrase = 'Ceci est une phrase assez longue pour remplir le paragraphe. ';
  const long = phrase.repeat(40).trim(); // ~2 400 caractères, un seul paragraphe
  const texte = ['Premier paragraphe court.', long, 'Dernier paragraphe.'].join('\n\n');
  const morceaux = decouper(texte);
  assert.ok(morceaux.length >= 2);
  for (const m of morceaux) assert.ok(m.length <= 1500, `morceau de ${m.length}`);
  assert.ok(morceaux[0].startsWith('Premier paragraphe court.'), 'le court est en tête');
  assert.ok(morceaux.at(-1).endsWith('Dernier paragraphe.'));
  assert.equal(morceaux.join(' ').replace(/\s+/g, ' ').replace(/ \./g, '.'), texte.replace(/\s+/g, ' '));

  const faux = fauxAzure();
  const r = await genererAudio(texte, opts(faux));
  assert.equal(r.morceaux, morceaux.length);
  assert.equal(faux.appels.length, morceaux.length, 'un appel par morceau');
  assert.equal(r.mp3.toString(), faux.appels.map((a) => `[${VOIX_DEFAUT}#${a.n}]`).join(''));
});

test('découpage : phrase sans espace coupée net', () => {
  const morceaux = decouper('x'.repeat(3200));
  assert.deepEqual(morceaux.map((m) => m.length), [1500, 1500, 200]);
});

// ------------------------------------------------------------------ plafond

test('plafond : coupé à la fin du dernier paragraphe qui tient, et journalisé', async () => {
  const p = (c) => c.repeat(100);
  const texte = [p('a'), p('b'), p('c')].join('\n\n'); // 100 + 2 + 100 + 2 + 100
  assert.deepEqual(plafonner(texte, 1000), { texte, tronque: false });
  assert.equal(plafonner(texte, 250).texte, [p('a'), p('b')].join('\n\n'));
  assert.equal(plafonner(texte, 250).tronque, true);

  const faux = fauxAzure();
  const messages = [];
  const r = await genererAudio(texte, opts(faux, { maxCaracteres: 250, journal: (m) => messages.push(m) }));
  assert.equal(r.tronque, true);
  assert.equal(r.caracteres, 202);
  assert.ok(!faux.appels[0].ssml.includes('c'.repeat(100)));
  assert.ok(messages.some((m) => /tronqué/.test(m)));
});

// ------------------------------------------------------------------ erreurs, reprise, repli

test('erreur passagère : une nouvelle tentative (1 s) puis succès avec la même voix', async () => {
  const faux = fauxAzure((a) => (a.n === 1 ? { statut: 503, corps: 'oups' } : null));
  const attentes = [];
  const r = await genererAudio('Bonjour.', opts(faux, { attendre: async (ms) => { attentes.push(ms); } }));
  assert.equal(r.voix, VOIX_DEFAUT);
  assert.deepEqual(attentes, [1000]);
  assert.deepEqual(faux.appels.map((a) => a.voix), [VOIX_DEFAUT, VOIX_DEFAUT]);
});

test('Retry-After respecté (10 s au plus) ; réseau et délai sont réessayés', async () => {
  const faux = fauxAzure((a) => (a.n === 1 ? { statut: 429, entetes: { 'Retry-After': '3' } } : a.n === 2 ? { statut: 429, entetes: { 'Retry-After': '99' } } : null));
  const attentes = [];
  // Voix principale : 429 (3 s) puis 429 → repli ; la voix de repli réussit.
  const r = await genererAudio('Bonjour.', opts(faux, { attendre: async (ms) => { attentes.push(ms); } }));
  assert.equal(r.voix, VOIX_REPLI);
  assert.deepEqual(attentes, [3000]);

  const reseau = fauxAzure((a) => (a.n === 1 ? new TypeError('fetch failed') : a.n === 2 ? Object.assign(new Error('timeout'), { name: 'TimeoutError' }) : null));
  const r2 = await genererAudio('Bonjour.', opts(reseau));
  assert.equal(r2.voix, VOIX_REPLI, 'réseau puis délai sur la voix HD → repli');
});

test('voix HD en échec après nouvelle tentative : TOUT le texte est refait avec la voix de repli', async () => {
  const texte = ['A'.repeat(1400), 'B'.repeat(1400), 'C'.repeat(1400)].join('\n\n'); // 3 morceaux
  // Le morceau 2 (appel 2) échoue deux fois avec la voix HD.
  const faux = fauxAzure((a) => (a.voix === VOIX_DEFAUT && a.n >= 2 ? { statut: 500 } : null));
  const messages = [];
  const r = await genererAudio(texte, opts(faux, { journal: (m) => messages.push(m) }));
  assert.equal(r.voix, VOIX_REPLI);
  assert.deepEqual(faux.appels.map((a) => a.voix), [VOIX_DEFAUT, VOIX_DEFAUT, VOIX_DEFAUT, VOIX_REPLI, VOIX_REPLI, VOIX_REPLI]);
  assert.equal((r.mp3.toString().match(/Vivienne/g) ?? []).length, 0, 'aucun morceau de la voix HD dans le fichier');
  assert.equal((r.mp3.toString().match(/Denise/g) ?? []).length, 3);
  assert.equal(r.factures, 1400 + 3 * 1400 + 0, 'caractères facturés : 1 morceau HD + 3 morceaux de repli');
  assert.ok(messages.some((m) => /repli|DeniseNeural/.test(m)));
});

test('400 : pas de nouvelle tentative avec la même voix, on passe à la voix de repli', async () => {
  const faux = fauxAzure((a) => (a.voix === VOIX_DEFAUT ? { statut: 400 } : null));
  const attentes = [];
  const r = await genererAudio('Bonjour.', opts(faux, { attendre: async (ms) => { attentes.push(ms); } }));
  assert.equal(r.voix, VOIX_REPLI);
  assert.deepEqual(faux.appels.map((a) => a.voix), [VOIX_DEFAUT, VOIX_REPLI]);
  assert.deepEqual(attentes, []);
});

test('échec des deux voix : erreur levée, message clair, clé absente de tout', async () => {
  const faux = fauxAzure(() => ({ statut: 401 }));
  const messages = [];
  await assert.rejects(
    genererAudio('Bonjour.', opts(faux, { journal: (m) => messages.push(m) })),
    (e) => {
      assert.ok(e instanceof ErreurAzure);
      assert.match(e.message, /401/);
      assert.ok(!e.message.includes(CLE) && !String(e.stack).includes(CLE));
      return true;
    },
  );
  assert.equal(faux.appels.length, 4, '2 essais par voix');
  assert.ok(messages.every((m) => !m.includes(CLE)));
});

test('erreur réseau dont le message contient la clé : masquée', async () => {
  const faux = fauxAzure(() => new Error(`connexion refusée pour ${CLE}`));
  await assert.rejects(genererAudio('Bonjour.', opts(faux)), (e) => {
    assert.ok(!e.message.includes(CLE));
    return true;
  });
});

test('404 (région) : échec immédiat sans repli ; réponse vide ou non audio : erreur', async () => {
  const f404 = fauxAzure(() => ({ statut: 404 }));
  await assert.rejects(genererAudio('Bonjour.', opts(f404)), /404.*SPEECH_REGION/);
  assert.equal(f404.appels.length, 1);

  const vide = fauxAzure(() => ({ corps: Buffer.alloc(0) }));
  await assert.rejects(genererAudio('Bonjour.', opts(vide)), /vide/);
  const html = fauxAzure(() => ({ corps: '<html>', type: 'text/html' }));
  await assert.rejects(genererAudio('Bonjour.', opts(html)), /pas renvoyé de l'audio/);
});

test('clé absente ou région invalide : erreur claire, aucun appel', async () => {
  const faux = fauxAzure();
  await assert.rejects(genererAudio('Bonjour.', { ...opts(faux), cle: '' }), /SPEECH_KEY/);
  await assert.rejects(genererAudio('Bonjour.', opts(faux, { region: 'evil.example.com/x' })), /SPEECH_REGION/);
  assert.equal(faux.appels.length, 0);
});

// ------------------------------------------------------------------ intégration

const aujourdhui = () => partiesParis(new Date()).date;
const bilan = (date, texte) => ({ date, genere_le: `${date}T06:30:00+01:00`, podcast: { texte } });
const attendreAudio = (t) => t.app.audio.enCours() ?? Promise.resolve();

async function appVoix(comportement, extra = {}) {
  const faux = fauxAzure(comportement);
  const t = await demarrerApp({ fetch: faux.fetch, attenteAzure: attendre, ...extra }, { SPEECH_KEY: CLE });
  return { t, faux };
}

test('intégration : bilan déposé → mp3 + marqueur ; relu à l\'identique : aucun appel ; texte changé : régénéré', async () => {
  const { t, faux } = await appVoix();
  try {
    const date = aujourdhui();
    assert.equal((await t.post('/api/bilans', bilan(date, 'Bonjour, voici le bilan.'), { enTetes: t.agents })).statut, 200);
    await attendreAudio(t);
    assert.equal(faux.appels.length, 1);
    const mp3 = path.join(t.dossier, 'audio', `${date}.mp3`);
    assert.ok(fs.existsSync(mp3));
    assert.equal(fs.readFileSync(mp3, 'utf8'), `[${VOIX_DEFAUT}#1]`);
    assert.ok(!fs.existsSync(path.join(t.dossier, 'audio', `.${date}.mp3.part`)), 'fichier temporaire renommé');
    const marqueur = JSON.parse(fs.readFileSync(path.join(t.dossier, 'audio', `${date}.json`), 'utf8'));
    assert.deepEqual(Object.keys(marqueur).sort(), ['caracteres', 'empreinte', 'genere_le', 'voix']);
    assert.match(marqueur.empreinte, /^[0-9a-f]{40}$/);
    assert.equal(marqueur.voix, VOIX_DEFAUT);

    let r = await t.get(`/api/bilans/${date}`);
    assert.equal(r.corps.podcast.audio_url, `/audio/${date}.mp3`);
    assert.equal(r.corps.podcast.audio_etat, undefined);

    // Le bilan est relu toutes les 2 à 10 minutes : même texte, aucun nouvel appel.
    await t.post('/api/bilans', bilan(date, 'Bonjour, voici le bilan.'), { enTetes: t.agents });
    await attendreAudio(t);
    await t.app.audio.passer();
    assert.equal(faux.appels.length, 1);

    // Texte changé (bilan relancé) : régénéré.
    await t.post('/api/bilans', bilan(date, 'Un tout autre texte.'), { enTetes: t.agents });
    await attendreAudio(t);
    assert.equal(faux.appels.length, 2);
    assert.equal(fs.readFileSync(mp3, 'utf8'), `[${VOIX_DEFAUT}#2]`);

    // Journal des caractères et état public : jamais la clé.
    const usage = JSON.parse(fs.readFileSync(path.join(t.dossier, 'audio', 'usage.json'), 'utf8'));
    const mois = date.slice(0, 7);
    assert.equal(usage[mois].caracteres, 'Bonjour, voici le bilan.'.length + 'Un tout autre texte.'.length);
    assert.equal(usage[mois].par_jour[date], usage[mois].caracteres);
    r = await t.get('/api/reglages');
    assert.equal(r.corps.voix.configuree, true);
    assert.equal(r.corps.voix.mois.caracteres, usage[mois].caracteres);
    assert.equal(r.corps.voix.derniere.voix, VOIX_DEFAUT);
    assert.ok(!JSON.stringify(r.corps).includes(CLE));
    // Les marqueurs et le journal ne sont pas servis.
    assert.equal((await t.get(`/audio/${date}.json`, { brut: true })).statut, 404);
    assert.equal((await t.get('/audio/usage.json', { brut: true })).statut, 404);
  } finally {
    await t.fermer();
  }
});

test('intégration : l\'audio n\'est fait que pour aujourd\'hui et hier, et seulement avec SPEECH_KEY', async () => {
  const { t, faux } = await appVoix();
  const sans = await demarrerApp({ fetch: fauxAzure().fetch });
  try {
    await t.post('/api/bilans', bilan('2020-01-01', 'Très vieux bilan.'), { enTetes: t.agents });
    await t.app.audio.passer();
    assert.equal(faux.appels.length, 0);
    assert.ok(!fs.existsSync(path.join(t.dossier, 'audio', '2020-01-01.mp3')));

    const date = aujourdhui();
    await sans.post('/api/bilans', bilan(date, 'Sans clé.'), { enTetes: sans.agents });
    await sans.app.audio.passer();
    assert.ok(!fs.existsSync(path.join(sans.dossier, 'audio', `${date}.mp3`)));
    const r = await sans.get(`/api/bilans/${date}`);
    assert.equal(r.corps.podcast.audio_etat, undefined, 'pas de clé : rien d\'attendu, voix du téléphone');
    assert.equal((await sans.get('/api/reglages')).corps.voix.configuree, false);
    assert.equal((await sans.post('/api/reglages/voix/regenerer', {})).statut, 503);
  } finally {
    await t.fermer();
    await sans.fermer();
  }
});

test('intégration : après 2 échecs pour le même texte, plus d\'essai ; « Régénérer » repart de zéro', async () => {
  let panne = true;
  const { t, faux } = await appVoix(() => (panne ? { statut: 500 } : null));
  try {
    const date = aujourdhui();
    await t.post('/api/bilans', bilan(date, 'Texte qui échoue.'), { enTetes: t.agents });
    await attendreAudio(t);
    assert.equal(faux.appels.length, 4, 'échec 1 : 2 essais par voix');
    let r = await t.get(`/api/bilans/${date}`);
    assert.equal(r.corps.podcast.audio_url, undefined);
    assert.equal(r.corps.podcast.audio_etat, 'en_preparation');

    await t.app.audio.passer();
    assert.equal(faux.appels.length, 8, 'échec 2');
    r = await t.get(`/api/bilans/${date}`);
    assert.equal(r.corps.podcast.audio_etat, 'echec');

    await t.app.audio.passer();
    await t.post('/api/bilans', bilan(date, 'Texte qui échoue.'), { enTetes: t.agents });
    await attendreAudio(t);
    assert.equal(faux.appels.length, 8, 'plus aucun essai pour ce texte');
    r = await t.get('/api/reglages');
    assert.match(r.corps.voix.derniere_erreur.message, /500|indisponible/);
    assert.ok(!JSON.stringify(r.corps).includes(CLE));

    // Un autre texte est un nouveau départ ; le bouton remet aussi les compteurs à zéro.
    panne = false;
    r = await t.post('/api/reglages/voix/regenerer', {});
    assert.equal(r.statut, 200);
    assert.equal(faux.appels.length, 9);
    assert.ok(fs.existsSync(path.join(t.dossier, 'audio', `${date}.mp3`)));
    assert.equal((await t.get(`/api/bilans/${date}`)).corps.podcast.audio_url, `/audio/${date}.mp3`);
  } finally {
    await t.fermer();
  }
});

test('intégration : un mp3 Azure passe avant un vieux fichier d\'un autre format', async () => {
  const { t } = await appVoix();
  try {
    const date = aujourdhui();
    fs.writeFileSync(path.join(t.dossier, 'audio', `${date}.m4a`), 'ancien');
    await t.post('/api/bilans', bilan(date, 'Texte.'), { enTetes: t.agents });
    await attendreAudio(t);
    assert.equal((await t.get(`/api/bilans/${date}`)).corps.podcast.audio_url, `/audio/${date}.mp3`);
    // Sans marqueur Azure, la priorité d'avant est inchangée (m4a avant mp3).
    fs.rmSync(path.join(t.dossier, 'audio', `${date}.json`));
    assert.equal((await t.get(`/api/bilans/${date}`)).corps.podcast.audio_url, `/audio/${date}.m4a`);
  } finally {
    await t.fermer();
  }
});

test('intégration : génération après l\'import Notion, sans doublon au passage suivant', async () => {
  const MAINTENANT = new Date('2026-12-09T08:00:00+01:00');
  let n = 5000;
  const b = (type, texte) => bloc(uuid(++n), type, texte);
  const notion = fauxNotion([
    { id: uuid(201), titre: 'Mémoire des 7 derniers bilans', parent: null, modifie: '2026-12-09T05:42:00.000Z', blocs: [
      b('heading_2', 'Bilan du mercredi 9 décembre 2026'),
      b('heading_3', 'Sujets traités'), b('bulleted_list_item', 'Météo : 4 à 9 °C, couvert.'),
      b('heading_3', 'Texte du podcast envoyé'), b('paragraph', '§§ Météo'), b('paragraph', 'Bonjour, il fait froid.'),
    ] },
  ]);
  const azure = fauxAzure();
  const fetch = (url, init) => (String(url).includes('tts.speech.microsoft.com') ? azure.fetch(url, init) : notion.fetch(url, init));
  const t = await demarrerApp({ fetch, attenteAzure: attendre }, { SPEECH_KEY: CLE });
  try {
    t.app.reglages.ecrireNotion({ jeton: 'ntn_jeton_de_test_0123456789' });
    t.app.reglages.ecrireBilan({ source: 'notion' });
    await t.app.bilanNotion.synchroniser(MAINTENANT);
    await t.app.audio.passer(MAINTENANT);
    assert.equal(azure.appels.length, 1);
    assert.ok(!azure.appels[0].ssml.includes('§§'), 'balises de rubrique non lues');
    assert.ok(azure.appels[0].ssml.includes('Bonjour, il fait froid.'));
    assert.ok(fs.existsSync(path.join(t.dossier, 'audio', '2026-12-09.mp3')));

    await t.app.bilanNotion.synchroniser(MAINTENANT);
    await t.app.audio.passer(MAINTENANT);
    assert.equal(azure.appels.length, 1, 'bilan relu, texte identique : aucun nouvel appel');
  } finally {
    await t.fermer();
  }
});

test('intégration : une seule génération à la fois', async () => {
  let libere;
  const bloque = new Promise((r) => { libere = r; });
  let simultanes = 0;
  let max = 0;
  const { t, faux } = await appVoix(async () => {
    simultanes++;
    max = Math.max(max, simultanes);
    await bloque;
    simultanes--;
    return null;
  });
  try {
    const hier = partiesParis(new Date(Date.now() - 86_400_000)).date;
    await t.post('/api/bilans', bilan(hier, 'Texte d\'hier.'), { enTetes: t.agents });
    await t.post('/api/bilans', bilan(aujourdhui(), 'Texte du jour.'), { enTetes: t.agents });
    const p = t.app.audio.passer();
    assert.equal(t.app.audio.passer(), p, 'même promesse');
    libere();
    await p;
    assert.equal(max, 1);
    assert.equal(faux.appels.length, 2);
  } finally {
    libere();
    await t.fermer();
  }
});

// ------------------------------------------------------------------ Range (Safari exige les 206)

test('audio : Range 206 (début, fin ouverte, suffixe), 416, HEAD, revalidation sans cache d\'un jour', async () => {
  const t = await demarrerApp();
  try {
    fs.writeFileSync(path.join(t.dossier, 'audio', '2026-12-09.mp3'), Buffer.from('0123456789'));
    const ur = '/audio/2026-12-09.mp3';
    let r = await t.get(ur, { brut: true });
    assert.equal(r.statut, 200);
    assert.equal(r.enTetes.get('accept-ranges'), 'bytes');
    assert.equal(r.enTetes.get('cache-control'), 'no-cache');
    assert.equal(r.enTetes.get('content-type'), 'audio/mpeg');

    r = await t.get(ur, { brut: true, enTetes: { Range: 'bytes=2-4' } });
    assert.equal(r.statut, 206);
    assert.equal(r.texte, '234');
    assert.equal(r.enTetes.get('content-range'), 'bytes 2-4/10');
    assert.equal(r.enTetes.get('content-length'), '3');

    r = await t.get(ur, { brut: true, enTetes: { Range: 'bytes=0-1' } }); // sonde d'Safari
    assert.equal(r.statut, 206);
    assert.equal(r.texte, '01');

    r = await t.get(ur, { brut: true, enTetes: { Range: 'bytes=7-' } });
    assert.equal(r.statut, 206);
    assert.equal(r.texte, '789');
    assert.equal(r.enTetes.get('content-range'), 'bytes 7-9/10');

    r = await t.get(ur, { brut: true, enTetes: { Range: 'bytes=-3' } });
    assert.equal(r.statut, 206);
    assert.equal(r.texte, '789');

    r = await t.get(ur, { brut: true, enTetes: { Range: 'bytes=0-999' } });
    assert.equal(r.statut, 206);
    assert.equal(r.enTetes.get('content-range'), 'bytes 0-9/10');

    r = await t.get(ur, { brut: true, enTetes: { Range: 'bytes=50-60' } });
    assert.equal(r.statut, 416);
    assert.equal(r.enTetes.get('content-range'), 'bytes */10');

    r = await t.requete('HEAD', ur, { brut: true });
    assert.equal(r.statut, 200);
    assert.equal(r.enTetes.get('content-length'), '10');
    assert.equal(r.texte, '');

    const etag = (await t.get(ur, { brut: true })).enTetes.get('etag');
    r = await t.get(ur, { brut: true, enTetes: { 'If-None-Match': etag } });
    assert.equal(r.statut, 304);
  } finally {
    await t.fermer();
  }
});
