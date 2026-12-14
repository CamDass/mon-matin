// Notifications : chiffrement Web Push, routes, planificateur. Aucun appel réseau (faux service de push).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { demarrerApp } from './aide.js';
import { RACINE } from '../src/config.js';
import { chiffrer, estServicePush, genererVapid, jetonVapid } from '../src/push.js';
import { messageMotivation } from '../src/notifications-messages.js';
import { nomAppareil, tirerMoments } from '../src/notifications.js';
import { enregistrerTravail } from '../src/planning.js';
import { ecrireParametre } from '../src/db.js';

const deB64 = (s) => Buffer.from(s, 'base64url');
const hmac = (cle, d) => crypto.createHmac('sha256', cle).update(d).digest();
const JOUR = '2026-12-14'; // un lundi
const a = (heure, date = JOUR) => new Date(`${date}T${heure}:00+01:00`);

function dechiffrer(corps, { privee, publique, auth }) {
  const sel = corps.subarray(0, 16);
  const longueur = corps[20];
  const emetteur = corps.subarray(21, 21 + longueur);
  const reste = corps.subarray(21 + longueur);
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(deB64(privee));
  const prkCle = hmac(deB64(auth), ecdh.computeSecret(emetteur));
  const ikm = hmac(prkCle, Buffer.concat([Buffer.from('WebPush: info\0'), deB64(publique), emetteur, Buffer.from([1])]));
  const prk = hmac(sel, ikm);
  const d = crypto.createDecipheriv('aes-128-gcm', hmac(prk, 'Content-Encoding: aes128gcm\0\x01').subarray(0, 16),
    hmac(prk, 'Content-Encoding: nonce\0\x01').subarray(0, 12));
  d.setAuthTag(reste.subarray(-16));
  const clair = Buffer.concat([d.update(reste.subarray(0, -16)), d.final()]);
  assert.equal(clair.at(-1), 2);
  return clair.subarray(0, -1).toString('utf8');
}

/** Faux navigateur abonné : clés réelles, pour déchiffrer ce que le serveur envoie. */
function fauxAbonne(nom = 'abc') {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const publique = ecdh.getPublicKey().toString('base64url');
  const auth = crypto.randomBytes(16).toString('base64url');
  return {
    privee: ecdh.getPrivateKey().toString('base64url'),
    publique,
    auth,
    abonnement: { endpoint: `https://web.push.apple.com/${nom}`, keys: { p256dh: publique, auth } },
  };
}

async function monter() {
  const recus = [];
  const service = { statut: 201 };
  const t = await demarrerApp({
    fetch: async (url, init) => {
      recus.push({ url, init });
      return { status: service.statut };
    },
  });
  const abonne = fauxAbonne();
  t.app.notifications.abonner(abonne.abonnement, { agent: 'iPhone', origine: 'https://exemple.ts.net' });
  ecrireParametre(t.db, 'cours', { lundi: [] });
  const lus = () => recus.map((r) => JSON.parse(dechiffrer(r.init.body, abonne)));
  return { t, recus, service, abonne, lus };
}

const seulement = (t, type, extra = {}) => t.app.notifications.ecrireReglages({
  motivation: { actif: false }, bilan: { actif: false }, echeances: { actif: false }, retard: { actif: false },
  [type]: { actif: true, ...extra },
});

const tache = (db, id, titre, echeance = null) => db.prepare(
  "INSERT INTO taches (id, titre, priorite, echeance, cree_le) VALUES (?, ?, 'important', ?, ?)",
).run(id, titre, echeance, `${JOUR}T00:00:00+01:00`);

/** Passe le planificateur chaque minute entre deux heures ; renvoie les envois avec leur minute. */
async function derouler(app, de, jusqua) {
  const envois = [];
  for (let m = de * 60; m < jusqua * 60; m++) {
    const heure = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    for (const message of await app.notifications.verifier(a(heure))) envois.push({ minute: m, heure, ...message });
  }
  return envois;
}

