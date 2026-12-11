#!/usr/bin/env node
// Outil de développement : envoie des notes à un serveur Mon matin qui tourne et affiche ce que l'assistant en a fait
// (demandes, actions, ignorées, phrase), pour rejouer des essais réels.
// Usage : node server/outils/essai-assistant.mjs [--url http://127.0.0.1:3080] [--login adresse] [--annuler] "note 1" "note 2" …
//   --login   envoie l'en-tête Tailscale-User-Login (serveur protégé par MONMATIN_LOGINS)
//   --annuler annule chaque note une fois affichée (la base revient comme avant l'essai)
// ATTENTION : les actions sont réelles ; lance-le sur une copie des données.
const args = process.argv.slice(2);
let url = 'http://127.0.0.1:3080';
let login = null;
let annuler = false;
const notes = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--url') url = args[++i];
  else if (args[i] === '--login') login = args[++i];
  else if (args[i] === '--annuler') annuler = true;
  else if (args[i] === '--help' || args[i] === '-h') { console.log('Usage : essai-assistant.mjs [--url URL] [--login ADRESSE] [--annuler] "note" …'); process.exit(0); }
  else notes.push(args[i]);
}
if (!notes.length) { console.error('Aucune note. Usage : essai-assistant.mjs [--url URL] "note 1" "note 2"'); process.exit(2); }

const base = url.replace(/\/+$/, '');
const entetes = { 'Content-Type': 'application/json', ...(login ? { 'Tailscale-User-Login': login } : {}) };
async function appel(methode, chemin, corps) {
  const r = await fetch(base + chemin, { method: methode, headers: entetes, body: corps ? JSON.stringify(corps) : undefined });
  const json = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${methode} ${chemin} : ${r.status} ${json?.erreur ?? ''}`);
  return json;
}

for (const texte of notes) {
  console.log(`\n=== « ${texte} »`);
  try {
    const note = await appel('POST', '/api/notes', { texte });
    if (!note.assistant) { console.log('(Claude non connecté : note gardée pour le bilan, rien fait)'); continue; }
    const debut = Date.now();
    let e;
    do {
      await new Promise((r) => setTimeout(r, 1500));
      e = await appel('GET', `/api/notes/${note.id}/assistant`);
    } while (e.etat === 'en_cours' && Date.now() - debut < 180_000);
    console.log(`état : ${e.etat} (${Math.round((Date.now() - debut) / 1000)} s)${e.erreur ? ` — ${e.erreur}` : ''}`);
    for (const d of e.demandes ?? []) console.log(`  demande [${d.domaine}] ${d.texte}${d.extrait ? `  (extrait : ${d.extrait})` : ''}`);
    for (const a of e.actions ?? []) console.log(`  FAIT      [${a.domaine ?? '-'}] ${a.type} : ${a.libelle}`);
    for (const i of e.ignorees ?? []) console.log(`  IGNORÉ    [${i.domaine ?? '-'}] ${i.type ?? ''} : ${i.raison}`);
    if (e.phrase) console.log(`  phrase    « ${e.phrase} »`);
    if (annuler && e.peut_annuler) {
      const r = await appel('POST', `/api/notes/${note.id}/annuler`, {});
      console.log(`  annulé (${r.etat})`);
    }
  } catch (err) {
    console.log(`  erreur : ${err.message}`);
  }
}
