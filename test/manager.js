// Rôle « Manager » (gérant d'agence), remise réglée sur le produit, Journal d'activité.
// Base temporaire : rien n'est touché sur le serveur. Lancement : node test/manager.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenix-mgr-'));
Object.assign(process.env, { DATA_DIR: dir, NO_LISTEN: '1', SEED_DEMO: '1', NODE_ENV: 'test', ADMIN_PHONE: '0800000000', ADMIN_PASSWORD: 'admin123' });
const { app } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { purgeNotifications } = await import('../src/cleanup.js');

const server = app.listen(0);
const base = `http://localhost:${server.address().port}`;
const client = () => {
  let cookie = '';
  const call = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, data: ct.includes('json') ? await res.json() : await res.text() };
  };
  const ok = async (...a) => { const r = await call(...a); if (r.status >= 400) throw new Error(`${a[0]} ${a[1]} → ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
  return { call, ok, login: (phone, password) => call('POST', '/api/login', { phone, password }) };
};
let passed = 0;
const values = [];
const check = async (name, fn) => { await fn(); passed++; console.log(`  ✓ ${name}`); };
const code = (r) => r.status;

try {
  const owner = client(), jean = client(), marie = client(), agent = client(), pub = client();
  await owner.login('0800000000', 'admin123');
  await agent.login('0830000001', 'demo123');
  const other = (await agent.ok('GET', '/api/agency/info')).agency; // agence de démo (une AUTRE agence)
  await owner.ok('PUT', '/api/admin/seller-pin', { pin: '2468' });
  const ngafula = (await owner.ok('POST', '/api/admin/agencies', { name: 'fenix mot ngafula', kind: 'agence', commune: 'Mont-Ngafula',
    address: 'Av. de l’Université 45, Q. Kimbwala, Mont-Ngafula', email: 'Ngafula@Fenix.cd', phone: '+243 812 345 678' })).id;
  let jeanId, marieId, savon;

  console.log('Coordonnées de l’agence');
  await check('propriétaire crée une agence avec adresse complète, e-mail, téléphone → enregistrés et affichés ; e-mail ou téléphone faux → 400', async () => {
    const a = (await owner.ok('GET', '/api/admin/agencies')).find((x) => x.id === ngafula);
    assert.deepEqual([a.address, a.email, a.phone], ['Av. de l’Université 45, Q. Kimbwala, Mont-Ngafula', 'ngafula@fenix.cd', '+243 812 345 678']);
    assert.equal(code(await owner.call('POST', '/api/admin/agencies', { name: 'X', kind: 'agence', email: 'pas-un-email' })), 400);
    assert.equal(code(await owner.call('POST', '/api/admin/agencies', { name: 'X', kind: 'agence', phone: '12' })), 400);
    const js = (await pub.call('GET', '/admin/admin.js')).data;
    assert.ok(js.includes('function agencyContactHtml') && js.includes("['Adresse', a.address], ['E-mail', a.email], ['Téléphone', a.phone]"));
    values.push(`agence créée : ${a.address} · ${a.email} · ${a.phone}`);
  });

  console.log('Rôle manager : création par le propriétaire');
  await check('propriétaire crée le manager « Jean » pour « fenix mot ngafula » (agence obligatoire)', async () => {
    assert.equal(code(await owner.call('POST', '/api/admin/users', { role: 'manager', name: 'Sans agence', phone: '0840000009', password: 'jean1234' })), 400);
    jeanId = (await owner.ok('POST', '/api/admin/users', { role: 'manager', name: 'Jean', phone: '0840000001', password: 'jean1234', agency_id: ngafula })).id;
    const r = await jean.login('0840000001', 'jean1234');
    assert.equal(r.status, 200); assert.equal(r.data.user.role, 'manager'); assert.equal(r.data.user.agency_id, ngafula);
    values.push(`Jean connecté : rôle ${r.data.user.role}, agence ${ngafula}`);
  });

  console.log('Manager : accepté (son agence)');
  await check('Jean crée « Savon liquide » 5 000 FC, remise 0,5 %, + 20 en stock → visible à la caisse de son agence', async () => {
    savon = (await jean.ok('POST', '/api/admin/products', { name: 'Savon liquide', category: 'Fournitures', price_fc: 5000, discount_pct: '0,5' })).id;
    const st = await jean.ok('POST', '/api/admin/stock', { agency_id: ngafula, product_id: savon, delta: 20 });
    assert.equal(st.qty, 20);
    const p = db.prepare('SELECT discount_pct, agency_id FROM products WHERE id = ?').get(savon);
    assert.deepEqual(p, { discount_pct: 0.5, agency_id: ngafula });
    const info = await jean.ok('GET', '/api/agency/info');
    assert.equal(info.agency.id, ngafula);
    const line = info.products.find((x) => x.id === savon);
    assert.equal(line.qty, 20); assert.equal(line.discount_pct, 0.5);
    // L'article de l'agence n'apparaît pas dans la caisse d'une autre agence.
    assert.ok(!(await agent.ok('GET', '/api/agency/info')).products.some((x) => x.id === savon));
    const pr = await jean.ok('PATCH', `/api/admin/products/${savon}`, { price_fc: 5000, min_stock: 4 });
    assert.ok(pr.ok);
    values.push('Savon liquide : 5 000 FC, remise 0,5 %, stock 20 dans « fenix mot ngafula »');
  });
  await check('Jean ajoute un livreur et valide une candidature de livreur', async () => {
    const id = (await jean.ok('POST', '/api/admin/users', { role: 'livreur', phone: '0821110001', password: 'moto1234', last_name: 'Lukusa', post_name: 'Ilunga', first_name: 'Paul',
      address: 'Mont-Ngafula, av. 12', birth_year: 1995, email: 'paul@exemple.com', license_no: 'KIN-B-1', disability: 'non', criminal_record: 'non', experience_years: 3, driver_kind: 'salarie' })).id;
    assert.ok(id);
    await pub.ok('POST', '/api/drivers/apply', { last_name: 'Mbuyi', post_name: 'Kasongo', first_name: 'Eric', phone: '0821110002', password: 'route123',
      address: 'Mont-Ngafula', birth_year: 1990, email: 'eric@exemple.com', license_no: 'KIN-B-2', disability: 'non', criminal_record: 'non', experience_years: 4, driver_kind: 'independant' });
    const app = (await jean.ok('GET', '/api/admin/applications')).find((a) => a.phone === '0821110002');
    await jean.ok('POST', `/api/admin/applications/${app.user_id}`, { decision: 'valide' });
    assert.equal((await client().login('0821110002', 'route123')).status, 200);
  });
  await check('Jean crée la vendeuse « Marie » (agent) pour SON agence ; une autre agence → 403', async () => {
    marieId = (await jean.ok('POST', '/api/admin/users', { role: 'agent', name: 'Marie', phone: '0850000001', password: 'marie123' })).id;
    assert.equal(db.prepare('SELECT agency_id FROM users WHERE id = ?').get(marieId).agency_id, ngafula);
    const bad = await jean.call('POST', '/api/admin/users', { role: 'agent', name: 'Autre', phone: '0850000002', password: 'autre123', agency_id: other.id });
    assert.equal(bad.status, 403); values.push(`vendeur pour une autre agence : ${bad.status} « ${bad.data.error} »`);
    const r = await marie.login('0850000001', 'marie123');
    assert.equal(r.status, 200); assert.equal(r.data.user.role, 'agent');
  });
  await check('Jean valide un commerçant (liste sans argent ni numéro de reversement)', async () => {
    await pub.ok('POST', '/api/merchants/signup', { name: 'Boutique Ngafula', contact_name: 'Aline', phone: '0811112222', password: 'shop1234', commune: 'Mont-Ngafula',
      landmark: 'Marché', lat: -4.45, lng: 15.29, payout_operator: 'orange', accept: true });
    const list = await jean.ok('GET', '/api/admin/merchants');
    const m = list.find((x) => x.name === 'Boutique Ngafula');
    assert.ok(m && !('unpaid_fc' in m) && !('payout_number' in m));
    await jean.ok('POST', `/api/admin/merchants/${m.id}/status`, { status: 'actif' });
    assert.equal(db.prepare('SELECT status FROM merchants WHERE id = ?').get(m.id).status, 'actif');
    assert.equal(code(await jean.call('POST', `/api/admin/merchants/${m.id}/status`, { status: 'suspendu' })), 403);
  });

  await check('Jean met à jour l’adresse, l’e-mail et le téléphone de SON agence → accepté ; nom, commission ou autre agence → 403', async () => {
    await jean.ok('PATCH', `/api/admin/agencies/${ngafula}`, { address: 'Av. Kimwenza 12, Q. Kindele, Mont-Ngafula', email: 'jean.ngafula@fenix.cd', phone: '0812 000 111' });
    const a = (await jean.ok('GET', '/api/admin/agencies'))[0];
    assert.deepEqual([a.id, a.address, a.email, a.phone], [ngafula, 'Av. Kimwenza 12, Q. Kindele, Mont-Ngafula', 'jean.ngafula@fenix.cd', '0812 000 111']);
    assert.equal(code(await jean.call('PATCH', `/api/admin/agencies/${ngafula}`, { name: 'Pirate' })), 403);
    assert.equal(code(await jean.call('PATCH', `/api/admin/agencies/${ngafula}`, { address: 'x', commission_pct: 0 })), 403);
    assert.equal(code(await jean.call('PATCH', `/api/admin/agencies/${other.id}`, { address: 'x' })), 403);
    const j = (await owner.ok('GET', '/api/admin/journal?action=agence_coordonnees')).rows[0];
    assert.equal(j.user_name, 'Jean'); assert.match(j.detail, /adresse Av\. de l’Université 45.* → Av\. Kimwenza 12/);
    values.push(`Jean met à jour son agence : ${a.address} · ${a.email} · ${a.phone}`);
  });

  console.log('Manager : refusé (403)');
  await check('Jean crée un manager ou un admin → 403', async () => {
    for (const role of ['manager', 'admin']) {
      const r = await jean.call('POST', '/api/admin/users', { role, name: 'X', phone: `08600000${role === 'admin' ? 1 : 2}`, password: 'xxxx1234', agency_id: ngafula });
      assert.equal(r.status, 403, role); values.push(`créer un ${role} : ${r.status} « ${r.data.error} »`);
    }
  });
  await check('Jean bloque un manager, un admin, un vendeur d’une autre agence → 403', async () => {
    const mgr2 = (await owner.ok('POST', '/api/admin/users', { role: 'manager', name: 'Paul manager', phone: '0840000002', password: 'paul1234', agency_id: other.id })).id;
    const ownerId = db.prepare("SELECT id FROM users WHERE phone = '0800000000'").get().id;
    const otherAgent = db.prepare("SELECT id FROM users WHERE phone = '0830000001'").get().id;
    for (const [id, who] of [[mgr2, 'manager'], [ownerId, 'admin'], [otherAgent, 'vendeur autre agence']]) {
      const r = await jean.call('PATCH', `/api/admin/users/${id}`, { active: false });
      assert.equal(r.status, 403, who); values.push(`bloquer ${who} : ${r.status}`);
    }
    assert.equal(db.prepare('SELECT active FROM users WHERE id = ?').get(otherAgent).active, 1);
    // Mot de passe d'un vendeur de son agence : pas autorisé (seulement bloquer / débloquer).
    assert.equal(code(await jean.call('PATCH', `/api/admin/users/${marieId}`, { password: 'nouveau123' })), 403);
  });
  await check('Jean : Tarifs (GET/PUT), numéro Mobile Money, taux, PIN, reversements, caisse du soir, rapports, SMS, boîtes, agences → 403', async () => {
    const tries = [['GET', '/api/admin/rates'], ['PUT', '/api/admin/rates', { settings: { momo_mpesa: '0899999999' } }], ['PUT', '/api/admin/rates', { settings: { usd_rate_fc: 3000 } }],
      ['PUT', '/api/admin/seller-pin', { pin: '1111', old_pin: '2468' }], ['POST', '/api/admin/seller-pin/check', { pin: '2468' }],
      ['GET', '/api/admin/payouts'], ['POST', '/api/admin/payouts/pay', { merchant_id: 1, reference: 'X' }], ['GET', '/api/admin/cash'], ['POST', '/api/admin/cash/close', { holder_type: 'agence', holder_id: ngafula }],
      ['POST', '/api/admin/merchants/1/settle-shipping'], ['GET', '/api/admin/report-sales'], ['GET', '/api/admin/sales'], ['GET', '/api/admin/dashboard'],
      ['GET', '/api/admin/sms'], ['GET', '/api/admin/notifications'], ['GET', '/api/admin/mailboxes'], ['POST', '/api/admin/agencies', { name: 'X', kind: 'agence' }],
      ['PATCH', `/api/admin/agencies/${ngafula}`, { name: 'Pirate' }], ['GET', '/api/admin/journal']];
    for (const [m, u, b] of tries) assert.equal(code(await jean.call(m, u, b)), 403, `${m} ${u}`);
    values.push(`${tries.length} routes du propriétaire essayées par Jean : toutes 403`);
    assert.notEqual(db.prepare("SELECT value FROM settings WHERE key = 'momo_mpesa'").get()?.value, '0899999999');
  });
  await check('Jean : stock et produits d’une autre agence → 403', async () => {
    assert.equal(code(await jean.call('POST', '/api/admin/stock', { agency_id: other.id, product_id: savon, delta: 5 })), 403);
    const common = db.prepare('SELECT id FROM products WHERE agency_id IS NULL AND is_service = 0 LIMIT 1').get().id;
    // Article commun : Jean ne change PAS le nom (ni rien d'autre que le prix et la remise de son agence).
    assert.equal(code(await jean.call('PATCH', `/api/admin/products/${common}`, { name: 'Pirate' })), 403);
    const autre = (await owner.ok('POST', '/api/admin/products', { name: 'Article autre agence', category: 'Fournitures', price_fc: 1000 })).id;
    db.prepare('UPDATE products SET agency_id = ? WHERE id = ?').run(other.id, autre);
    assert.equal(code(await jean.call('PATCH', `/api/admin/products/${autre}`, { price_fc: 1 })), 403);
    const seen = await jean.ok('GET', '/api/admin/products');
    assert.ok(!seen.products.some((p) => p.id === autre)); assert.ok(seen.stock.every((s) => s.agency_id === ngafula));
    assert.ok((await jean.ok('GET', '/api/admin/agencies')).every((a) => a.id === ngafula));
    // Le stock d'un article commun DANS son agence : autorisé.
    assert.equal((await jean.ok('POST', '/api/admin/stock', { agency_id: ngafula, product_id: common, delta: 3 })).qty, 3);
  });
  await check('vendeur (agent) : toujours refusé sur tout /api/admin', async () => {
    for (const [m, u] of [['GET', '/api/admin/products'], ['POST', '/api/admin/stock'], ['GET', '/api/admin/users'], ['GET', '/api/admin/rates'], ['GET', '/api/admin/journal'], ['GET', '/api/admin/merchants']])
      assert.equal(code(await marie.call(m, u, m === 'GET' ? undefined : {})), 403, `${m} ${u}`);
  });

  console.log('Remise réglée sur le produit');
  let saleId;
  await check('vente de 2 savons : 2 × 5 000 = 10 000, remise 0,5 % = 50, total 9 950 FC', async () => {
    const s = await marie.ok('POST', '/api/agency/sales', { pay_method: 'cash', amount_received_fc: 10000, items: [{ product_id: savon, qty: 2 }] });
    saleId = s.id;
    assert.equal(s.subtotal_fc, 10000); assert.equal(s.discount_fc, 50); assert.equal(s.total_fc, 9950); assert.equal(s.change_fc, 50);
    const it = db.prepare('SELECT discount_pct, discount_fc FROM sale_items WHERE sale_id = ?').get(s.id);
    assert.deepEqual(it, { discount_pct: 0.5, discount_fc: 50 });
    const recu = (await marie.call('GET', `/api/agency/sales/${s.id}/recu`)).data.replace(/[  ]/g, ' ');
    assert.ok(recu.includes('Remise 0,5 %') || recu.includes('Remise 0.5 %'), 'remise sur le reçu');
    values.push(`vente 2 savons : sous-total ${s.subtotal_fc}, remise ${s.discount_fc}, total ${s.total_fc} FC, monnaie ${s.change_fc}`);
  });
  await check('le vendeur ne peut pas changer le % : 10 % envoyé → 400, rien vendu ; le même % que le produit → accepté', async () => {
    const before = db.prepare('SELECT qty FROM stock WHERE agency_id = ? AND product_id = ?').get(ngafula, savon).qty;
    const bad = await marie.call('POST', '/api/agency/sales', { pay_method: 'cash', amount_received_fc: 99999, items: [{ product_id: savon, qty: 1, discount_pct: 10 }] });
    assert.equal(bad.status, 400); assert.match(bad.data.error, /Remise non autorisée/);
    values.push(`remise 10 % envoyée par la caisse : ${bad.status} « ${bad.data.error} »`);
    assert.equal(db.prepare('SELECT qty FROM stock WHERE agency_id = ? AND product_id = ?').get(ngafula, savon).qty, before);
    const same = await marie.ok('POST', '/api/agency/sales', { pay_method: 'cash', amount_received_fc: 5000, items: [{ product_id: savon, qty: 1, discount_pct: 0.5 }] });
    assert.equal(same.total_fc, 4975);
  });
  await check('remise 0 % → pas de remise', async () => {
    const p = (await jean.ok('POST', '/api/admin/products', { name: 'Gel douche', category: 'Fournitures', price_fc: 3000, discount_pct: 0, initial_qty: 5 })).id;
    const s = await marie.ok('POST', '/api/agency/sales', { pay_method: 'cash', amount_received_fc: 6000, items: [{ product_id: p, qty: 2 }] });
    assert.equal(s.discount_fc, 0); assert.equal(s.total_fc, 6000);
    assert.equal(code(await jean.call('PATCH', `/api/admin/products/${p}`, { discount_pct: 150 })), 400);
    await jean.ok('PATCH', `/api/admin/products/${p}`, { discount_pct: 2.5 });
  });

  console.log('Blocage, Mode administrateur');
  await check('Jean bloque Marie → Marie ne peut plus se connecter (401) ni utiliser sa session ; débloquer → ok', async () => {
    await jean.ok('PATCH', `/api/admin/users/${marieId}`, { active: false });
    assert.equal(code(await marie.call('GET', '/api/agency/info')), 401);
    const r = await client().login('0850000001', 'marie123');
    assert.equal(r.status, 401); values.push(`Marie bloquée → connexion ${r.status}`);
    await jean.ok('PATCH', `/api/admin/users/${marieId}`, { active: true });
    assert.equal((await marie.login('0850000001', 'marie123')).status, 200);
  });
  await check('« Mode administrateur » : le PIN seul ne suffit jamais pour Jean ou Marie ; le propriétaire depuis le compte de Jean → accepté', async () => {
    assert.equal(code(await jean.call('POST', '/api/admin/seller-pin/check', { pin: '2468' })), 403);
    const onlyPin = await jean.call('POST', '/api/owner-switch', { pin: '2468' });
    assert.equal(onlyPin.status, 403); assert.match(onlyPin.data.error, /Accès réservé au propriétaire/);
    const asJean = await jean.call('POST', '/api/owner-switch', { phone: '0840000001', password: 'jean1234', pin: '2468' });
    assert.equal(asJean.status, 403); assert.equal(asJean.data.error, 'Accès réservé au propriétaire');
    assert.equal(code(await marie.call('POST', '/api/owner-switch', { phone: '0850000001', password: 'marie123', pin: '2468' })), 403);
    assert.equal(code(await jean.call('POST', '/api/owner-switch', { phone: '0800000000', password: 'admin123', pin: '0000' })), 403); // PIN faux
    values.push(`Jean avec le PIN seul : ${onlyPin.status} « ${onlyPin.data.error} »`);
    const device = client(); await device.login('0840000001', 'jean1234');
    const sw = await device.call('POST', '/api/owner-switch', { phone: '0800000000', password: 'admin123', pin: '2468' });
    assert.equal(sw.status, 200); assert.equal(sw.data.user.role, 'admin');
    assert.equal((await device.ok('GET', '/api/me')).user.role, 'admin');
    assert.ok(await device.ok('GET', '/api/admin/rates'));
    values.push(`propriétaire depuis le compte de Jean (téléphone + mot de passe + PIN) : ${sw.status}, rôle ${sw.data.user.role}`);
  });

  console.log('Prix par agence, alerte « prix différent », chat');
  let soap;
  const gombe = other; // « Agence Gombe (dépôt central) »
  const price = async (cl, aid, pid) => (await cl.ok('GET', `/api/agency/info${cl === owner ? `?agency_id=${aid}` : ''}`)).products.find((x) => x.id === pid);
  await check('propriétaire crée « Savon liquide (commun) » 5 000 FC : même prix dans toutes les agences', async () => {
    soap = (await owner.ok('POST', '/api/admin/products', { name: 'Savon liquide (commun)', category: 'Fournitures', price_fc: 5000 })).id;
    await owner.ok('POST', '/api/admin/stock', { agency_id: ngafula, product_id: soap, delta: 10 });
    await owner.ok('POST', '/api/admin/stock', { agency_id: gombe.id, product_id: soap, delta: 10 });
    const p = (await owner.ok('GET', '/api/admin/products')).products.find((x) => x.id === soap);
    assert.ok(p.prices.length >= 3 && p.prices.every((x) => x.price_fc === 5000 && x.discount_pct === 0)); assert.equal(p.gap, false);
  });
  await check('Jean : savon 5 000 → 5 500 FC dans SON agence ; Agence Gombe reste à 5 000 FC ; chaque caisse vend à son prix', async () => {
    const r = await jean.ok('PATCH', `/api/admin/products/${soap}`, { price_fc: 5500 });
    assert.equal(r.price_gaps.length, 1);
    assert.equal((await price(jean, ngafula, soap)).price_fc, 5500);
    assert.equal((await price(agent, gombe.id, soap)).price_fc, 5000);
    assert.equal((await jean.ok('GET', '/api/admin/products')).products.find((x) => x.id === soap).price_fc, 5500);
    // Jean essaie de viser une autre agence : ignoré, c'est toujours SON agence qui change.
    await jean.ok('PATCH', `/api/admin/products/${soap}`, { price_fc: 5500, agency_id: gombe.id });
    assert.equal((await price(agent, gombe.id, soap)).price_fc, 5000);
    const s1 = await jean.ok('POST', '/api/agency/sales', { pay_method: 'cash', amount_received_fc: 5500, items: [{ product_id: soap, qty: 1 }] });
    const s2 = await agent.ok('POST', '/api/agency/sales', { pay_method: 'cash', amount_received_fc: 5000, items: [{ product_id: soap, qty: 1 }] });
    assert.equal(s1.total_fc, 5500); assert.equal(s2.total_fc, 5000);
    assert.equal(db.prepare('SELECT unit_price_fc FROM sale_items WHERE sale_id = ?').get(s1.id).unit_price_fc, 5500);
    values.push(`prix par agence : fenix mot ngafula ${s1.total_fc} FC, Agence Gombe ${s2.total_fc} FC (ventes réelles)`);
  });
  await check('propriétaire : voit les prix de chaque agence, l’écart est marqué ; alerte dans Notifications', async () => {
    const p = (await owner.ok('GET', '/api/admin/products')).products.find((x) => x.id === soap);
    assert.equal(p.gap, true);
    assert.equal(p.prices.find((x) => x.agency_id === ngafula).price_fc, 5500); assert.equal(p.prices.find((x) => x.agency_id === gombe.id).price_fc, 5000);
    const al = await owner.ok('GET', '/api/messages/alerts');
    const a = al.find((x) => x.product_id === soap);
    assert.match(a.message, /^Prix différent : Savon liquide \(commun\) — fenix mot ngafula \(Jean\) 5\s500 FC au lieu de 5\s000 FC · Agence : Av\. Kimwenza 12, Q\. Kindele, Mont-Ngafula · jean\.ngafula@fenix\.cd · 0812 000 111$/);
    assert.equal((await owner.ok('GET', '/api/messages/unread')).alerts, 1);
    values.push(`notification du propriétaire : « ${a.message} »`);
  });
  await check('Jean : message automatique dans son chat + alerte dans son back office', async () => {
    assert.equal((await jean.ok('GET', '/api/messages/unread')).unread, 1);
    const al = await jean.ok('GET', '/api/messages/alerts');
    assert.equal(al.length, 1); assert.equal(al[0].agency_id, ngafula);
    const t = await jean.ok('GET', `/api/messages/${jeanId}`);
    const auto = t.messages.find((m) => m.auto);
    assert.equal(auto.from_role, 'system'); assert.match(auto.body, /^Prix différent : Savon liquide \(commun\) — fenix mot ngafula \(Jean\) 5\s500 FC au lieu de 5\s000 FC · Agence : .*0812 000 111\./);
    assert.equal((await jean.ok('GET', '/api/messages/unread')).unread, 0); // lu en ouvrant la conversation
    // Le même prix renvoyé ne crée pas de 2e message.
    await jean.ok('PATCH', `/api/admin/products/${soap}`, { price_fc: 5500, discount_pct: 0 });
    assert.equal((await jean.ok('GET', `/api/messages/${jeanId}`)).messages.filter((m) => m.auto).length, 1);
    values.push(`message automatique à Jean : « ${auto.body} »`);
  });
  await check('journal : changement de prix avec l’agence, ancien → nouveau, nom de Jean', async () => {
    const e = (await owner.ok('GET', `/api/admin/journal?action=prix&product=${soap}`)).rows[0];
    assert.equal(e.user_name, 'Jean'); assert.equal(e.agency_name, 'fenix mot ngafula');
    assert.match(e.detail, /^fenix mot ngafula : prix de vente 5\s000 FC → 5\s500 FC$/);
    values.push(`journal : « ${e.detail} » par ${e.user_name}`);
  });
  await check('Jean remet 5 000 FC → plus d’écart, plus d’alerte ni de nouveau message', async () => {
    const r = await jean.ok('PATCH', `/api/admin/products/${soap}`, { price_fc: 5000 });
    assert.equal(r.price_gaps.length, 0);
    assert.equal((await owner.ok('GET', '/api/messages/alerts')).filter((x) => x.product_id === soap).length, 0);
    assert.equal((await jean.ok('GET', '/api/messages/alerts')).length, 0);
    assert.equal((await owner.ok('GET', '/api/admin/products')).products.find((x) => x.id === soap).gap, false);
    assert.equal((await jean.ok('GET', `/api/messages/${jeanId}`)).messages.filter((m) => m.auto).length, 1);
    // Remise différente seulement : écart aussi.
    assert.equal((await jean.ok('PATCH', `/api/admin/products/${soap}`, { discount_pct: 1 })).price_gaps.length, 1);
    assert.equal((await jean.ok('PATCH', `/api/admin/products/${soap}`, { discount_pct: 0 })).price_gaps.length, 0);
  });
  await check('propriétaire change le prix d’UNE agence, puis de toutes → plus d’écart', async () => {
    await owner.ok('PATCH', `/api/admin/products/${soap}`, { price_fc: 4800, agency_id: gombe.id });
    assert.equal((await price(agent, gombe.id, soap)).price_fc, 4800); assert.equal((await price(jean, ngafula, soap)).price_fc, 5000);
    assert.equal((await owner.ok('GET', '/api/messages/alerts')).filter((x) => x.product_id === soap).length, 1);
    await owner.ok('PATCH', `/api/admin/products/${soap}`, { price_fc: 5200 });
    assert.equal((await price(agent, gombe.id, soap)).price_fc, 5200); assert.equal((await price(jean, ngafula, soap)).price_fc, 5200);
    assert.equal((await owner.ok('GET', '/api/messages/alerts')).filter((x) => x.product_id === soap).length, 0);
  });
  await check('exemple de Persy : Eau à 1 200 FC partout, une agence oublie et reste à 1 100 FC → notification avec le nom du manager', async () => {
    const eau = (await owner.ok('POST', '/api/admin/products', { name: 'Eau', category: 'Boissons', price_fc: 1100 })).id;
    // Réunion : tout le monde passe à 1 200 FC ; chaque agence applique elle-même… sauf celle de Jean.
    for (const a of (await owner.ok('GET', '/api/admin/agencies')).filter((x) => x.id !== ngafula)) await owner.ok('PATCH', `/api/admin/products/${eau}`, { price_fc: 1200, agency_id: a.id });
    const a = (await owner.ok('GET', '/api/messages/alerts')).find((x) => x.product_id === eau);
    assert.equal(a.message.replace(/[\u202f\u00a0]/g, ' '), 'Prix différent : Eau — fenix mot ngafula (Jean) 1 100 FC au lieu de 1 200 FC · Agence : Av. Kimwenza 12, Q. Kindele, Mont-Ngafula · jean.ngafula@fenix.cd · 0812 000 111');
    const auto = (await jean.ok('GET', `/api/messages/${jeanId}`)).messages.filter((m) => m.auto).at(-1);
    assert.ok(auto.body.startsWith(a.message));
    values.push(`exemple Eau : « ${a.message} » ; Jean reçoit le même message dans son chat`);
    await jean.ok('PATCH', `/api/admin/products/${eau}`, { price_fc: 1200 });
    assert.equal((await owner.ok('GET', '/api/messages/alerts')).filter((x) => x.product_id === eau).length, 0);
  });
  await check('chat : propriétaire → Jean, Jean → propriétaire, non lus ; vendeur 403 ; Jean ne lit pas une autre conversation', async () => {
    await jean.ok('GET', `/api/messages/${jeanId}`); // messages automatiques précédents (remise 1 %) : lus
    await owner.ok('POST', `/api/messages/${jeanId}`, { body: 'Réunion lundi 9 h : nouveaux prix du savon.' });
    assert.equal((await jean.ok('GET', '/api/messages/unread')).unread, 1);
    const t = await jean.ok('GET', `/api/messages/${jeanId}`);
    const last = t.messages.at(-1);
    assert.equal(last.body, 'Réunion lundi 9 h : nouveaux prix du savon.'); assert.equal(last.from_role, 'admin'); assert.ok(last.created_at);
    await jean.ok('POST', `/api/messages/${jeanId}`, { body: 'Bien reçu, je serai là.' });
    const th = (await owner.ok('GET', '/api/messages/threads')).find((x) => x.id === jeanId);
    assert.equal(th.unread, 1); assert.equal(th.last.body, 'Bien reçu, je serai là.');
    assert.equal((await owner.ok('GET', `/api/messages/${jeanId}`)).messages.at(-1).from_name, 'Jean');
    assert.equal((await owner.ok('GET', '/api/messages/threads')).find((x) => x.id === jeanId).unread, 0);
    const paul = db.prepare("SELECT id FROM users WHERE phone = '0840000002'").get().id;
    assert.equal(code(await jean.call('GET', `/api/messages/${paul}`)), 403);
    assert.equal(code(await jean.call('POST', `/api/messages/${paul}`, { body: 'x' })), 403);
    assert.equal((await jean.ok('GET', '/api/messages/threads')).length, 1);
    for (const [m, u] of [['GET', '/api/messages/threads'], ['GET', `/api/messages/${jeanId}`], ['POST', `/api/messages/${jeanId}`]])
      assert.equal(code(await marie.call(m, u, m === 'POST' ? { body: 'x' } : undefined)), 403);
    values.push('chat : propriétaire → Jean ok, Jean → propriétaire ok, vendeuse Marie 403');
  });

  console.log('Journal d’activité');
  await check('chaque action crée une entrée : qui, quand, quoi, ancien → nouveau', async () => {
    const j = await owner.ok('GET', '/api/admin/journal');
    const find = (action, pred = () => true) => j.rows.find((x) => x.action === action && pred(x));
    const creation = find('produit_creation', (x) => x.product_name === 'Savon liquide');
    assert.equal(creation.user_name, 'Jean'); assert.equal(creation.user_role, 'manager'); assert.ok(creation.at);
    assert.match(creation.detail, /5\s000 FC/); assert.match(creation.detail, /0,5 %/);
    const stock = find('stock_reception', (x) => x.product_name === 'Savon liquide');
    assert.equal(stock.detail, 'Réception : 0 → 20 (+20)'); assert.equal(stock.user_name, 'Jean');
    const vente = find('vente', (x) => x.entity_id === saleId);
    assert.equal(vente.user_name, 'Marie'); assert.match(vente.detail, /2 × Savon liquide/); assert.match(vente.detail, /9\s950 FC/);
    assert.ok(find('stock_vente', (x) => x.entity_id === saleId && /20 → 18/.test(x.detail)));
    assert.match(find('remise', (x) => x.product_name === 'Gel douche').detail, /0 % → 2,5 %/);
    assert.ok(find('compte_creation', (x) => /Marie/.test(x.detail) && x.user_name === 'Jean'));
    assert.ok(find('compte_creation', (x) => /Jean/.test(x.detail) && x.user_role === 'admin'));
    assert.ok(find('compte_blocage', (x) => /Marie/.test(x.detail))); assert.ok(find('compte_deblocage', (x) => /Marie/.test(x.detail)));
    assert.ok(find('connexion', (x) => x.user_name === 'Jean')); assert.ok(find('connexion_proprietaire', (x) => /Jean \(manager\)/.test(x.detail)));
    assert.ok(find('commercant_statut', (x) => /Boutique Ngafula : en_attente → actif/.test(x.detail)));
    assert.ok(find('candidature_livreur'));
    // Changement de prix par le propriétaire : ancien → nouveau
    await owner.ok('PATCH', `/api/admin/products/${savon}`, { price_fc: 5500 });
    const prix = (await owner.ok('GET', '/api/admin/journal?action=prix')).rows[0];
    assert.match(prix.detail, /^fenix mot ngafula : prix de vente 5\s000 FC → 5\s500 FC$/); assert.equal(prix.user_role, 'admin');
    // Clôture de caisse
    await jean.ok('POST', '/api/agency/close', { given_cash_fc: 20925 });
    assert.ok((await owner.ok('GET', '/api/admin/journal?action=cloture_caisse')).rows[0].detail.includes('fenix mot ngafula'));
    values.push(`journal : ${j.total} entrées avant le changement de prix ; vente « ${vente.detail} » par ${vente.user_name}`);
  });
  await check('recherche : vieille vente et vieux mouvement de stock retrouvés (filtres date, personne, action, produit)', async () => {
    // Une vente vieille de 400 jours (enregistrée directement dans la base).
    db.prepare(`INSERT INTO journal (at, user_id, user_name, user_role, action, product_name, detail) VALUES (datetime('now','-400 days'), ?, 'Marie', 'agent', 'vente', 'Savon liquide', 'Reçu #000777 · vieille vente')`).run(marieId);
    db.prepare(`INSERT INTO journal (at, user_id, user_name, user_role, action, product_name, detail) VALUES (datetime('now','-400 days'), ?, 'Jean', 'manager', 'stock_reception', 'Savon liquide', 'Réception : 5 → 15 (+10)')`).run(jeanId);
    const day = new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10);
    const old = await owner.ok('GET', `/api/admin/journal?from=${day}&to=${day}`);
    assert.equal(old.total, 2);
    assert.equal((await owner.ok('GET', `/api/admin/journal?q=%23000777`)).rows[0].detail, 'Reçu #000777 · vieille vente');
    assert.equal((await owner.ok('GET', `/api/admin/journal?action=stock_reception&user=${jeanId}&to=${day}`)).rows[0].detail, 'Réception : 5 → 15 (+10)');
    const byProduct = await owner.ok('GET', '/api/admin/journal?product=Savon');
    assert.ok(byProduct.rows.every((x) => x.product_name.startsWith('Savon liquide'))); assert.ok(byProduct.total >= 6);
    values.push(`recherche du ${day} : ${old.total} entrées (vieille vente + vieux stock) ; produit « Savon » : ${byProduct.total} entrées`);
  });
  await check('journal : impossible à modifier ou effacer ; le nettoyage des notifications n’y touche pas', async () => {
    const n = db.prepare('SELECT COUNT(*) n FROM journal').get().n;
    assert.throws(() => db.prepare('DELETE FROM journal').run(), /suppression interdite/);
    assert.throws(() => db.prepare("UPDATE journal SET detail = 'x'").run(), /modification interdite/);
    db.prepare("INSERT INTO notifications (channel, to_addr, message, created_at) VALUES ('sms', '0810000000', 'vieille', datetime('now','-60 days'))").run();
    const out = purgeNotifications();
    assert.ok(out.notifications >= 1);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM journal').get().n, n);
    values.push(`nettoyage : ${out.notifications} notification(s) effacée(s), journal ${n} → ${db.prepare('SELECT COUNT(*) n FROM journal').get().n}`);
  });
  await check('page Journal : bouton Imprimer présent ; Jean et Marie refusés (403)', async () => {
    const js = await pub.call('GET', '/admin/admin.js');
    assert.ok(js.data.includes('id="jPrint">Imprimer</button>') && js.data.includes('window.print()'));
    assert.ok((await pub.call('GET', '/admin/')).data.includes('data-go="journal"'));
    assert.equal(code(await jean.call('GET', '/api/admin/journal')), 403); assert.equal(code(await marie.call('GET', '/api/admin/journal')), 403);
  });
  await check('propriétaire désactive Jean → Jean ne peut plus se connecter (401)', async () => {
    await owner.ok('PATCH', `/api/admin/users/${jeanId}`, { active: false });
    assert.equal(code(await jean.call('GET', '/api/admin/products')), 401);
    const r = await client().login('0840000001', 'jean1234');
    assert.equal(r.status, 401); values.push(`Jean désactivé → connexion ${r.status}`);
  });

  console.log(`\nRôle manager, remise, journal : ${passed} contrôles réussis.`);
  console.log('Valeurs vues :'); for (const v of values) console.log('  ' + v);
} catch (e) {
  console.error('\nÉCHEC :', e.message); console.error(e.stack); process.exitCode = 1;
} finally {
  server.close(); fs.rmSync(dir, { recursive: true, force: true });
}
