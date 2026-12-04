#!/usr/bin/env node
// Podcast audio du bilan : texte → voix (Voice Studio en local, ou ElevenLabs), contrôle qualité,
// assemblage, conversion, dépôt dans MONMATIN_DATA/audio/AAAA-MM-JJ.<ext> (lu par l'appli).
// Usage : node matin/voix.mjs <AAAA-MM-JJ | fichier-texte> [--sortie fichier] [--preset voix/preset.json]
//
// Préréglage (voix/preset.json, écrit par la session de réglage de la voix) :
//   { "fournisseur": "voicestudio", "url": "http://voicestudio:3900", "language": "French",
//     "instruct": "...", "seed": 303, "speed": 0.93, "num_step": 32, "guidance_scale": 2,
//     "reference": "reference.wav", "reference_texte": "…", "verifier": true, ... }
//   { "fournisseur": "elevenlabs", "voice_id": "...", "model_id": "eleven_multilingual_v2",
//     "voice_settings": { ... } }  (clé : ELEVENLABS_API_KEY)
// Sur le serveur, MONMATIN_VOIX_URL (et MONMATIN_VOIX_CLE) l'emportent sur l'URL du préréglage.
process.env.TZ = 'Europe/Paris';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const args = process.argv.slice(2);
const option = (nom) => { const i = args.indexOf(nom); return i >= 0 ? args.splice(i, 2)[1] : null; };
const fichierPreset = option('--preset') ?? path.join(RACINE, 'voix', 'preset.json');
const sortieForcee = option('--sortie');
const cible = args[0];
if (!cible) {
  console.error('Usage : node matin/voix.mjs <AAAA-MM-JJ | fichier-texte> [--sortie fichier] [--preset fichier]');
  process.exit(2);
}
if (!fs.existsSync(fichierPreset)) {
  console.error(`pas de préréglage de voix (${fichierPreset}) : podcast audio non généré`);
  process.exit(3);
}
const preset = JSON.parse(fs.readFileSync(fichierPreset, 'utf8'));
const dossierPreset = path.dirname(fichierPreset);
const journal = (m) => console.log(`[voix] ${m}`);

// ------------------------------------------------------------------ Texte

async function lireTexte() {
  if (/^\d{4}-\d{2}-\d{2}$/.test(cible)) {
    const rep = await fetch(`http://127.0.0.1:${env.MONMATIN_PORT || 3080}/api/bilans/${cible}`, {
      headers: { Authorization: `Bearer ${env.MONMATIN_JETON_AGENTS ?? ''}` }, signal: AbortSignal.timeout(20_000),
    });
    if (!rep.ok) throw new Error(`bilan du ${cible} introuvable (HTTP ${rep.status})`);
    const b = await rep.json();
    if (!b.podcast?.texte) throw new Error(`le bilan du ${cible} n'a pas de texte de podcast`);
    return b.podcast.texte;
  }
  return fs.readFileSync(cible, 'utf8');
}

/** Corrections de prononciation : matin/prononciation.json puis voix/prononciation.json. */
function prononcer(texte) {
  let t = texte;
  for (const f of [path.join(RACINE, 'matin', 'prononciation.json'), path.join(dossierPreset, 'prononciation.json')]) {
    if (!fs.existsSync(f)) continue;
    for (const [mot, dit] of Object.entries(JSON.parse(fs.readFileSync(f, 'utf8')))) {
      if (mot.startsWith('_')) continue;
      const echappe = mot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      t = t.replace(new RegExp(`(?<![\\p{L}\\d])${echappe}(?![\\p{L}\\d])`, 'giu'), dit);
    }
  }
  return t;
}

