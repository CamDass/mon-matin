// Essai de la voix Azure : une phrase courte → essai-voix.mp3 dans le dossier des données.
// Usage : npm run essai:voix   (SPEECH_KEY et SPEECH_REGION dans l'environnement ou dans .env à la racine)
import fs from 'node:fs';
import path from 'node:path';
import { RACINE, chargerEnvLocal, lireConfig } from '../src/config.js';
import { ErreurAzure, genererAudio } from '../src/azure-tts.js';

chargerEnvLocal();
const config = lireConfig();
const a = config.azure;
const PHRASE = 'Bonjour, ceci est un essai de la voix du bilan.';

if (!a.cle) {
  console.error("SPEECH_KEY est absente. Mets-la dans .env (à la racine du projet, ignoré par Git) ou dans l'environnement, puis relance.");
  process.exit(1);
}

const debut = Date.now();
try {
  const r = await genererAudio(PHRASE, {
    cle: a.cle, region: a.region, voix: a.voix, voixRepli: a.voixRepli, maxCaracteres: a.maxCaracteres,
    journal: (m) => console.log(`  ${m}`),
  });
  fs.mkdirSync(config.dossierDonnees, { recursive: true });
  const sortie = path.join(config.dossierDonnees, 'essai-voix.mp3');
  fs.writeFileSync(sortie, r.mp3);
  console.log(`Voix utilisée : ${r.voix}${r.voix !== a.voix ? ' (voix de repli)' : ''}`);
  console.log(`Région : ${a.region}`);
  console.log(`Taille : ${r.mp3.length} octets`);
  console.log(`Durée de la requête : ${((Date.now() - debut) / 1000).toFixed(1)} s`);
  console.log(`Fichier : ${path.relative(RACINE, sortie) || sortie}`);
} catch (e) {
  console.error(`Échec : ${e instanceof ErreurAzure ? e.message : `erreur inattendue (${e.message})`}`);
  process.exit(1);
}
