// Traitements audio avec ffmpeg : niveau de la voix, préparation du morceau de fond, mélange voix + musique.
import { spawn } from 'node:child_process';

export const NIVEAU_VOIX = -16; // LUFS : volume de la voix (avec et sans musique)
export const NIVEAU_REFERENCE = -9; // LUFS : niveau d'un morceau à « 100 % », pour que le réglage vaille quel que soit le fichier
export const FONDU_DEBUT = 0.5; // secondes
export const MONTEE_FIN = 3; // secondes : la voix finie, la musique remonte
export const COUPE_FIN = 0.5; // puis s'éteint sans claquer
export const NIVEAU_SORTIE = -22; // LUFS : niveau atteint à la fin, sous celui de la voix
export const VERSION_MELANGE = 2; // à augmenter quand le mélange change : les versions existantes sont refaites
const DUREE_MAX_MORCEAU = 900; // secondes gardées d'un morceau (mémoire : la coupe du silence final le charge en entier)
const DELAI_MS = 180_000;
// Voix : le compresseur retient les pointes avant le gain, pour que le limiteur n'ait presque rien à raboter (grésillement).
const COMPRESSEUR_VOIX = 'acompressor=threshold=-16dB:ratio=4:attack=3:release=120:knee=6:detection=peak';
const LIMITEUR_VOIX = 'alimiter=limit=0.84:level=false:attack=5:release=100:latency=true';

/** Lance ffmpeg et rend sa sortie d'erreur (où il écrit mesures et messages). */
export function lancer(bin, args) {
  return new Promise((resolve, reject) => {
    const [commande, ...avant] = Array.isArray(bin) ? bin : [bin || 'ffmpeg'];
    const p = spawn(commande, [...avant, '-hide_banner', '-nostdin', '-y', ...args], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let sortie = '';
    p.stderr.on('data', (d) => { sortie = (sortie + d).slice(-20_000); });
    const minuterie = setTimeout(() => p.kill('SIGKILL'), DELAI_MS);
    p.on('error', (e) => {
      clearTimeout(minuterie);
      reject(new Error(e.code === 'ENOENT' ? "ffmpeg n'est pas installé sur le serveur." : `ffmpeg : ${e.message}`));
    });
    p.on('close', (code) => {
      clearTimeout(minuterie);
      if (code === 0) return resolve(sortie);
      reject(new Error(`ffmpeg a échoué : ${sortie.trim().split('\n').at(-1) ?? code}`));
    });
  });
}

/** { lufs (volume perçu moyen), duree (secondes) } d'un fichier audio, mesuré après `preFiltre` s'il y en a un. */
export async function mesurer(bin, fichier, preFiltre = '') {
  const filtre = [preFiltre, 'ebur128=framelog=verbose'].filter(Boolean).join(',');
  const sortie = await lancer(bin, ['-stats', '-i', fichier, '-vn', '-af', filtre, '-f', 'null', '-']);
  const lufs = Number(/Integrated loudness:\s+I:\s+(-?[\d.]+) LUFS/.exec(sortie)?.[1]);
  const t = [...sortie.matchAll(/time=(\d+):(\d+):([\d.]+)/g)].at(-1);
  const duree = t ? Number(t[1]) * 3600 + Number(t[2]) * 60 + Number(t[3]) : 0;
  if (!Number.isFinite(lufs) || !(duree > 0)) throw new Error('fichier audio illisible.');
  return { lufs, duree };
}

const COUPE_SILENCE = 'silenceremove=start_periods=1:start_threshold=-50dB';
const SANS_SILENCE_AUX_BOUTS = `${COUPE_SILENCE},areverse,${COUPE_SILENCE},areverse`;

/**
 * Voix finale : les sujets (un fichier chacun) sans leurs silences de bord, séparés par `pause` secondes pleines,
 * compressés puis amenés au niveau NIVEAU_VOIX (limiteur contre la saturation). `brut` : la voix entière, pour la mesure
 * (faite après le compresseur, sinon le niveau final dérive).
 */
export async function assemblerVoix(bin, { sujets, brut, sortie, pause }) {
  const { lufs } = await mesurer(bin, brut, COMPRESSEUR_VOIX);
  const filtre = sujets.map((_, i) => `[${i}:a]${SANS_SILENCE_AUX_BOUTS}${i < sujets.length - 1 ? `,apad=pad_dur=${pause}` : ''}[s${i}]`);
  filtre.push(`${sujets.map((_, i) => `[s${i}]`).join('')}concat=n=${sujets.length}:v=0:a=1,`
    + `${COMPRESSEUR_VOIX},volume=${(NIVEAU_VOIX - lufs).toFixed(2)}dB,${LIMITEUR_VOIX}[v]`);
  await lancer(bin, [...sujets.flatMap((f) => ['-i', f]), '-filter_complex', filtre.join(';'), '-map', '[v]',
    '-c:a', 'libmp3lame', '-b:a', '128k', '-f', 'mp3', sortie]);
}

/** Morceau importé → FLAC sans silence au début ni à la fin (boucle sans trou). → { lufs, duree } */
export async function preparerMorceau(bin, entree, sortie) {
  await lancer(bin, ['-t', String(DUREE_MAX_MORCEAU), '-i', entree, '-vn', '-af', SANS_SILENCE_AUX_BOUTS,
    '-ar', '44100', '-ac', '2', '-c:a', 'flac', '-f', 'flac', sortie]);
  return mesurer(bin, sortie);
}

/** Voix + morceau en boucle, à `volume` % ; la voix finie, la musique remonte seule puis s'arrête. */
export async function melanger(bin, { voix, morceau, sortie, volume, lufsMorceau }) {
  const { duree } = await mesurer(bin, voix);
  // Gains en amplitude : sous la voix (réglage de l'utilisateur), puis à la sortie.
  const sous = 10 ** ((NIVEAU_REFERENCE - lufsMorceau) / 20) * (Math.max(volume, 0.1) / 100);
  const sortieForte = 10 ** ((NIVEAU_SORTIE - lufsMorceau) / 20);
  const queue = MONTEE_FIN + COUPE_FIN;
  const gain = `${sous.toFixed(6)}+${(sortieForte - sous).toFixed(6)}*clip((t-${duree.toFixed(3)})/${MONTEE_FIN},0,1)`;
  const filtre = [
    `[0:a]aresample=44100,pan=stereo|c0=c0|c1=c0,apad=pad_dur=${queue}[v]`,
    `[1:a]atrim=duration=${(duree + queue).toFixed(3)},volume='${gain}':eval=frame,afade=t=in:d=${FONDU_DEBUT},`
      + `afade=t=out:st=${(duree + MONTEE_FIN).toFixed(3)}:d=${COUPE_FIN}[m]`,
    '[v][m]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.97:level=false[s]',
  ].join(';');
  await lancer(bin, ['-i', voix, '-stream_loop', '-1', '-i', morceau, '-filter_complex', filtre, '-map', '[s]',
    '-c:a', 'libmp3lame', '-b:a', '128k', '-f', 'mp3', sortie]);
}
