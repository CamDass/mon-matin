// Démarrage du serveur « Mon matin ».
// Le fuseau est fixé avant tout calcul de date ; les modules sont chargés ensuite (import dynamique).
process.env.TZ = 'Europe/Paris';

const { lireConfig, chargerEnvLocal } = await import('./src/config.js');
const { creerApp } = await import('./src/app.js');

chargerEnvLocal(); // .env local (ignoré par Git), sans écraser l'environnement déjà défini
const config = lireConfig();
const app = creerApp(config);

try {
  const adresse = await app.demarrer();
  console.log(`Mon matin est démarré (données : ${config.dossierDonnees}).`);
  console.log(`Ouvre http://${adresse.address}:${adresse.port} dans ton navigateur.`);
  if (!config.logins.length) console.log('MONMATIN_LOGINS vide : pas de contrôle de login (mode dev).');
  if (config.icsUrls.length) console.log(`${config.icsUrls.length} flux iCal, rafraîchis toutes les 15 min.`);
} catch (e) {
  console.error(`Démarrage impossible : ${e.message}`);
  process.exit(1);
}

let arret = false;
async function arreter(signal) {
  if (arret) return;
  arret = true;
  console.log(`${signal} reçu : arrêt…`);
  const garde = setTimeout(() => process.exit(1), 10_000);
  garde.unref();
  await app.arreter();
  console.log('Arrêté.');
  process.exit(0);
}
process.on('SIGTERM', () => arreter('SIGTERM'));
process.on('SIGINT', () => arreter('SIGINT'));
