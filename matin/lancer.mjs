#!/usr/bin/env node
// Bilan du matin, de bout en bout : préparation → agents Claude → dépôt dans l'appli → podcast audio.
// Remplace lancer.sh ; marche sous Windows, macOS et Linux. Lancé chaque jour par le serveur de l'appli
// (voir server/src/bilan-quotidien.js) ; à la main :
//   node matin/lancer.mjs [AAAA-MM-JJ] [--sans-voix] [--voix-seule]
// Variables : MONMATIN_PORT, MONMATIN_DATA, MONMATIN_JETON_AGENTS, MONMATIN_CLAUDE_MODELE (défaut sonnet),
// MONMATIN_CLAUDE_BIN, MONMATIN_CLAUDE_DELAI (défaut 75m), MONMATIN_VOIX_DELAI (défaut 150m),
// CLAUDE_CODE_OAUTH_TOKEN ou ANTHROPIC_API_KEY (sinon la session Claude Code de la machine).
// Le journal est écrit dans DONNEES/matin/DATE/journal.txt et sur la sortie standard. Les lignes
// « [étape] preparation|agents|depot|voix » indiquent où en est le bilan.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { envSansNotion, lireBinClaude, spawnClaude, tuer } from '../server/src/claude.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTILS = 'Read,Write,Edit,Glob,Grep,WebSearch,WebFetch,Task,Agent,Bash(node tools/valider.mjs:*),PowerShell(node tools/valider.mjs:*)';
const NODE = [process.execPath, '--disable-warning=ExperimentalWarning'];
const TRENTE_JOURS_MS = 30 * 24 * 3600 * 1000;

/** Date AAAA-MM-JJ du jour à Paris. */
function dateParis() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
const heureParis = () => new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date());

/** « 75m », « 4h », « 90s », « 120 » (secondes) → millisecondes. */
function duree(texte, defaut) {
  const m = /^\s*(\d+)\s*([smh]?)\s*$/.exec(texte ?? '');
  if (!m) return defaut;
  return Number(m[1]) * { '': 1, s: 1, m: 60, h: 3600 }[m[2]] * 1000;
}

let date = dateParis();
let voix = true;
let etapeClaude = true;
for (const a of process.argv.slice(2)) {
  if (a === '--sans-voix') voix = false;
  else if (a === '--voix-seule') etapeClaude = false;
  else if (/^\d{4}-\d{2}-\d{2}$/.test(a)) date = a;
  else {
    console.error(`argument inconnu : ${a}\nusage : node matin/lancer.mjs [AAAA-MM-JJ] [--sans-voix] [--voix-seule]`);
    process.exit(2);
  }
}

const env = process.env;
const donnees = env.MONMATIN_DATA?.trim() ? path.resolve(REPO, env.MONMATIN_DATA.trim()) : path.join(REPO, 'data');
const travail = path.join(donnees, 'matin', date);
fs.mkdirSync(travail, { recursive: true });
const journal = path.join(travail, 'journal.txt');
const envEnfants = { ...env, MONMATIN_DATA: donnees };
// Claude et ses agents ne reçoivent jamais la configuration Notion : seule la préparation (preparer.mjs) la lit.
const envClaudeSeul = envSansNotion(envEnfants);

let finDeLigne = true;
function ecrire(texte) {
  if (!texte) return;
  process.stdout.write(texte);
  try { fs.appendFileSync(journal, texte); } catch { /* disque plein : on continue */ }
  finDeLigne = texte.endsWith('\n');
}
function log(ligne) {
  ecrire(`${finDeLigne ? '' : '\n'}${ligne}\n`);
}
const etape = (nom) => log(`[étape] ${nom}`);

/**
 * Lance un processus, recopie sa sortie dans le journal, attend sa fin.
 * → code de sortie (124 si le délai est dépassé, 127 si le lancement échoue).
 */