test('push : chiffrement identique à l’exemple de la RFC 8291', () => {
  const corps = chiffrer('When I grow up, I want to be a watermelon', {
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  }, { sel: deB64('DGv6ra1nlYgDCS1FRnbzlw'), privee: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' });
  assert.equal(corps.toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_'
    + 'yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('push : jeton VAPID signé et destiné au service', () => {
  const vapid = genererVapid();
  const [entete, corps, signature] = jetonVapid('https://web.push.apple.com/x/y', vapid, 'https://exemple.ts.net', 0).split('.');
  const point = deB64(vapid.publique);
  const cle = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } });
  assert.ok(crypto.verify('sha256', Buffer.from(`${entete}.${corps}`), { key: cle, dsaEncoding: 'ieee-p1363' }, deB64(signature)));
  assert.deepEqual(JSON.parse(deB64(corps)), { aud: 'https://web.push.apple.com', exp: 43200, sub: 'https://exemple.ts.net' });
});

test('push : seuls les services des navigateurs sont acceptés', () => {
  for (const ok of ['https://web.push.apple.com/a', 'https://fcm.googleapis.com/fcm/send/a', 'https://updates.push.services.mozilla.com/a', 'https://db5p.notify.windows.com/w/?token=a']) {
    assert.ok(estServicePush(ok), ok);
  }
  for (const non of ['http://web.push.apple.com/a', 'https://192.168.1.1/a', 'https://push.apple.com.pirate.test/a', 'https://fcm.googleapis.com:8443/a', 'n’importe quoi']) {
    assert.ok(!estServicePush(non), non);
  }
});

test('messages : sujet tiré des projets et des tâches, rien à dire sans eux', () => {
  const projet = { id: 'p1', titre: 'HTB', avancement: 0, prochaine_action: null, maj_le: a('08:00').toISOString() };
  const m = messageMotivation({ projets: [projet], maintenant: a('10:00'), hasard: () => 0 });
  assert.equal(m.corps, 'Le projet HTB attend toujours.');
  assert.equal(m.url, './#/projets/p1');
  assert.equal(messageMotivation({ projets: [{ ...projet, titre: 'Projet HTB' }], hasard: () => 0 }).corps, 'Projet HTB attend toujours.');
  assert.equal(messageMotivation({}), null);
});

test('moments : nombre demandé, espacés ; nom d’appareil lisible', () => {
  const candidats = Array.from({ length: 300 }, (_, i) => 600 + i);
  const choisis = tirerMoments({ candidats, nombre: 3, hasard: () => 0 });
  assert.deepEqual(choisis, [600, 660, 720]);
  assert.equal(tirerMoments({ candidats: [600, 610], nombre: 3 }).length, 1);
  assert.equal(nomAppareil('Mozilla/5.0 (Windows NT 10.0) Chrome/140 Safari/537 Edg/140'), 'PC Windows (Edge)');
});

test('routes : réglages, abonnement contrôlé, essai, appareil périmé retiré', async () => {
  const { t, recus, service, abonne, lus } = await monter();
  try {
    let r = await t.get('/api/notifications');
    assert.equal(r.statut, 200);
    assert.equal(deB64(r.corps.cle_publique).length, 65);
    assert.equal(r.corps.reglages.motivation.par_jour, 2);
    assert.equal(r.corps.appareils.length, 1);
    assert.ok(!r.texte.includes(abonne.abonnement.endpoint) && !r.texte.includes(abonne.auth), 'aucun secret renvoyé');

    r = await t.put('/api/notifications', { motivation: { par_jour: 4 }, retard: { actif: false } });
    assert.equal(r.corps.reglages.motivation.par_jour, 4);
    assert.equal(r.corps.reglages.motivation.debut, '09:00');
    assert.equal(r.corps.reglages.retard.actif, false);
    for (const faux of [{ motivation: { par_jour: 9 } }, { echeances: { heure: '25:00' } }, { motivation: { debut: '20:00', fin: '10:00' } }, { motivation: { debut: '02:00', fin: '08:00' } }, { actif: 'oui' }, { pendant_activite: 1 }]) {
      assert.equal((await t.put('/api/notifications', faux)).statut, 400, JSON.stringify(faux));
    }

    // Toutes les heures, tant que le début précède la fin dans une journée de 6 h à 6 h.
    for (const [debut, fin] of [['22:00', '02:00'], ['06:00', '06:00'], ['05:00', '06:00']]) {
      assert.equal((await t.put('/api/notifications', { motivation: { debut, fin } })).statut, 200, `${debut}-${fin}`);
    }
    assert.equal((await t.put('/api/notifications', { echeances: { heure: '01:30' }, pendant_activite: true })).corps.reglages.pendant_activite, true);

    const autre = fauxAbonne('autre');
    assert.equal((await t.post('/api/notifications/abonnement', { ...autre.abonnement, endpoint: 'https://192.168.1.10/x' })).statut, 400);
    assert.equal((await t.post('/api/notifications/abonnement', { ...autre.abonnement, keys: { p256dh: 'abc', auth: 'def' } })).statut, 400);
    const sansJson = await fetch(`${t.base}/api/notifications/abonnement`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(autre.abonnement) });
    assert.equal(sansJson.status, 415);
    r = await t.post('/api/notifications/abonnement', autre.abonnement);
    assert.equal(r.corps.appareils.length, 2);
    r = await t.del(`/api/notifications/appareils/${r.corps.id}`);
    assert.equal(r.corps.appareils.length, 1);

    r = await t.post('/api/notifications/essai', {});
    assert.equal(r.corps.envoyes, 1);
    assert.equal(lus()[0].titre, 'Notification d’essai');
    assert.match(recus[0].init.headers.Authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/);

    service.statut = 410;
    r = await t.post('/api/notifications/essai', {});
    assert.equal(r.corps.envoyes, 0);
    assert.equal(r.corps.erreurs.length, 1);
    assert.equal(r.corps.appareils.length, 0);
    assert.equal((await t.post('/api/notifications/essai', {})).statut, 409);
  } finally {
    await t.fermer();
  }
});

