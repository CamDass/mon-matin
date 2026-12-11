// Faux lanceur de bilan (config.lanceurBilan) : imprime les lignes de journal de matin/lancer.mjs,
// note son environnement et ses arguments dans MONMATIN_DATA/faux-lanceur.json, attend FAUX_LANCEUR_MS,
// sort avec FAUX_LANCEUR_CODE.
import fs from 'node:fs';
import path from 'node:path';

const cles = ['MONMATIN_PORT', 'MONMATIN_DATA', 'MONMATIN_JETON_AGENTS', 'MONMATIN_CLAUDE_MODELE', 'MONMATIN_CLAUDE_BIN',
  'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'TZ', 'MONMATIN_NOTION_TOKEN', 'MONMATIN_NOTION_OBJECTIFS',
  'MONMATIN_NOTION_EMPLOI_DU_TEMPS', 'MONMATIN_NOTION_MEMOIRE'];
fs.writeFileSync(path.join(process.env.MONMATIN_DATA, 'faux-lanceur.json'),
  JSON.stringify({ env: Object.fromEntries(cles.map((c) => [c, process.env[c] ?? null])), args: process.argv.slice(2) }));
console.log('=== bilan de test ===');
console.log('[étape] preparation');
console.log(`jeton agents : ${process.env.MONMATIN_JETON_AGENTS}`);
console.log(`notion : ${process.env.MONMATIN_NOTION_TOKEN}`);
console.log('[étape] agents');
await new Promise((r) => setTimeout(r, Number(process.env.FAUX_LANCEUR_MS ?? 100)));
console.log('=== fin ===');
process.exit(Number(process.env.FAUX_LANCEUR_CODE ?? 0));
