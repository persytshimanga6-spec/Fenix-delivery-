// Tests des codes postaux de la RDC : chargement du fichier, listes en cascade, recherche inverse, réservation, étiquette, suivi.
// Avec le VRAI fichier (src/data/fenix-postal-codes-rdc-seed.sql) : nombres exacts et parcours du brief.
// Sans lui : petit extrait de test (test/fixtures/postal-mini.sql), même format.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL = path.join(here, '..', 'src', 'data', 'fenix-postal-codes-rdc-seed.sql');
const real = fs.existsSync(REAL);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenix-postal-'));
Object.assign(process.env, { DATA_DIR: dir, NO_LISTEN: '1', SEED_DEMO: '1', NODE_ENV: 'test', ADMIN_PHONE: '0800000000', ADMIN_PASSWORD: 'admin123',
  POSTAL_SEED_FILE: real ? REAL : path.join(here, 'fixtures', 'postal-mini.sql') });
const { app } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const postal = await import('../src/postal.js');
const server = app.listen(0);
const base = `http://localhost:${server.address().port}`;
const call = async (method, url, body, cookie) => {
  const r = await fetch(base + url, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const ct = r.headers.get('content-type') || '';
  return { status: r.status, data: ct.includes('json') ? await r.json() : await r.text(), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
};
const ok = async (...a) => { const r = await call(...a); if (r.status >= 400) throw new Error(`${a[0]} ${a[1]} → ${r.status} ${JSON.stringify(r.data)}`); return r.data; };

let passed = 0;
const check = async (name, fn) => { await fn(); passed++; console.log(`  ✓ ${name}`); };
const seen = []; // valeurs exactes vues, pour le rapport
try {
  console.log(real ? 'Codes postaux : VRAI fichier ocpt.cd' : 'Codes postaux : petit extrait de test (le vrai fichier n’est pas encore dans le dépôt)');
  await check('fichier chargé ; relancer le chargement ne crée rien', async () => {
    const n = postal.postalCounts();
    if (real) assert.deepEqual(n, { provinces: 26, villes: 166, quartiers: 2123 });
    seen.push(`base : ${n.provinces} provinces, ${n.villes} villes, ${n.quartiers} quartiers`);
    postal.loadPostalSeed(process.env.POSTAL_SEED_FILE, { force: true, log: () => {} });
    postal.loadPostalSeed(process.env.POSTAL_SEED_FILE, { force: true, log: () => {} });
    assert.deepEqual(postal.postalCounts(), n);
    const dupIds = db.prepare('SELECT COUNT(*) - COUNT(DISTINCT id) d FROM postal_quartiers').get().d;
    assert.equal(dupIds, 0);
    assert.equal(db.prepare("SELECT typeof(code_postal) t FROM postal_quartiers LIMIT 1").get().t, 'text'); // code en texte
  });
  await check('sécurité : un fichier qui touche une autre table est refusé', async () => {
    assert.throws(() => postal.checkSeedSql("DROP TABLE users;"), /users/);
    assert.throws(() => postal.checkSeedSql("INSERT INTO shipments VALUES (1);"), /shipments/);
    assert.throws(() => postal.checkSeedSql("ATTACH DATABASE 'x' AS y;"), /interdite/);
    postal.checkSeedSql("INSERT OR IGNORE INTO postal_quartiers (nom) VALUES ('DROP TABLE users');"); // texte entre apostrophes : sans danger
  });
  const pathTo = async (prov, ville, commune) => {
    const provs = await ok('GET', '/api/postal/provinces');
    const p = provs.find((x) => x.nom === prov); assert.ok(p, prov);
    const vs = await ok('GET', `/api/postal/villes?province=${p.code}`);
    const v = vs.find((x) => x.nom === ville); assert.ok(v, ville);
    const cs = await ok('GET', `/api/postal/communes?ville=${v.id}`);
    assert.ok(cs.includes(commune), commune);
    const qs = await ok('GET', `/api/postal/quartiers?ville=${v.id}&commune=${encodeURIComponent(commune)}`);
    return { p, vs, v, cs, qs };
  };
  let citeVerte;
  await check('parcours Kinshasa : Kinshasa → Kinshasa → SELEMBAO → CITE-VERTE → 1016020', async () => {
    const r = await pathTo('Kinshasa', 'Kinshasa', 'SELEMBAO');
    assert.equal(r.p.code, '10'); assert.deepEqual(r.vs.map((x) => x.nom), ['Kinshasa']); // une seule ville
    citeVerte = r.qs.find((q) => q.nom === 'CITE-VERTE');
    assert.equal(citeVerte.code_postal, '1016020');
    seen.push(`Kinshasa → Kinshasa → SELEMBAO → CITE-VERTE = ${citeVerte.code_postal}`);
  });
  await check('les 4 codes vérifiés', async () => {
    for (const [code, q, c] of [['1016020', 'CITE-VERTE', 'SELEMBAO'], ['1018011', 'ADOULA', 'BANDALUNGWA'], ['1003101', 'LEMERA', 'GOMBE'], ['1022091', 'MATONGE II', 'KALAMU']]) {
      const r = await ok('GET', `/api/postal/code/${code}`);
      assert.ok(r.some((x) => x.quartier === q && x.commune === c && x.province === 'Kinshasa'), code);
      seen.push(`${code} → ${r.map((x) => `${x.quartier}, ${x.commune}`).join(' / ')}`);
    }
  });
  await check('hors Kinshasa : Haut-Katanga → Lubumbashi → ANNEXE → KALEBUKA → 7110100', async () => {
    const r = await pathTo('Haut-Katanga', 'Lubumbashi', 'ANNEXE');
    if (real) assert.equal(r.vs.length, 8);
    const k = r.qs.find((q) => q.nom === 'KALEBUKA');
    assert.equal(k.code_postal, '7110100');
    seen.push(`Haut-Katanga : ${r.vs.length} villes ; Lubumbashi → ANNEXE → KALEBUKA = ${k.code_postal}`);
  });
  await check('cas (a) : 4505050 → 2 résultats, TSHUAPA à Ikela ET à Monkoto', async () => {
    const r = await ok('GET', '/api/postal/code/4505050');
    assert.equal(r.length, 2);
    assert.deepEqual(r.map((x) => `${x.quartier} (${x.ville})`).sort(), ['TSHUAPA (Ikela)', 'TSHUAPA (Monkoto)']);
    seen.push(`4505050 → ${r.map((x) => `${x.quartier} à ${x.ville}`).join(' ET ')}`);
    assert.deepEqual(await ok('GET', '/api/postal/code/0000000'), []);
  });
  await check('cas (b) : Kwilu → Gungu → GUNGU : « GUNGU — 3203011 » et « GUNGU — 3203020 »', async () => {
    const r = await pathTo('Kwilu', 'Gungu', 'GUNGU');
    const labels = r.qs.filter((q) => q.nom === 'GUNGU').map((q) => q.label);
    assert.deepEqual(labels, ['GUNGU — 3203011', 'GUNGU — 3203020']);
    assert.ok(r.qs.filter((q) => q.nom !== 'GUNGU').every((q) => q.label === q.nom)); // les autres : le nom seul
    seen.push(`Gungu / GUNGU : ${labels.join(' ; ')}`);
  });
  await check('Kamina : quartiers dont le nom est un numéro, affichés tels quels', async () => {
    const v = db.prepare("SELECT id FROM postal_villes WHERE nom = 'Kamina'").get();
    const names = db.prepare("SELECT DISTINCT nom FROM postal_quartiers WHERE ville_id = ? AND nom GLOB '[0-9]*'").all(v.id).map((x) => x.nom);
    assert.ok(names.includes('14'));
    seen.push(`Kamina, noms numériques : ${names.join(', ')}`);
  });

  console.log('Codes postaux : réservation, étiquette, suivi');
  const book = { sender_nom: 'Tshimanga', sender_postnom: 'Tshimena', sender_prenom: 'Persy', sender_phone: '0817777777', from_commune: 'Lemba', from_landmark: 'Arrêt Righini',
    recipient_nom: 'Kabila', recipient_postnom: 'Mbuyi', recipient_prenom: 'Paul', recipient_phone: '0818888888', recipient_email: 'paul@exemple.com',
    to_commune: 'Selembao', to_landmark: 'Près de l’école', to_lat: -4.38, to_lng: 15.27, size: 'petit', pay_method: 'mpesa', payment_ref: 'MP-1' };
  let trk;
  await check('réservation complète avec CITE-VERTE : code 1016020 enregistré, sur l’étiquette et la page de suivi', async () => {
    const r = await ok('POST', '/api/book', { ...book, to_quartier_id: citeVerte.id });
    trk = r.tracking;
    const s = db.prepare('SELECT to_postal_code, to_quartier, to_postal_commune, to_ville, to_province FROM shipments WHERE tracking = ?').get(trk);
    assert.deepEqual(s, { to_postal_code: '1016020', to_quartier: 'CITE-VERTE', to_postal_commune: 'SELEMBAO', to_ville: 'Kinshasa', to_province: 'Kinshasa' });
    const admin = (await call('POST', '/api/login', { phone: '0800000000', password: 'admin123' })).cookie;
    const lbl = await call('GET', `/etiquette/${trk}`, null, admin);
    assert.match(lbl.data, /Code postal 1016020/); assert.match(lbl.data, /Quartier CITE-VERTE/);
    const t = await ok('GET', `/api/track/${trk}?phone=8888`);
    assert.equal(t.to_postal_code, '1016020'); assert.equal(t.to_quartier, 'CITE-VERTE');
    assert.equal((await ok('GET', `/api/track/${trk}`)).to_postal_code, undefined); // sans la preuve : pas d'adresse
    seen.push(`réservation ${trk} : étiquette « Code postal 1016020 », suivi to_postal_code = ${t.to_postal_code}`);
  });
  await check('refus clairs : quartier inconnu, hors Kinshasa, commune différente', async () => {
    const bad = await call('POST', '/api/book', { ...book, to_quartier_id: 999999 });
    assert.equal(bad.status, 400); assert.match(bad.data.error, /Quartier inconnu/);
    const kal = db.prepare("SELECT id FROM postal_quartiers WHERE nom = 'KALEBUKA'").get();
    const out = await call('POST', '/api/book', { ...book, to_quartier_id: kal.id });
    assert.equal(out.status, 400); assert.match(out.data.error, /hors Kinshasa/);
    const adoula = db.prepare("SELECT id FROM postal_quartiers WHERE code_postal = '1018011'").get();
    const mism = await call('POST', '/api/book', { ...book, to_quartier_id: adoula.id });
    assert.equal(mism.status, 400); assert.match(mism.data.error, /BANDALUNGWA, pas Selembao/);
  });
  await check('Lingwala et Kisenso (ocpt.cd : LINGAWALA, KINSENSO) : acceptés, plus de refus à tort', async () => {
    assert.equal(postal.communeKey('LINGAWALA'), postal.communeKey('Lingwala')); assert.equal(postal.communeKey('KINSENSO'), postal.communeKey('Kisenso'));
    // chaque commune de Kinshasa sur ocpt.cd a son équivalent Fenix
    const fenix = db.prepare('SELECT name FROM communes').all().map((x) => postal.communeKey(x.name));
    const ocpt = db.prepare("SELECT DISTINCT commune FROM postal_quartiers WHERE province_code = '10'").all().map((x) => x.commune);
    assert.deepEqual(ocpt.filter((c) => !fenix.includes(postal.communeKey(c))), []);
    for (const [commune, fen, lat, lng] of [['LINGAWALA', 'Lingwala', -4.322, 15.298], ['KINSENSO', 'Kisenso', -4.42, 15.34]]) {
      const q = db.prepare("SELECT id, nom, code_postal FROM postal_quartiers WHERE province_code = '10' AND commune = ? ORDER BY id LIMIT 1").get(commune);
      const r = await ok('POST', '/api/book', { ...book, to_commune: fen, to_lat: lat, to_lng: lng, to_quartier_id: q.id });
      const s = db.prepare('SELECT to_postal_code, to_postal_commune FROM shipments WHERE tracking = ?').get(r.tracking);
      assert.deepEqual(s, { to_postal_code: q.code_postal, to_postal_commune: commune });
      seen.push(`${fen} : quartier ${q.nom} (${commune}) → ${q.code_postal}, réservation acceptée`);
    }
  });
  await check('ancien colis sans code postal : étiquette, suivi et livreur normaux, sans erreur', async () => {
    const r = await ok('POST', '/api/book', book); // sans quartier, comme avant
    assert.equal(db.prepare('SELECT to_postal_code FROM shipments WHERE tracking = ?').get(r.tracking).to_postal_code, null);
    const admin = (await call('POST', '/api/login', { phone: '0800000000', password: 'admin123' })).cookie;
    const lbl = await call('GET', `/etiquette/${r.tracking}`, null, admin);
    assert.equal(lbl.status, 200); assert.ok(!/Code postal/.test(lbl.data));
    const t = await ok('GET', `/api/track/${r.tracking}?phone=8888`); assert.equal(t.to_postal_code, null);
  });
  console.log('\nValeurs vues :\n  ' + seen.join('\n  '));
  console.log(`\nCodes postaux : ${passed} contrôles réussis${real ? '' : ' (extrait de test)'}.`);
} catch (e) {
  console.error('\nÉCHEC :', e.message);
  process.exitCode = 1;
} finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