test('motivation : le bon nombre, jamais pendant le travail, son trajet ou un événement', async () => {
  const { t } = await monter();
  try {
    seulement(t, 'motivation', { par_jour: 4 });
    tache(t.db, 't1', 'Réviser');
    enregistrerTravail(t.db, { plages: [{ date: JOUR, debut: '09:00', fin: '15:00' }], aJour: JOUR });
    t.db.prepare("INSERT INTO evenements (id, titre, date, debut, fin, source) VALUES ('e1', 'Dentiste', ?, '17:00', '18:00', 'manuel')").run(JOUR);
    for (let essai = 0; essai < 3; essai++) {
      ecrireParametre(t.db, 'notifications_journee', null);
      const envois = await derouler(t.app, 0, 24);
      assert.ok(envois.length >= 1 && envois.length <= 4, `envois : ${envois.length}`);
      for (const e of envois) {
        const libre = (e.minute >= 930 && e.minute < 1020) || (e.minute >= 1080 && e.minute < 1260);
        assert.ok(libre, `envoi à ${e.heure}`);
        assert.match(e.corps, /Réviser/);
      }
      envois.slice(1).forEach((e, i) => assert.ok(e.minute - envois[i].minute >= 60));
    }
  } finally {
    await t.fermer();
  }
});

test('échéances et retard : une fois par jour, après le travail', async () => {
  const { t, lus } = await monter();
  try {
    seulement(t, 'echeances');
    t.app.notifications.ecrireReglages({ retard: { actif: true, heure: '10:00' } });
    tache(t.db, 't1', 'Rendre le dossier', JOUR);
    tache(t.db, 't2', 'Appeler la banque', '2026-12-15');
    tache(t.db, 't3', 'Payer la facture', '2026-12-11');
    enregistrerTravail(t.db, { plages: [{ date: JOUR, debut: '09:00', fin: '12:00' }], aJour: JOUR });
    const envois = await derouler(t.app, 7, 22);
    assert.deepEqual(envois.map((e) => [e.heure, e.tag]), [['12:30', 'retard'], ['18:00', 'echeances']]);
    assert.equal(envois[0].corps, '« Payer la facture » : 3 jours de retard.');
    assert.equal(envois[1].corps, 'Aujourd’hui : « Rendre le dossier ». Demain : « Appeler la banque ».');
    assert.equal(lus().length, 2);
  } finally {
    await t.fermer();
  }
});

test('pendant une activité : attend par défaut, envoie si on l’autorise', async () => {
  const { t } = await monter();
  try {
    seulement(t, 'echeances', { heure: '10:00' });
    tache(t.db, 't1', 'Rendre le dossier', JOUR);
    enregistrerTravail(t.db, { plages: [{ date: JOUR, debut: '09:00', fin: '18:00' }], aJour: JOUR });
    assert.equal((await t.app.notifications.verifier(a('10:00'))).length, 0);
    t.app.notifications.ecrireReglages({ pendant_activite: true });
    assert.equal((await t.app.notifications.verifier(a('10:01'))).length, 1);
  } finally {
    await t.fermer();
  }
});

