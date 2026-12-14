// Pauses entre les sujets et musique de fond. Les tests de mixage utilisent le vrai ffmpeg (ignorés s'il manque).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { demarrerApp } from './aide.js';
import { decouperSujets, genererAudio, PAUSE_SUJETS_MS, silenceMp3 } from '../src/azure-tts.js';
import { assemblerVoix, mesurer, NIVEAU_VOIX } from '../src/musique-ffmpeg.js';
import { partiesParis } from '../src/bilan-quotidien.js';

const SANS_FFMPEG = spawnSync('ffmpeg', ['-version']).status !== 0 && 'ffmpeg absent';

test('sujets : les balises séparent, sinon les paragraphes', () => {
  assert.deepEqual(decouperSujets('Vendredi.\n\n§§ METEO\n\nIl fait froid.\n\nCouvre-toi.\n\n§§ MONDE\n\n§ Ukraine\n\nDeux points.'),
    ['Vendredi.', 'Il fait froid.\n\nCouvre-toi.', 'Deux points.']);
  assert.deepEqual(decouperSujets('Un.\r\n\r\nDeux.'), ['Un.', 'Deux.']);
});

test('voix Azure : un mp3 par sujet, et une pause de silence entre deux', async () => {
  const ssml = [];
  const fetch = async (url, init) => {
    ssml.push(init.body);
    return new Response(Buffer.from(`[${ssml.length}]`), { headers: { 'Content-Type': 'audio/mpeg' } });
  };
  const r = await genererAudio(['Premier sujet.', 'Second sujet.'], { cle: 'cle-de-test-0123456789', fetch });
  assert.equal(ssml.length, 2);
  assert.deepEqual(r.sujets.map(String), ['[1]', '[2]']);
  assert.deepEqual(r.mp3, Buffer.concat([Buffer.from('[1]'), silenceMp3(PAUSE_SUJETS_MS), Buffer.from('[2]')]));
});

const son = (fichier, filtre, duree) => execFileSync('ffmpeg',
  ['-v', 'error', '-y', '-f', 'lavfi', '-i', `${filtre}:d=${duree}`, '-ar', '24000', '-ac', '1', '-b:a', '160k', fichier]);

test('silence MP3 : trames de 480 octets (24 kHz, 160 kbit/s) de 24 ms', () => {
  const s = silenceMp3(PAUSE_SUJETS_MS);
  assert.equal(s.length, Math.ceil(PAUSE_SUJETS_MS / 24) * 480);
  for (const debut of [0, 480, s.length - 480]) assert.deepEqual([...s.subarray(debut, debut + 4)], [0xff, 0xf3, 0xe4, 0xc4]);
});

test('silence MP3 : ffmpeg le lit avec la durée attendue', { skip: SANS_FFMPEG }, async () => {
  const t = await demarrerApp();
  try {
    const f = path.join(t.dossier, 'silence.mp3');
    fs.writeFileSync(f, silenceMp3(PAUSE_SUJETS_MS));
    const { duree } = await mesurer('ffmpeg', f);
    assert.ok(Math.abs(duree - 2.016) < 0.03, `durée ${duree}`);
  } finally {
    await t.fermer();
  }
});

test('voix : silences de bord retirés, 2 s pleines entre les sujets', { skip: SANS_FFMPEG }, async () => {
  const t = await demarrerApp();
  try {
    const sujets = [1, 2].map((i) => path.join(t.dossier, `s${i}.mp3`));
    for (const f of sujets) execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=3', '-af', 'adelay=800,apad=pad_dur=1',
      '-ar', '24000', '-ac', '1', f]);
    const sortie = path.join(t.dossier, 'voix.mp3');
    await assemblerVoix('ffmpeg', { sujets, brut: sujets[0], sortie, pause: 2 });
    const { duree } = await mesurer('ffmpeg', sortie);
    assert.ok(Math.abs(duree - 8) < 0.2, `durée ${duree} (3 + 2 + 3 attendus)`);
  } finally {
    await t.fermer();
  }
});

