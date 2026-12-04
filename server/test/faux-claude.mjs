// Faux exécutable `claude` pour les tests (MONMATIN_CLAUDE_BIN = ["node", ce fichier]).
// Simule `--version`, `auth status`, `auth login --claudeai` (imprime l'adresse puis lit un code sur l'entrée
// standard ; le bon code est « bon-code ») et `-p` (lit le prompt sur l'entrée standard).
// L'état « connecté » est un fichier `connecte` dans FAUX_CLAUDE_DIR.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const args = process.argv.slice(2);
const dossier = process.env.FAUX_CLAUDE_DIR;
const fichier = dossier ? path.join(dossier, 'connecte') : null;

if (args[0] === '--version') {
  console.log('9.9.9 (Claude Code)');
} else if (args[0] === 'auth' && args[1] === 'status') {
  const connecte = !!(process.env.CLAUDE_CODE_OAUTH_TOKEN || process.env.ANTHROPIC_API_KEY || (fichier && fs.existsSync(fichier)));
  console.log(JSON.stringify({
    loggedIn: connecte,
    authMethod: connecte ? 'claude.ai' : 'none',
    email: 'faux@example.org',
    orgName: 'Organisation de test',
    ...(connecte ? { subscriptionType: 'pro' } : {}),
  }, null, 2));
} else if (args[0] === 'auth' && args[1] === 'login') {
  console.log("If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true&client_id=faux&state=abc123");
  process.stdout.write('Paste code here if prompted > ');
  const lecteur = readline.createInterface({ input: process.stdin });
  lecteur.once('line', (ligne) => {
    if (ligne.trim() === 'bon-code') {
      if (fichier) fs.writeFileSync(fichier, '1');
      console.log('\nLogin successful');
      process.exit(0);
    }
    console.error(`\nInvalid code ${ligne.trim()}`);
    process.exit(1);
  });
} else if (args.includes('-p')) {
  let t = '';
  process.stdin.on('data', (d) => { t += d; });
  process.stdin.on('end', () => { console.log(`ok (${t.length} caractères)`); });
} else {
  console.error('commande inconnue');
  process.exit(2);
}
