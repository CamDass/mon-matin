// Point d'entrée de `npm test` (node --test server/test/) : Node résout le dossier vers ce fichier,
// qui charge tous les fichiers *.test.js du dossier dans l'ordre alphabétique.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ici = path.dirname(fileURLToPath(import.meta.url));
for (const f of fs.readdirSync(ici).filter((n) => n.endsWith('.test.js')).sort()) {
  await import(pathToFileURL(path.join(ici, f)).href);
}
