// Faux exécutable `claude` pour les tests (MONMATIN_CLAUDE_BIN = ["node", ce fichier]).
// Simule `--version`, `auth status` et `-p` (lit le prompt sur l'entrée standard).
// L'état « connecté » est un fichier `connecte` dans FAUX_CLAUDE_DIR.
import fs from 'node:fs';
import path from 'node:path';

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
} else if (args.includes('-p')) {
  let t = '';
  process.stdin.on('data', (d) => { t += d; });
  process.stdin.on('end', () => {
    // Mode assistant (`-p --output-format json`) : FAUX_CLAUDE_REPONSE = fichier dont le contenu devient le champ « result ».
    // FAUX_CLAUDE_TRACE = dossier où écrire les arguments (args.json) et le prompt reçu (prompt.txt).
    if (process.env.FAUX_CLAUDE_TRACE) {
      fs.writeFileSync(path.join(process.env.FAUX_CLAUDE_TRACE, 'args.json'), JSON.stringify(args));
      fs.writeFileSync(path.join(process.env.FAUX_CLAUDE_TRACE, 'prompt.txt'), t);
    }
    // Arbre de décision de l'assistant : FAUX_CLAUDE_REPONSES = fichier JSON { "<NIVEAU>": réponse | [réponse 1, réponse 2…] },
    // lu d'après la ligne « NIVEAU: <nom> » du prompt. Une liste est consommée dans l'ordre (compteur dans <fichier>.<niveau>.n),
    // une chaîne est renvoyée telle quelle (pour simuler du non-JSON). FAUX_CLAUDE_TRACE reçoit aussi appels.jsonl :
    // une ligne { niveau, modele, args, prompt } par appel
    // (modele = valeur de --model : haiku, sonnet, opus…).
    const niveau = /^NIVEAU: (\S+)/m.exec(t)?.[1] ?? null;
    const modele = args.includes('--model') ? args[args.indexOf('--model') + 1] : null;
    if (niveau && process.env.FAUX_CLAUDE_TRACE) {
      fs.appendFileSync(path.join(process.env.FAUX_CLAUDE_TRACE, 'appels.jsonl'), `${JSON.stringify({ niveau, modele, args, prompt: t })}\n`);
    }
    if (process.env.FAUX_CLAUDE_ATTENTE_MS) {
      setTimeout(() => {}, Number(process.env.FAUX_CLAUDE_ATTENTE_MS));
      return;
    }
    if (niveau && args.includes('--output-format') && process.env.FAUX_CLAUDE_REPONSES) {
      const fichierReponses = process.env.FAUX_CLAUDE_REPONSES;
      const table = JSON.parse(fs.readFileSync(fichierReponses, 'utf8'));
      let r = table[niveau];
      if (Array.isArray(r) && r.length && r.every((x) => x && typeof x === 'object' && ('si' in x || 'modele' in x) && 'reponse' in x)) {
        // Appels parallèles d'un même niveau : { si: "texte du prompt", modele: "sonnet", reponse } ; la première entrée dont le texte
        // figure dans le prompt et dont le modèle (--model) correspond gagne (« si » et « modele » sont facultatifs, l'un des deux au moins).
        r = r.find((x) => (x.si === undefined || t.includes(x.si)) && (x.modele === undefined || x.modele === modele))?.reponse;
      } else if (Array.isArray(r)) {
        // Compteur atomique (un fichier créé par appel) : indépendant de l'ordre d'arrivée des processus.
        let n = 0;
        for (;; n++) {
          try { fs.closeSync(fs.openSync(`${fichierReponses}.${niveau}.${n}.n`, 'wx')); break; } catch (e) { if (e.code !== 'EEXIST') throw e; }
        }
        r = r[n];
      }
      if (r === undefined) {
        console.log(JSON.stringify({ type: 'result', subtype: 'error', is_error: true, result: `pas de réponse prévue pour ${niveau}` }));
        return;
      }
      const result = typeof r === 'string' ? r : JSON.stringify(r);
      console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result, num_turns: 1 }));
      return;
    }
    if (args.includes('--output-format') && process.env.FAUX_CLAUDE_REPONSE) {
      const result = fs.readFileSync(process.env.FAUX_CLAUDE_REPONSE, 'utf8');
      console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result, num_turns: 1 }));
      return;
    }
    console.log(`ok (${t.length} caractères)`);
  });
} else {
  console.error('commande inconnue');
  process.exit(2);
}