/** Découpe en morceaux de phrases entières (≤ max caractères), paragraphes respectés. */
function decouper(texte, max = 500) {
  const morceaux = [];
  for (const para of texte.split(/\n\s*\n/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean)) {
    const phrases = para.match(/[^.!?…]+[.!?…]+["»”)]*\s*|[^.!?…]+$/g) ?? [para];
    let courant = '';
    for (const ph of phrases) {
      if (courant && (courant + ph).length > max) { morceaux.push({ texte: courant.trim(), finParagraphe: false }); courant = ''; }
      courant += ph;
    }
    if (courant.trim()) morceaux.push({ texte: courant.trim(), finParagraphe: true });
  }
  return morceaux;
}

// ------------------------------------------------------------------ WAV

function lireWav(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('réponse audio non WAV');
  let pos = 12;
  let fmt = null;
  let data = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    let taille = buf.readUInt32LE(pos + 4);
    if (id === 'data' && (taille === 0 || pos + 8 + taille > buf.length)) taille = buf.length - pos - 8;
    if (id === 'fmt ') fmt = { canaux: buf.readUInt16LE(pos + 10), frequence: buf.readUInt32LE(pos + 12), bits: buf.readUInt16LE(pos + 22) };
    if (id === 'data') data = buf.subarray(pos + 8, pos + 8 + taille);
    pos += 8 + taille + (taille % 2);
  }
  if (!fmt || !data) throw new Error('WAV incomplet');
  return { ...fmt, data };
}

function ecrireWav(fmt, morceaux) {
  const data = Buffer.concat(morceaux);
  const h = Buffer.alloc(44);
  const octets = fmt.bits / 8;
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(fmt.canaux, 22);
  h.writeUInt32LE(fmt.frequence, 24); h.writeUInt32LE(fmt.frequence * fmt.canaux * octets, 28);
  h.writeUInt16LE(fmt.canaux * octets, 32); h.writeUInt16LE(fmt.bits, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const silence = (fmt, ms) => Buffer.alloc(Math.round((fmt.frequence * ms) / 1000) * fmt.canaux * (fmt.bits / 8));

// ------------------------------------------------------------------ Contrôle qualité

const normaliser = (t) => t.toLocaleLowerCase('fr').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z\s]/g, ' ');

/** Part des mots porteurs (≥ 4 lettres, hors nombres) du texte retrouvés dans la transcription. */
function couverture(texte, transcription) {
  const vus = new Set(normaliser(transcription).split(/\s+/).filter(Boolean));
  const mots = normaliser(texte).split(/\s+/).filter((m) => m.length >= 4);
  if (!mots.length) return 1;
  const prefixe = (m) => m.slice(0, 5);
  const prefixes = new Set([...vus].map(prefixe));
  const trouves = mots.filter((m) => vus.has(m) || prefixes.has(prefixe(m))).length;
  return trouves / mots.length;
}

// ------------------------------------------------------------------ Fournisseurs

const urlVS = () => (env.MONMATIN_VOIX_URL || preset.url || 'http://127.0.0.1:3900').replace(/\/$/, '');
/** Clé de l'API Voice Studio (OMNIVOICE_API_KEY du conteneur Voice Studio), si définie. */
const cleVS = () => (env.MONMATIN_VOIX_CLE ? { Authorization: `Bearer ${env.MONMATIN_VOIX_CLE}` } : {});

async function voiceStudio(texte, graine) {
  const f = new FormData();
  f.set('text', texte);
  f.set('language', preset.language ?? 'French');
  for (const k of ['instruct', 'num_step', 'guidance_scale', 'speed', 't_shift', 'denoise', 'effect_preset', 'profile_id', 'engine',
    'preset_voice', 'ref_text', 'class_temperature', 'position_temperature', 'layer_penalty_factor']) {
    if (preset[k] !== undefined && preset[k] !== null) f.set(k, String(preset[k]));
  }
  if (graine !== undefined && graine !== null) f.set('seed', String(graine));
  if (preset.reference) {
    const ref = path.resolve(dossierPreset, preset.reference);
    f.set('ref_audio', new Blob([fs.readFileSync(ref)], { type: 'audio/wav' }), path.basename(ref));
    if (preset.reference_texte) f.set('ref_text', preset.reference_texte);
  }
  f.set('max_chunk_chars', '0');
  const rep = await fetch(`${urlVS()}/generate`, { method: 'POST', headers: cleVS(), body: f, signal: AbortSignal.timeout(60 * 60 * 1000) });
  if (!rep.ok) throw new Error(`Voice Studio : HTTP ${rep.status} ${(await rep.text()).slice(0, 300)}`);
  return Buffer.from(await rep.arrayBuffer());
}

async function transcrire(wav) {
  const f = new FormData();
  f.set('file', new Blob([wav], { type: 'audio/wav' }), 'morceau.wav');
  f.set('model', 'whisper-1');
  f.set('language', 'fr');
  const rep = await fetch(`${urlVS()}/v1/audio/transcriptions`, { method: 'POST', headers: cleVS(), body: f, signal: AbortSignal.timeout(30 * 60 * 1000) });
  if (!rep.ok) throw new Error(`transcription : HTTP ${rep.status}`);
  return (await rep.json()).text ?? '';
}

async function elevenLabs(texte, precedent, suivant) {
  if (!env.ELEVENLABS_API_KEY) throw new Error('ELEVENLABS_API_KEY absente');
  const q = new URLSearchParams({ output_format: preset.output_format ?? 'mp3_44100_128' });
  const rep = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(preset.voice_id)}?${q}`, {
    method: 'POST',
    headers: { 'xi-api-key': env.ELEVENLABS_API_KEY, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({
      text: texte,
      model_id: preset.model_id ?? 'eleven_multilingual_v2',
      language_code: preset.language_code ?? 'fr',
      voice_settings: preset.voice_settings,
      previous_text: precedent || undefined,
      next_text: suivant || undefined,
      seed: preset.seed ?? undefined,
    }),
    signal: AbortSignal.timeout(5 * 60 * 1000),
  });
  if (!rep.ok) throw new Error(`ElevenLabs : HTTP ${rep.status} ${(await rep.text()).slice(0, 300)}`);
  return Buffer.from(await rep.arrayBuffer());
}

// ------------------------------------------------------------------ Sortie

function ffmpeg() {
  const r = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  return r.status === 0;
}

function deposer(source, extSource, date) {
  const dossierAudio = path.join(path.resolve(RACINE, env.MONMATIN_DATA || 'data'), 'audio');
  fs.mkdirSync(dossierAudio, { recursive: true });
  let fichier = source;
  let ext = extSource;
  const voulu = sortieForcee ? path.extname(sortieForcee).slice(1).toLowerCase() : 'm4a';
  if (extSource === 'wav' && voulu === 'm4a' && ffmpeg()) {
    const m4a = source.replace(/\.wav$/, '.m4a');
    const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', source, '-c:a', 'aac', '-b:a', '80k', '-movflags', '+faststart', m4a]);
    if (r.status === 0) { fichier = m4a; ext = 'm4a'; } else journal('conversion m4a ratée, WAV gardé');
  }
  const final = sortieForcee ?? path.join(dossierAudio, `${date}.${ext}`);
  const tmp = `${final}.tmp`;
  fs.copyFileSync(fichier, tmp);
  fs.renameSync(tmp, final);
  if (!sortieForcee) {
    for (const autre of ['m4a', 'mp3', 'opus', 'ogg', 'wav']) {
      const f = path.join(dossierAudio, `${date}.${autre}`);
      if (autre !== ext && fs.existsSync(f)) fs.rmSync(f);
    }
  }
  return final;
}

// ------------------------------------------------------------------ Principal

const t0 = Date.now();
const texte = prononcer(await lireTexte());
const morceaux = decouper(texte, preset.taille_morceau ?? (preset.fournisseur === 'elevenlabs' ? 2000 : 500));
const date = /^\d{4}-\d{2}-\d{2}$/.test(cible) ? cible : new Date().toISOString().slice(0, 10);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-matin-voix-'));
journal(`${morceaux.length} morceaux, fournisseur ${preset.fournisseur ?? 'voicestudio'}`);

try {
  let resultat;
  if (preset.fournisseur === 'elevenlabs') {
    const mp3 = [];
    for (let i = 0; i < morceaux.length; i++) {
      mp3.push(await elevenLabs(morceaux[i].texte, morceaux[i - 1]?.texte, morceaux[i + 1]?.texte));
      journal(`morceau ${i + 1}/${morceaux.length} OK`);
    }
    const f = path.join(tmpDir, 'podcast.mp3');
    fs.writeFileSync(f, Buffer.concat(mp3));
    resultat = deposer(f, 'mp3', date);
  } else {
    const essais = Math.max(1, preset.essais ?? 4);
    const seuil = preset.seuil_couverture ?? 0.8;
    const verifier = preset.verifier !== false;
    let fmt = null;
    const pcm = [];
    for (let i = 0; i < morceaux.length; i++) {
      let meilleur = null;
      for (let k = 0; k < essais; k++) {
        const graine = preset.seed !== undefined && preset.seed !== null ? Number(preset.seed) + k * 7919 : undefined;
        const wav = lireWav(await voiceStudio(morceaux[i].texte, graine));
        let score = 1;
        if (verifier) {
          try { score = couverture(morceaux[i].texte, await transcrire(ecrireWav(wav, [wav.data]))); } catch (e) { journal(`contrôle impossible (${e.message})`); }
        }
        if (!meilleur || score > meilleur.score) meilleur = { wav, score };
        if (score >= seuil) break;
        journal(`morceau ${i + 1} : couverture ${(score * 100).toFixed(0)} %, nouvelle prise`);
      }
      if (meilleur.score < seuil) journal(`morceau ${i + 1} gardé à ${(meilleur.score * 100).toFixed(0)} % (meilleure prise)`);
      fmt ??= meilleur.wav;
      if (meilleur.wav.frequence !== fmt.frequence || meilleur.wav.bits !== fmt.bits) throw new Error('format audio variable entre morceaux');
      pcm.push(meilleur.wav.data, silence(fmt, morceaux[i].finParagraphe ? 650 : 250));
      journal(`morceau ${i + 1}/${morceaux.length} OK (${(meilleur.score * 100).toFixed(0)} %)`);
    }
    const f = path.join(tmpDir, 'podcast.wav');
    fs.writeFileSync(f, ecrireWav(fmt, pcm));
    resultat = deposer(f, 'wav', date);
  }
  journal(`podcast prêt : ${resultat} en ${Math.round((Date.now() - t0) / 1000)} s`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
