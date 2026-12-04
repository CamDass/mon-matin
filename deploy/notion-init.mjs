#!/usr/bin/env node
// Branche Mon matin sur Notion, même pour quelqu'un qui n'a encore rien préparé dans Notion.
//
//   node deploy/notion-init.mjs [--env /etc/mon-matin/env] [--parent <adresse d'une page Notion>]
//
// 1. Vérifie le jeton d'intégration (MONMATIN_NOTION_TOKEN).
// 2. Pages déjà configurées (MONMATIN_NOTION_OBJECTIFS, _EMPLOI_DU_TEMPS, _MEMOIRE) : vérifie qu'elles sont partagées.
// 3. Pages manquantes : reprend une page partagée du même nom (« Objectifs », « Emploi du temps », « Mémoire »),
//    sinon la crée sous la page parente, déjà au bon format.
// 4. Avec --env : écrit les adresses dans le fichier (les autres lignes ne bougent pas). Sinon : les affiche.
// Ne supprime ni ne modifie jamais une page existante.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { clientNotion } from '../server/src/notion.js';
import { PAGES, preparerPagesNotion } from '../server/src/notion-pages.js';

process.env.TZ = 'Europe/Paris';

const args = process.argv.slice(2);
const option = (nom) => { const i = args.indexOf(nom); return i >= 0 ? args[i + 1] : undefined; };
if (args.includes('--aide') || args.includes('-h')) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 12).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(0);
}
const fichierEnv = option('--env');

/** Lit un fichier KEY=VALUE (commentaires et lignes vides ignorés). */
function lireEnv(fichier) {
  const valeurs = {};
  for (const ligne of fs.readFileSync(fichier, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(ligne);
    if (m) valeurs[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return valeurs;
}

/** Remplace (ou ajoute) des variables dans le fichier, sans toucher au reste ni aux droits. */
function ecrireEnv(fichier, changements) {
  let lignes = fs.readFileSync(fichier, 'utf8').split('\n');
  for (const [cle, valeur] of Object.entries(changements)) {
    const i = lignes.findIndex((l) => new RegExp(`^\\s*${cle}\\s*=`).test(l));
    if (i >= 0) lignes[i] = `${cle}=${valeur}`;
    else {
      while (lignes.length && lignes.at(-1) === '') lignes.pop();
      lignes.push(`${cle}=${valeur}`, '');
    }
  }
  fs.writeFileSync(fichier, lignes.join('\n'));
}

const env = { ...process.env, ...(fichierEnv ? lireEnv(fichierEnv) : {}) };
const jeton = env.MONMATIN_NOTION_TOKEN?.trim();
if (!jeton) {
  console.log(`Pas de jeton Notion (MONMATIN_NOTION_TOKEN).
  1. https://www.notion.so/profile/integrations → « Nouvelle intégration » → type Interne, ton espace de travail.
  2. Copie le « Secret » (ntn_…) dans ${fichierEnv ?? '/etc/mon-matin/env'} : MONMATIN_NOTION_TOKEN=…
  3. Dans Notion, crée une page « Mon matin » (ou prends une page existante), ••• → Connexions → ajoute l'intégration.
  4. Relance : node ${path.relative(process.cwd(), fileURLToPath(import.meta.url)) || 'deploy/notion-init.mjs'}${fichierEnv ? ` --env ${fichierEnv}` : ''} --parent <adresse de cette page>`);
  process.exit(2);
}

async function principal() {
const client = clientNotion(jeton);
try {
  const moi = await client.appel('GET', '/users/me');
  console.log(`Jeton Notion valide : intégration « ${moi?.name ?? moi?.bot?.owner?.type ?? '?'} ».`);
} catch (e) {
  console.error(`Jeton Notion refusé : ${e.message}`);
  return 1;
}

async function choisirParent(accessibles) {
  if (!process.stdin.isTTY || !accessibles.length) return null;
  const liste = accessibles.slice(0, 20);
  console.log('\nOù créer les pages manquantes ? Pages partagées avec l\'intégration :');
  liste.forEach((p, i) => console.log(`  ${i + 1}. ${p.titre || '(sans titre)'}`));
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const r = (await rl.question('Numéro (Entrée pour annuler) : ')).trim();
  rl.close();
  return liste[Number(r) - 1]?.id ?? null;
}

const resultat = await preparerPagesNotion({
  client,
  existants: { objectifs: env.MONMATIN_NOTION_OBJECTIFS, emploiDuTemps: env.MONMATIN_NOTION_EMPLOI_DU_TEMPS, memoire: env.MONMATIN_NOTION_MEMOIRE },
  parent: option('--parent') ?? env.MONMATIN_NOTION_PARENT,
  choisirParent,
});

const ETATS = { configuree: 'déjà configurée', trouvee: 'trouvée (même nom)', creee: 'créée' };
const changements = {};
console.log('');
for (const [cle, def] of Object.entries(PAGES)) {
  const p = resultat.pages[cle];
  if (!p) { console.log(`✗ ${def.titre} : non branchée`); continue; }
  console.log(`✓ ${def.titre} : ${ETATS[p.etat]} → ${p.url}`);
  if (p.etat !== 'configuree') changements[def.variable] = p.url;
}
if (resultat.parent && Object.keys(changements).length) changements.MONMATIN_NOTION_PARENT = resultat.parent.replace(/-/g, '');
for (const e of resultat.erreurs) console.log(`! ${e}`);

if (Object.keys(changements).length) {
  if (fichierEnv) {
    ecrireEnv(fichierEnv, changements);
    console.log(`\nAdresses écrites dans ${fichierEnv}. Pour les prendre en compte : systemctl restart mon-matin`);
  } else {
    console.log('\nÀ mettre dans /etc/mon-matin/env :');
    for (const [k, v] of Object.entries(changements)) console.log(`${k}=${v}`);
  }
}
return Object.keys(PAGES).every((c) => resultat.pages[c]) ? 0 : 1;
}

// process.exitCode plutôt que process.exit : sous Windows, sortir pendant qu'une requête se ferme fait planter Node.
process.exitCode = await principal();