test('voix : le niveau est visé après le compresseur, même sur une voix forte', { skip: SANS_FFMPEG }, async () => {
  const t = await demarrerApp();
  try {
    // Sinus proche de 0 dBFS : le compresseur retire une dizaine de dB, que le gain doit rendre.
    const forte = path.join(t.dossier, 'forte.mp3');
    son(forte, 'aevalsrc=0.9*sin(2*PI*300*t)', 4);
    const sortie = path.join(t.dossier, 'voix.mp3');
    await assemblerVoix('ffmpeg', { sujets: [forte], brut: forte, sortie, pause: 2 });
    const { lufs } = await mesurer('ffmpeg', sortie);
    // Marge de 1 LU : l'encodeur MP3 retire à lui seul environ 0,5 dB.
    assert.ok(Math.abs(lufs - NIVEAU_VOIX) < 1, `${lufs} LUFS`);
  } finally {
    await t.fermer();
  }
});

test('musique : import, version avec musique qui remonte à la fin, volume, retrait', { skip: SANS_FFMPEG }, async () => {
  const t = await demarrerApp();
  try {
    const date = partiesParis(new Date()).date;
    await t.post('/api/bilans', { date, genere_le: `${date}T06:00:00`, podcast: { texte: 'Bonjour.' } }, { enTetes: t.agents });
    son(path.join(t.dossier, 'audio', `${date}.mp3`), 'sine=f=300', 8);
    const morceau = path.join(t.dossier, 'morceau.mp3');
    son(morceau, 'sine=f=800', 3); // plus court que la voix : joué en boucle
    const envoyer = (corps, type = 'audio/mpeg') => fetch(`${t.base}/api/reglages/musique?nom=fond.mp3`, { method: 'POST', headers: { 'Content-Type': type }, body: corps });

    assert.equal((await t.get(`/api/bilans/${date}`)).corps.podcast.audio_musique_url, undefined);
    assert.equal((await envoyer(Buffer.alloc(4000), 'audio/mpeg')).status, 400);
    assert.equal((await envoyer(fs.readFileSync(morceau), 'text/plain')).status, 415);
    const r = await envoyer(fs.readFileSync(morceau));
    assert.equal(r.status, 200);
    const etat = await r.json();
    assert.deepEqual([etat.nom, etat.volume], ['fond.mp3', 2]);

    await t.app.musique.fini();
    const podcast = (await t.get(`/api/bilans/${date}`)).corps.podcast;
    assert.equal(podcast.audio_url, `/audio/${date}.mp3`);
    assert.match(podcast.audio_musique_url, new RegExp(`^/audio/${date}\\.musique\\.mp3\\?v=\\d+$`));
    assert.equal((await t.get(podcast.audio_musique_url, { brut: true })).statut, 200);
    const voix = await mesurer('ffmpeg', path.join(t.dossier, 'audio', `${date}.mp3`));
    const mix = await mesurer('ffmpeg', path.join(t.dossier, 'audio', `${date}.musique.mp3`));
    assert.ok(Math.abs(mix.duree - voix.duree - 3.5) < 0.2, `${mix.duree} contre ${voix.duree}`);
    // La voix finie, la musique seule monte.
    const niveau = async (de, a) => (await mesurer('ffmpeg', path.join(t.dossier, 'audio', `${date}.musique.mp3`),
      `atrim=start=${voix.duree + de}:end=${voix.duree + a}`)).lufs;
    const [debut, fin] = [await niveau(0.1, 0.9), await niveau(2.1, 2.9)];
    assert.ok(fin > debut + 2 && fin > -28, `montée : ${debut} puis ${fin} LUFS`);

    assert.equal((await t.put('/api/reglages/musique', { volume: 50 })).statut, 400);
    assert.equal((await t.put('/api/reglages/musique', { volume: 3 })).corps.volume, 3);
    await t.app.musique.fini();
    assert.ok((await t.get(`/api/bilans/${date}`)).corps.podcast.audio_musique_url);

    assert.equal((await t.del('/api/reglages/musique')).corps.nom, null);
    assert.equal((await t.get(`/api/bilans/${date}`)).corps.podcast.audio_musique_url, undefined);
    assert.equal(fs.existsSync(path.join(t.dossier, 'audio', `${date}.musique.mp3`)), false);
  } finally {
    await t.app.musique.fini();
    await t.fermer();
  }
});