test('journée de 6 h à 6 h : la nuit compte pour la veille', async () => {
  const { t } = await monter();
  try {
    seulement(t, 'echeances', { heure: '01:00' });
    tache(t.db, 't1', 'Rendre le dossier', JOUR);
    // 00:30 le 15 : encore la journée du 14, avant l'heure réglée.
    assert.equal((await t.app.notifications.verifier(a('00:30', '2026-12-15'))).length, 0);
    const [m] = await t.app.notifications.verifier(a('01:00', '2026-12-15'));
    assert.equal(m.corps, 'Aujourd’hui : « Rendre le dossier ».');

    seulement(t, 'motivation', { par_jour: 1, debut: '23:00', fin: '02:00' });
    ecrireParametre(t.db, 'notifications_journee', null);
    const envois = [];
    for (const [date, heures] of [[JOUR, ['23']], ['2026-12-15', ['00', '01', '02', '03']]]) {
      for (const h of heures) {
        for (let min = 0; min < 60; min++) {
          const heure = `${h}:${String(min).padStart(2, '0')}`;
          if ((await t.app.notifications.verifier(a(heure, date))).length) envois.push(heure);
        }
      }
    }
    assert.equal(envois.length, 1);
    assert.ok(envois[0] >= '23:00' || envois[0] < '02:00', envois[0]);
  } finally {
    await t.fermer();
  }
});

test('bilan : attend l’audio 20 minutes au plus, une seule fois, rien si déjà lu', async () => {
  const { t } = await monter();
  try {
    seulement(t, 'bilan', { heure: '07:00' });
    const ajouter = (date, luLe = null) => t.db.prepare("INSERT INTO bilans (date, contenu, recu_le, lu_le) VALUES (?, '{}', ?, ?)").run(date, `${date}T06:30:00+01:00`, luLe);
    t.app.audio.etatAudio = () => 'en_preparation';
    ajouter(JOUR);
    let envois = await derouler(t.app, 6, 9);
    assert.deepEqual(envois.map((e) => [e.heure, e.corps]), [['07:00', 'Il n’y a plus qu’à le lire.']]);

    const demain = '2026-12-15';
    ajouter(demain);
    assert.equal((await t.app.notifications.verifier(a('07:05', demain))).length, 0);
    const audio = path.join(t.dossier, 'audio');
    fs.writeFileSync(path.join(audio, `${demain}.mp3`), 'x');
    fs.writeFileSync(path.join(audio, `${demain}.json`), '{}');
    envois = await t.app.notifications.verifier(a('07:10', demain));
    assert.equal(envois[0].corps, 'Il n’y a plus qu’à l’écouter.');

    ajouter('2026-12-16', '2026-12-16T06:45:00+01:00');
    assert.equal((await t.app.notifications.verifier(a('07:30', '2026-12-16'))).length, 0);
  } finally {
    await t.fermer();
  }
});

test('service worker : affiche la notification reçue et ouvre la bonne page', async () => {
  const ecouteurs = {};
  const affichees = [];
  const ouvertes = [];
  const self = {
    addEventListener: (type, fn) => { ecouteurs[type] = fn; },
    registration: { scope: 'https://exemple.ts.net/', showNotification: async (titre, options) => affichees.push({ titre, ...options }) },
    clients: { matchAll: async () => [], openWindow: async (u) => ouvertes.push(u) },
  };
  vm.runInNewContext(fs.readFileSync(path.join(RACINE, 'web', 'sw.js'), 'utf8'), { self, URL });
  let attente;
  const waitUntil = (p) => { attente = p; };
  ecouteurs.push({ data: { json: () => ({ titre: 'T', corps: 'C', url: './#/projets/p1' }) }, waitUntil });
  await attente;
  assert.deepEqual([affichees[0].titre, affichees[0].body], ['T', 'C']);
  ecouteurs.notificationclick({ notification: { close() {}, data: affichees[0].data }, waitUntil });
  await attente;
  assert.deepEqual(ouvertes, ['https://exemple.ts.net/#/projets/p1']);
});

test('sans appareil ou notifications coupées : rien n’est préparé', async () => {
  const { t, recus } = await monter();
  try {
    tache(t.db, 't1', 'Réviser', JOUR);
    t.app.notifications.ecrireReglages({ actif: false });
    assert.equal((await derouler(t.app, 8, 22)).length, 0);
    assert.equal(recus.length, 0);
  } finally {
    await t.fermer();
  }
});
