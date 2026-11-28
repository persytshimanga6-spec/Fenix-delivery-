// Test du nettoyage automatique des notifications (plus de 30 jours). Base temporaire, rien n'est touché.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenix-clean-'));
Object.assign(process.env, { DATA_DIR: dir, NO_LISTEN: '1', SEED_DEMO: '1', NODE_ENV: 'test', ADMIN_PHONE: '0800000000', ADMIN_PASSWORD: 'admin123' });
await import('../src/server.js');
const { db } = await import('../src/db.js');
const { purgeNotifications } = await import('../src/cleanup.js');

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log(`  ✓ ${name}`); };
try {
  const add = (days, msg) => {
    db.prepare("INSERT INTO notifications (channel, to_addr, message, created_at) VALUES ('sms', '0810000000', ?, datetime('now', ?))").run(msg, `-${days} days`);
    db.prepare("INSERT INTO sms_log (phone, message, created_at) VALUES ('0810000000', ?, datetime('now', ?))").run(msg, `-${days} days`);
  };
  add(31, 'vieille'); add(10, 'récente'); add(0, 'aujourd’hui');
  db.prepare("INSERT INTO notifications (channel, to_addr, subject, message, created_at) VALUES ('email', 'a@b.cd', 'Reçu', 'vieil e-mail', datetime('now', '-45 days'))").run();
  // données métier, même très anciennes, pour vérifier qu'elles ne bougent pas
  const agency = db.prepare('SELECT id FROM agencies ORDER BY id').get().id;
  const sale = db.prepare("INSERT INTO sales (agency_id, user_id, total_fc, pay_method, created_at) VALUES (?, 1, 5000, 'cash', datetime('now','-90 days'))").run(agency).lastInsertRowid;
  db.prepare("INSERT INTO cash (holder_type, holder_id, sale_id, kind, method, amount_fc, created_at) VALUES ('agence', ?, ?, 'vente', 'cash', 5000, datetime('now','-90 days'))").run(agency, sale);
  const count = () => Object.fromEntries(['shipments', 'sales', 'sale_items', 'cash', 'closings', 'users', 'merchants', 'products', 'stock', 'agencies', 'payouts']
    .map((t) => [t, db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n]));
  const before = count();
  const logs = [];
  check('plus de 30 jours effacé (notifications + sms_log), 10 jours et aujourd’hui gardés', () => {
    const n = purgeNotifications(30, (l) => logs.push(l));
    assert.deepEqual(n, { notifications: 2, sms_log: 1 });
    const left = db.prepare('SELECT message FROM notifications ORDER BY id').all().map((x) => x.message);
    assert.ok(left.includes('récente') && left.includes('aujourd’hui') && !left.includes('vieille') && !left.includes('vieil e-mail'));
    assert.deepEqual(db.prepare('SELECT message FROM sms_log ORDER BY id').all().map((x) => x.message).filter((m) => ['vieille', 'récente', 'aujourd’hui'].includes(m)), ['récente', 'aujourd’hui']);
    assert.match(logs[0], /2 notification\(s\) et 1 ligne\(s\) SMS effacée\(s\)/);
  });
  check('deuxième nettoyage de suite : aucune erreur, rien à effacer', () => {
    assert.deepEqual(purgeNotifications(30, (l) => logs.push(l)), { notifications: 0, sms_log: 0 });
  });
  check('colis, ventes, caisse, clients, vendeurs, chauffeurs : intacts (même vieux de 90 jours)', () => {
    assert.deepEqual(count(), before);
    assert.ok(db.prepare('SELECT 1 FROM sales WHERE id = ?').get(sale));
  });
  check('règle de date : 29 jours reste, 31 jours part', () => {
    add(29, 'limite-29'); add(31, 'limite-31');
    purgeNotifications(30, () => {});
    const left = db.prepare('SELECT message FROM notifications').all().map((x) => x.message);
    assert.ok(left.includes('limite-29') && !left.includes('limite-31'));
  });
  console.log(`\nNettoyage des notifications : ${passed} contrôles réussis.`);
} catch (e) {
  console.error('\nÉCHEC :', e.message);
  process.exitCode = 1;
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