function courir({ cmd, args, cwd, delaiMs, entree, claude = false }) {
  return new Promise((resolve) => {
    const options = { cwd, env: claude ? envClaudeSeul : envEnfants, stdio: [entree === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], windowsHide: true };
    let enfant;
    try {
      enfant = claude ? spawnClaude(lireBinClaude(env.MONMATIN_CLAUDE_BIN), args, options) : spawn(cmd, args, options);
    } catch (e) {
      log(`lancement impossible : ${e.message}`);
      return resolve(127);
    }
    let delaiDepasse = false;
    const minuteur = delaiMs ? setTimeout(() => { delaiDepasse = true; log(`délai de ${Math.round(delaiMs / 60000)} min dépassé : arrêt`); tuer(enfant); }, delaiMs) : null;
    enfant.stdout.on('data', (d) => ecrire(d.toString('utf8')));
    enfant.stderr.on('data', (d) => ecrire(d.toString('utf8')));
    enfant.on('error', (e) => { log(`lancement impossible : ${e.message}`); clearTimeout(minuteur); resolve(127); });
    enfant.on('close', (code) => { clearTimeout(minuteur); resolve(delaiDepasse ? 124 : (code ?? 1)); });
    if (entree !== undefined) {
      enfant.stdin.on('error', () => {});
      enfant.stdin.end(entree);
    }
  });
}

/** Ménage : dossiers de travail de plus de 30 jours. */
function menage() {
  const racine = path.join(donnees, 'matin');
  try {
    for (const e of fs.readdirSync(racine, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const chemin = path.join(racine, e.name);
      if (Date.now() - fs.statSync(chemin).mtimeMs > TRENTE_JOURS_MS) fs.rmSync(chemin, { recursive: true, force: true });
    }
  } catch { /* rien à nettoyer */ }
}

log(`=== bilan du ${date}, début ${heureParis()} ===`);
let code = 0;

if (etapeClaude) {
  etape('preparation');
  code = await courir({ cmd: NODE[0], args: [...NODE.slice(1), path.join(REPO, 'matin', 'preparer.mjs'), travail, date] });
  if (code !== 0) {
    log(`préparation en échec (code ${code}) : bilan abandonné`);
    process.exit(code);
  }

  // Agents : Claude Code en mode non interactif, outils limités au strict nécessaire. Le prompt passe par
  // l'entrée standard (plus sûr que la ligne de commande, surtout sous Windows).
  etape('agents');
  fs.rmSync(path.join(travail, 'travail', 'sorties'), { recursive: true, force: true });
  fs.mkdirSync(path.join(travail, 'travail', 'sorties'), { recursive: true });
  const routine = fs.readFileSync(path.join(REPO, 'agents', 'ROUTINE.md'), 'utf8');
  const sortieAgents = await courir({
    claude: true,
    args: ['-p', '--model', env.MONMATIN_CLAUDE_MODELE?.trim() || 'sonnet', '--permission-mode', 'acceptEdits',
      '--allowedTools', OUTILS, '--max-turns', '300', '--output-format', 'text'],
    cwd: travail,
    entree: routine,
    delaiMs: duree(env.MONMATIN_CLAUDE_DELAI, 75 * 60_000),
  });
  if (sortieAgents !== 0) log(`agents : sortie en erreur (${sortieAgents}), on tente quand même le dépôt`);

  etape('depot');
  code = await courir({ cmd: NODE[0], args: [...NODE.slice(1), path.join(REPO, 'matin', 'publier.mjs'), travail] });
  if (code !== 0) log(`dépôt en échec (code ${code})`);
}

if (voix && code === 0) {
  etape('voix');
  if (fs.existsSync(path.join(REPO, 'voix', 'preset.json'))) {
    const c = await courir({ cmd: NODE[0], args: [...NODE.slice(1), path.join(REPO, 'matin', 'voix.mjs'), date], delaiMs: duree(env.MONMATIN_VOIX_DELAI, 150 * 60_000) });
    if (c !== 0) log(`voix : échec (${c}), le bilan reste lisible et lu par la voix du téléphone`);
  } else {
    log('voix : pas de voix/preset.json, podcast audio non généré');
  }
}

menage();
log(`=== fin ${heureParis()} ===`);
process.exit(code);
