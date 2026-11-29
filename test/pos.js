// Tests de la caisse au comptoir (POS) : calculs, stock en transaction, stock bas, bénéfice, scan, reçu, historique, PIN.
// Lance : npm test   (base de données temporaire, rien n'est touché)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

// Base temporaire AVANT tout import du code (src/pos.js charge la base de données).
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenix-pos-'));
Object.assign(process.env, { DATA_DIR: dir, NO_LISTEN: '1', SEED_DEMO: '1', NODE_ENV: 'test', ADMIN_PHONE: '0800000000', ADMIN_PASSWORD: 'admin123' });
const { startOffMock } = await import('./off-mock.js');
const off = await startOffMock();
const { checkout, receiptNo, parseSaleQuery, isLowStock, grossProfit, cleanBarcode, code128Svg, offProduct, priceLine, usdCheckout, mixCheckout } = await import('../src/pos.js');

let passed = 0;
const seen = [];
const check = async (name, fn) => { await fn(); passed++; console.log(`  ✓ ${name}`); };
const throws = (fn, status, re) => assert.throws(fn, (e) => e.status === status && re.test(e.message));

try {
  console.log('Caisse : calculs');
  await check('total = lignes − remise, monnaie rendue, blocage si le montant reçu est trop petit', () => {
    assert.deepEqual(checkout({ subtotal: 12000, discount: 1000, method: 'cash', received: 20000 }),
      { subtotal: 12000, discount: 1000, total: 11000, received: 20000, change: 9000 });
    assert.equal(checkout({ subtotal: 5000, method: 'cash', received: 5000 }).change, 0);
    throws(() => checkout({ subtotal: 12000, discount: 1000, method: 'cash', received: 10000 }), 400, /insuffisant.*1\s000 FC/);
    throws(() => checkout({ subtotal: 5000, discount: 6000, method: 'cash', received: 9000 }), 400, /remise/i);
    throws(() => checkout({ subtotal: 5000, discount: -1, method: 'cash' }), 400, /Remise invalide/);
    throws(() => checkout({ subtotal: 5000, method: 'paypal' }), 400, /paiement/);
    // Mobile Money / carte : le montant payé ; sans saisie, c'est le total ; trop-perçu → monnaie
    assert.deepEqual(checkout({ subtotal: 8000, method: 'mpesa' }), { subtotal: 8000, discount: 0, total: 8000, received: 8000, change: 0 });
    assert.equal(checkout({ subtotal: 8000, method: 'airtel', received: 8500 }).change, 500);
    assert.equal(checkout({ subtotal: 8000, method: 'carte', received: '' }).total, 8000);
  });
  await check('remise en % par ligne (calcul) : 20 %, 10 % + 50 %, 0 %, 100 %, > 100 % refusé', () => {
    assert.deepEqual(priceLine({ qty: 2, price: 2500, pct: 20 }), { gross: 5000, pct: 20, discount: 1000, net: 4000 });
    const a = priceLine({ qty: 1, price: 6000, pct: 10 }), b = priceLine({ qty: 3, price: 1000, pct: 50 });
    assert.equal(a.discount + b.discount, 600 + 1500);
    assert.equal(checkout({ subtotal: a.gross + b.gross, discount: a.discount + b.discount, method: 'cash', received: 9000 }).total, 6900);
    assert.deepEqual(priceLine({ qty: 4, price: 500, pct: 0 }), { gross: 2000, pct: 0, discount: 0, net: 2000 });
    assert.equal(priceLine({ qty: 4, price: 500 }).net, 2000); assert.equal(priceLine({ qty: 4, price: 500, pct: '' }).net, 2000);
    const free = priceLine({ qty: 2, price: 2500, pct: 100 }), other = priceLine({ qty: 1, price: 6000, pct: 0 });
    assert.equal(free.net, 0); assert.equal(free.net + other.net, 6000);
    assert.equal(priceLine({ qty: 3, price: 333, pct: 33.33 }).discount, 333); // arrondi au franc
    throws(() => priceLine({ qty: 1, price: 1000, pct: 120, name: 'Spray' }), 400, /120 % impossible pour « Spray » : maximum 100 %/);
    throws(() => priceLine({ qty: 1, price: 1000, pct: -5 }), 400, /négatif/);
    throws(() => priceLine({ qty: 1, price: 1000, pct: 'abc' }), 400, /Remise invalide/);
  });
  await check('dollars : total 140 000 FC, taux 2 800 → 50,00 $ ; apporté 100 $ → monnaie 140 000 FC', () => {
    assert.deepEqual(usdCheckout({ total: 140000, rate: 2800, receivedUsd: 100 }), { rate: 2800, receivedUsd: 100, receivedFc: 280000, totalUsd: 50, changeFc: 140000 });
    assert.equal(usdCheckout({ total: 140000, rate: 2800, receivedUsd: 50 }).changeFc, 0);
    assert.equal(usdCheckout({ total: 10000, rate: 2850, receivedUsd: 5 }).totalUsd, 3.51); // arrondi au cent supérieur
    throws(() => usdCheckout({ total: 140000, rate: 2800, receivedUsd: 49.99 }), 400, /insuffisant/);
    throws(() => usdCheckout({ total: 140000, rate: '', receivedUsd: 100 }), 400, /Taux du jour obligatoire/);
    throws(() => usdCheckout({ total: 140000, rate: 2800, receivedUsd: 0 }), 400, /apporté en \$ obligatoire/);
  });
  await check('mixte : 20 $ + 84 000 FC → monnaie 0 ; 20 $ + 90 000 FC → 6 000 ; insuffisant, taux manquant, négatif refusés', () => {
    assert.deepEqual(mixCheckout({ total: 140000, rate: 2800, receivedUsd: 20, receivedFc: 84000 }),
      { rate: 2800, receivedUsd: 20, usdFc: 56000, fcPart: 84000, sumFc: 140000, totalUsd: 50, changeFc: 0 });
    assert.equal(mixCheckout({ total: 140000, rate: 2800, receivedUsd: 20, receivedFc: 90000 }).changeFc, 6000);
    throws(() => mixCheckout({ total: 140000, rate: 2800, receivedUsd: 10, receivedFc: 50000 }), 400, /Il manque 62\s000 FC/);
    throws(() => mixCheckout({ total: 140000, rate: '', receivedUsd: 20, receivedFc: 84000 }), 400, /Taux du jour obligatoire/);
    throws(() => mixCheckout({ total: 140000, rate: 2800, receivedUsd: -5, receivedFc: 200000 }), 400, /négatifs/);
    assert.equal(mixCheckout({ total: 140000, rate: 2800, receivedUsd: 0, receivedFc: 140000 }).changeFc, 0);
    assert.equal(mixCheckout({ total: 140000, rate: 2800, receivedUsd: 50, receivedFc: 0 }).changeFc, 0);
  });
  await check('n° de reçu #000001, recherche par n° ou par date', () => {
    assert.equal(receiptNo(1), '#000001'); assert.equal(receiptNo(1234567), '#1234567');
    assert.deepEqual(parseSaleQuery('#000012'), { id: 12 }); assert.deepEqual(parseSaleQuery('12'), { id: 12 });
    assert.deepEqual(parseSaleQuery('2026-11-28'), { day: '2026-11-28' }); assert.deepEqual(parseSaleQuery('8/11/2026'), { day: '2026-11-08' });
    assert.deepEqual(parseSaleQuery(''), {}); assert.ok(parseSaleQuery('abc').none);
  });
  await check('stock bas (quantité <= seuil), bénéfice (chiffre d’affaires − coût d’achat), code-barres', () => {
    assert.equal(isLowStock(5, 5), true); assert.equal(isLowStock(6, 5), false); assert.equal(isLowStock(0, 0), true);
    assert.equal(grossProfit(50000, 32000), 18000); assert.equal(grossProfit(1000, 1500), -500);
    assert.equal(cleanBarcode(' 6 001234 567890 '), '6001234567890'); assert.equal(cleanBarcode(''), null);
    throws(() => cleanBarcode('<script>'), 400, /Code-barres invalide/);
    const svg = code128Svg('#000001');
    assert.match(svg, /^<svg/); assert.ok((svg.match(/<rect /g) || []).length > 20);
  });

  await check('nom trouvé en ligne (Open Food Facts) : marque + nom, sans répétition, catégorie proposée', () => {
    assert.deepEqual(offProduct({ status: 1, product: { product_name: 'Tangy Original', brands: 'SunnyD', categories_tags: ['en:beverages', 'en:fruit-juices'], categories: 'Beverages, Fruit juices' } }),
      { found: true, name: 'SunnyD Tangy Original', brand: 'SunnyD', categories: ['Beverages', 'Fruit juices'], category: 'Boissons' });
    assert.equal(offProduct({ status: 1, product: { product_name: 'Nutella pâte à tartiner', brands: 'Nutella, Ferrero' } }).name, 'Nutella pâte à tartiner');
    assert.equal(offProduct({ status: 1, product: { product_name_fr: 'Biscuits', product_name: 'Crackers', brands: '' } }).name, 'Biscuits');
    for (const bad of [null, {}, { status: 0 }, { status: 1 }, { status: 1, product: 'x' }, { status: 1, product: { brands: ' ' } }]) assert.deepEqual(offProduct(bad), { found: false });
  });

  // ----- Avec le serveur et une base temporaire -----
  const { app } = await import('../src/server.js');
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}`;
  const client = () => {
    let cookie = '';
    const call = async (method, url, body, isForm) => {
      const res = await fetch(base + url, { method, headers: { ...(cookie ? { cookie } : {}), ...(body && !isForm ? { 'content-type': 'application/json' } : {}) },
        body: body ? (isForm ? body : JSON.stringify(body)) : undefined });
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
      const ct = res.headers.get('content-type') || '';
      return { status: res.status, data: ct.includes('json') ? await res.json() : await res.text(), type: ct };
    };
    const ok = async (...a) => { const r = await call(...a); if (r.status >= 400) throw new Error(`${a[0]} ${a[1]} → ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
    return { call, ok, cookie: () => cookie, login: (phone, password) => ok('POST', '/api/login', { phone, password }) };
  };
  const admin = client(), agent = client(), pub = client();
  const JPG = Buffer.from('ffd8ffe000104a46494600010100000100010000', 'hex');
  const withProof = (data, file = JPG, type = 'image/jpeg') => { const fd = new FormData(); fd.append('data', JSON.stringify(data)); if (file) fd.append('proof', new Blob([file], { type }), 'notif.jpg'); return fd; };
  try {
    await admin.login('0800000000', 'admin123'); await agent.login('0830000001', 'demo123');
    const info0 = await agent.ok('GET', '/api/agency/info');
    const agencyId = info0.agency.id;
    console.log('Caisse : nom trouvé en ligne');
    await check('recherche en ligne : trouvé, inconnu, erreur, réponse bizarre, délai dépassé → jamais d’erreur', async () => {
      const r = await admin.ok('GET', '/api/admin/products/lookup/050200500145');
      assert.deepEqual([r.found, r.name, r.brand, r.category], [true, 'SunnyD Tangy Original', 'SunnyD', 'Boissons']);
      assert.ok(off.calls.some((c) => c.ua === 'FenixDelivery/1.0' && c.url === '/api/v0/product/050200500145.json'));
      for (const code of ['0000000000000', '1111111111111', '2222222222222', '3333333333333', 'abc', '12', '%3Cx%3E']) {
        const x = await admin.call('GET', `/api/admin/products/lookup/${code}`);
        assert.equal(x.status, 200, code); assert.deepEqual(x.data, { found: false }, code);
      }
      assert.equal((await agent.call('GET', '/api/admin/products/lookup/050200500145')).status, 403); // back-office seulement
      // Pas trouvé en ligne : le produit s'enregistre normalement avec le nom de repli.
      assert.deepEqual(await admin.ok('GET', '/api/admin/products/lookup/4000000000017'), { found: false });
      const p = await admin.ok('POST', '/api/admin/products', { name: 'Article 0017', category: 'Fournitures', price_fc: 1000, barcode: '4000000000017' });
      assert.ok(p.id);
      // Trouvé en ligne : le nom reste modifiable (on enregistre le nom choisi par la personne).
      const q = await admin.ok('POST', '/api/admin/products', { name: 'Jus SunnyD 1 L', category: 'Boissons', price_fc: 4500, barcode: '050200500145' });
      assert.equal((await admin.ok('GET', '/api/admin/products')).products.find((x) => x.id === q.id).name, 'Jus SunnyD 1 L');
      assert.equal((await admin.call('POST', '/api/admin/products', { name: 'Autre', category: 'Boissons', price_fc: 1, barcode: '050200500145' })).status, 409);
    });
    console.log('Caisse : produits, scan, vente');
    let crackers, starch;
    await check('produit avec code-barres, prix d’achat, seuil, stock initial dans l’agence choisie ; code-barres en double refusé', async () => {
      const c = await admin.ok('POST', '/api/admin/products', { name: 'Biscuits crackers', category: 'Fournitures', price_fc: 2500, purchase_price_fc: 1500,
        barcode: '6001087340869', min_stock: 3, description: 'Paquet 200 g', initial_qty: 6, agency_id: agencyId });
      const s = await admin.ok('POST', '/api/admin/products', { name: 'Spray amidon', category: 'Fournitures', price_fc: 6000, purchase_price_fc: 4000,
        barcode: '6009801234567', min_stock: 2, initial_qty: 4, agency_id: agencyId });
      const dup = await admin.call('POST', '/api/admin/products', { name: 'X', category: 'Fournitures', price_fc: 100, barcode: '6001087340869' });
      assert.equal(dup.status, 409); assert.match(dup.data.error, /Biscuits crackers/);
      await admin.ok('PATCH', `/api/admin/products/${s.id}`, { category: 'Emballage', description: 'Flacon 500 ml' });
      const all = await admin.ok('GET', '/api/admin/products');
      starch = all.products.find((p) => p.id === s.id); crackers = all.products.find((p) => p.id === c.id);
      assert.equal(starch.category, 'Emballage'); assert.equal(crackers.purchase_price_fc, 1500); assert.equal(crackers.min_stock, 3);
      assert.equal(all.stock.find((x) => x.product_id === c.id && x.agency_id === agencyId).qty, 6);
      assert.equal(all.stock.filter((x) => x.product_id === c.id && x.agency_id !== agencyId).every((x) => x.qty === 0), true);
    });
    await check('scan à la caisse : article trouvé dans le stock de l’agence ; code inconnu → message clair', async () => {
      const p = await agent.ok('GET', '/api/agency/products/barcode/6001087340869');
      assert.equal(p.name, 'Biscuits crackers'); assert.equal(p.qty, 6);
      const none = await agent.call('GET', '/api/agency/products/barcode/0000000000000');
      assert.equal(none.status, 404); assert.equal(none.data.error, 'Produit introuvable — vérifiez le code ou ajoutez le produit');
      assert.equal((await agent.call('GET', '/api/agency/products/barcode/%3Cx%3E')).status, 400);
    });
    let saleId;
    await check('vente : remise, montant reçu, monnaie ; stock baissé ; caisse = total', async () => {
      // La remise est réglée sur le produit : crackers 20 % le temps de cette vente.
      await admin.ok('PATCH', `/api/admin/products/${crackers.id}`, { discount_pct: 20 });
      // 2 × 2 500 FC avec 20 % → remise 1 000 FC, ligne à 4 000 FC ; spray sans remise
      const s = await agent.ok('POST', '/api/agency/sales', { pay_method: 'cash', amount_received_fc: 20000,
        items: [{ product_id: crackers.id, qty: 2, discount_pct: 20 }, { product_id: starch.id, qty: 1, discount_pct: 0 }] });
      saleId = s.id;
      await admin.ok('PATCH', `/api/admin/products/${crackers.id}`, { discount_pct: 0 });
      assert.equal(s.subtotal_fc, 11000); assert.equal(s.total_fc, 10000); assert.equal(s.change_fc, 10000); assert.equal(s.receipt_no, receiptNo(s.id));
      const info = await agent.ok('GET', '/api/agency/info');
      assert.equal(info.products.find((p) => p.id === crackers.id).qty, 4); assert.equal(info.products.find((p) => p.id === starch.id).qty, 3);
      assert.equal(info.cash.filter((c) => c.kind === 'vente' && c.method === 'cash').reduce((t, c) => t + c.total, 0), 10000);
      const card = await agent.ok('POST', '/api/agency/sales', { pay_method: 'carte', items: [{ product_id: starch.id, qty: 1 }] });
      assert.equal(card.total_fc, 6000); assert.equal(card.change_fc, 0);
    });
    await check('remises en % enregistrées par ligne ; % qui n’est pas celui du produit refusé sans rien vendre', async () => {
      const { db } = await import('../src/db.js');
      const lines = db.prepare('SELECT product_id, discount_pct, discount_fc FROM sale_items WHERE sale_id = ? ORDER BY product_id').all(saleId);
      assert.deepEqual(lines.find((l) => l.product_id === crackers.id), { product_id: crackers.id, discount_pct: 20, discount_fc: 1000 });
      assert.equal(lines.find((l) => l.product_id === starch.id).discount_fc, 0);
      assert.equal(db.prepare('SELECT discount_fc FROM sales WHERE id = ?').get(saleId).discount_fc, 1000);
      const before = (await agent.ok('GET', '/api/agency/info')).products.find((p) => p.id === starch.id).qty;
      const bad = await agent.call('POST', '/api/agency/sales', { pay_method: 'cash', amount_received_fc: 99999, items: [{ product_id: starch.id, qty: 1, discount_pct: 150 }] });
      assert.equal(bad.status, 400); assert.match(bad.data.error, /Remise non autorisée pour « Spray amidon »/);
      assert.equal((await agent.ok('GET', '/api/agency/info')).products.find((p) => p.id === starch.id).qty, before);
      // reçu insuffisant après remises → bloqué
      const low = await agent.call('POST', '/api/agency/sales', { pay_method: 'cash', amount_received_fc: 2999, items: [{ product_id: starch.id, qty: 1 }] });
      assert.equal(low.status, 400); assert.match(low.data.error, /insuffisant/);
    });
    await check('stock en transaction : montant insuffisant ou stock insuffisant → rien n’est vendu, rien ne bouge', async () => {
      const before = (await agent.ok('GET', '/api/agency/info')).products;
      const q = (ps, id) => ps.find((p) => p.id === id).qty;
      const r1 = await agent.call('POST', '/api/agency/sales', { pay_method: 'cash', amount_received_fc: 1000, items: [{ product_id: crackers.id, qty: 1 }] });
      assert.equal(r1.status, 400); assert.match(r1.data.error, /Montant reçu insuffisant/);
      const r2 = await agent.call('POST', '/api/agency/sales', { pay_method: 'cash', amount_received_fc: 900000,
        items: [{ product_id: crackers.id, qty: 1 }, { product_id: starch.id, qty: 99 }] });
      assert.equal(r2.status, 409);
      const after = (await agent.ok('GET', '/api/agency/info')).products;
      assert.equal(q(after, crackers.id), q(before, crackers.id)); assert.equal(q(after, starch.id), q(before, starch.id));
    });
    await check('reçu : #000001, adresse, téléphone, sous-total, remise, reçu, monnaie, code-barres, partage', async () => {
      await admin.ok('PUT', '/api/admin/rates', { settings: { company_address: 'Av. du Commerce 12, Gombe', company_phone: '+243 81 000 0000' } });
      const r = await agent.call('GET', `/api/agency/sales/${saleId}/recu`);
      assert.equal(r.status, 200); r.data = r.data.replace(/[\u202f\u00a0]/g, ' ');
      for (const t of [receiptNo(saleId), 'Av. du Commerce 12, Gombe', '+243 81 000 0000', 'Sous-total', '11 000 FC', 'Remise 20 %', '− 1 000 FC', 'Total de la ligne', '4 000 FC', 'Remise totale', 'Montant reçu', '20 000 FC',
        'Monnaie rendue', '10 000 FC', 'Merci de votre achat !', '<svg', 'data-share', 'data-print', 'Nouvelle vente', 'Espèces']) assert.ok(r.data.includes(t), t);
      assert.match(r.data, /<script nonce="[^"]+">/);
      // reçu ouvert seul : jamais affichable dans une autre page ; affiché dans la caisse (embed=1) : seulement par Fenix lui-même
      const hdr = async (u) => (await fetch(base + u, { headers: { cookie: agent.cookie() } })).headers.get('content-security-policy');
      assert.match(await hdr(`/api/agency/sales/${saleId}/recu`), /frame-ancestors 'none'/);
      assert.match(await hdr(`/api/agency/sales/${saleId}/recu?embed=1`), /frame-ancestors 'self'/);
    });
    console.log('Caisse : tableau de bord, rapports, historique');
    await check('stock bas (qty <= seuil) dans le tableau de bord ; chiffres POS', async () => {
      await agent.ok('POST', '/api/agency/sales', withProof({ pay_method: 'mpesa', payment_ref: 'MPX1', payer_phone: '0811111111', items: [{ product_id: crackers.id, qty: 2 }] }), true); // reste 2 <= 3
      const d = await admin.ok('GET', '/api/admin/dashboard');
      assert.ok(d.low_stock.some((x) => x.product_id === crackers.id && x.agency_id === agencyId && x.qty === 2));
      assert.ok(d.low_stock.some((x) => x.product_id === starch.id && x.qty === 2 && x.min_stock === 2)); // 2 restants, seuil 2 → bas aussi
      assert.ok(!d.low_stock.some((x) => x.product_id === starch.id && x.agency_id !== agencyId && x.qty > x.min_stock));
      assert.ok(d.total_products > 20); assert.ok(d.total_stock > 0); assert.ok(d.stock_value_fc > 0);
      assert.equal(d.transactions_today, 3);
      assert.equal(d.recent_sales[0].receipt_no.length, 7);
    });
    await check('rapport : chiffre d’affaires, coût d’achat, bénéfice brut, tendance par jour', async () => {
      const r = await admin.ok('GET', '/api/admin/report-sales?period=today');
      // ventes : 10 000 (crackers ×2 + spray − 1 000), 6 000 (spray), 5 000 (crackers ×2)
      assert.equal(r.revenue_fc, 21000); assert.equal(r.transactions, 3); assert.equal(r.products_sold, 6);
      assert.equal(r.cogs_fc, 2 * 1500 + 4000 + 4000 + 2 * 1500); assert.equal(r.gross_profit_fc, 21000 - 14000);
      const w = await admin.ok('GET', '/api/admin/report-sales?period=week'); assert.equal(w.by_day.length, 7);
      const m = await admin.ok('GET', '/api/admin/report-sales?period=month'); assert.equal(m.by_day.length, 30); assert.equal(m.by_day.at(-1).revenue_fc, 21000);
    });
    await check('rapport par produit : trié par recettes, après remises, bénéfice par ligne et total, période', async () => {
      const r = await admin.ok('GET', '/api/admin/report-sales?period=today');
      const rows = r.by_product;
      for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].revenue_fc >= rows[i].revenue_fc, 'trié par recettes');
      const c = rows.find((x) => x.product_id === crackers.id), sp = rows.find((x) => x.product_id === starch.id);
      // crackers : 2 × 2 500 à 20 % (4 000) + 2 × 2 500 M-Pesa (5 000) = 9 000 FC ; coût 4 × 1 500
      assert.deepEqual([c.sold, c.revenue_fc, c.cogs_fc, c.profit_fc], [4, 9000, 6000, 3000]);
      assert.equal(sp.revenue_fc, 6000 + 6000); assert.equal(sp.profit_fc, sp.revenue_fc - sp.cogs_fc);
      assert.equal(c.stock_left, (await admin.ok('GET', '/api/admin/products')).stock.filter((x) => x.product_id === crackers.id).reduce((t, x) => t + x.qty, 0));
      for (const x of rows) assert.equal(x.profit_fc, x.revenue_fc - x.cogs_fc);
      assert.equal(rows.reduce((t, x) => t + x.revenue_fc, 0), r.revenue_fc); assert.equal(rows.reduce((t, x) => t + x.cogs_fc, 0), r.cogs_fc);
      assert.equal(rows.reduce((t, x) => t + x.profit_fc, 0), r.gross_profit_fc);
      assert.ok(!rows.some((x) => x.sold === 0)); // 0 vente : absent
      const info = await agent.ok('GET', '/api/agency/info');
      assert.ok(!rows.some((x) => x.name === 'Carton grand')); assert.ok(info.products.some((p) => p.name === 'Carton grand'));
      // service : stock « — » (null)
      const photos = info.products.find((p) => p.is_service);
      await agent.ok('POST', '/api/agency/sales', { pay_method: 'cash', items: [{ product_id: photos.id, qty: 1 }] });
      assert.equal((await admin.ok('GET', '/api/admin/report-sales?period=today')).by_product.find((x) => x.product_id === photos.id).stock_left, null);
      // vente d'il y a 3 jours : absente d'Aujourd'hui, présente dans Semaine
      const { db } = await import('../src/db.js');
      const old = db.prepare("INSERT INTO sales (agency_id, user_id, total_fc, pay_method, created_at) VALUES (?, 1, 3000, 'cash', datetime('now','-3 day'))").run(agencyId).lastInsertRowid;
      const carton = info.products.find((p) => p.name === 'Carton grand');
      db.prepare('INSERT INTO sale_items (sale_id, product_id, qty, unit_price_fc, unit_cost_fc) VALUES (?, ?, 1, 4000, 0)').run(old, carton.id);
      assert.ok(!(await admin.ok('GET', '/api/admin/report-sales?period=today')).by_product.some((x) => x.product_id === carton.id));
      assert.ok((await admin.ok('GET', '/api/admin/report-sales?period=week')).by_product.some((x) => x.product_id === carton.id));
      db.prepare('DELETE FROM sale_items WHERE sale_id = ?').run(old); db.prepare('DELETE FROM sales WHERE id = ?').run(old);
    });
    await check('historique : recherche par n° de reçu ou par date (back-office et agence)', async () => {
      const byNo = await admin.ok('GET', `/api/admin/sales?q=${encodeURIComponent(receiptNo(saleId))}`);
      assert.equal(byNo.rows.length, 1); assert.equal(byNo.rows[0].total_fc, 10000);
      const today = new Date().toISOString().slice(0, 10);
      assert.equal((await admin.ok('GET', `/api/admin/sales?q=${today}`)).total, 4); // 3 ventes + 1 service (rapport par produit)
      assert.equal((await admin.ok('GET', '/api/admin/sales?q=2001-01-01')).total, 0);
      assert.equal((await agent.ok('GET', `/api/agency/sales?q=${saleId}`)).rows.length, 1);
    });
    console.log('Caisse : preuve Mobile Money');
    let proofSale;
    await check('Mobile Money sans photo → refusé (400) et rien ne bouge ; espèces sans photo → normal', async () => {
      const before = (await agent.ok('GET', '/api/agency/info')).products.find((p) => p.id === starch.id).qty;
      for (const m of ['mpesa', 'orange', 'airtel']) {
        const r = await agent.call('POST', '/api/agency/sales', { pay_method: m, items: [{ product_id: starch.id, qty: 1 }] });
        assert.equal(r.status, 400, m); assert.match(r.data.error, /Photo de la notification Mobile Money obligatoire/);
        const r2 = await agent.call('POST', '/api/agency/sales', withProof({ pay_method: m, items: [{ product_id: starch.id, qty: 1 }] }, null), true);
        assert.equal(r2.status, 400, m + ' multipart sans fichier');
      }
      // photo sans téléphone du client → refusé aussi
      const noPhone = await agent.call('POST', '/api/agency/sales', withProof({ pay_method: 'orange', items: [{ product_id: starch.id, qty: 1 }] }), true);
      assert.equal(noPhone.status, 400); assert.match(noPhone.data.error, /Téléphone du client qui a payé obligatoire/);
      assert.equal((await agent.call('POST', '/api/agency/sales', withProof({ pay_method: 'orange', payer_phone: '12345', items: [{ product_id: starch.id, qty: 1 }] }), true)).status, 400);
      const fake = await agent.call('POST', '/api/agency/sales', withProof({ pay_method: 'mpesa', payer_phone: '0811111111', items: [{ product_id: starch.id, qty: 1 }] }, Buffer.from('pas une image')), true);
      assert.equal(fake.status, 400); assert.match(fake.data.error, /photo/);
      assert.equal((await agent.ok('GET', '/api/agency/info')).products.find((p) => p.id === starch.id).qty, before);
    });
    await check('Mobile Money avec photo : vente enregistrée avec moyen, référence et preuve ; photo interne', async () => {
      const s = await agent.ok('POST', '/api/agency/sales', withProof({ pay_method: 'airtel', payment_ref: 'AIR-7788', payer_phone: '+243 99 777 8888', items: [{ product_id: starch.id, qty: 1 }] }), true);
      proofSale = s.id; assert.equal(s.proof, true);
      const { db } = await import('../src/db.js');
      const row = db.prepare('SELECT pay_method, payment_ref, payment_proof FROM sales WHERE id = ?').get(s.id);
      assert.deepEqual([row.pay_method, row.payment_ref], ['airtel', 'AIR-7788']);
      assert.equal(db.prepare('SELECT payer_phone FROM sales WHERE id = ?').get(s.id).payer_phone, '+243997778888'); assert.equal(row.payment_proof, `${String(s.id).padStart(6, '0')}.jpg`);
      assert.ok(fs.existsSync(path.join(dir, 'payment-proofs', row.payment_proof)));
      // photo visible par le personnel connecté, jamais sans connexion
      const img = await admin.call('GET', `/api/admin/sales/${s.id}/proof`); assert.equal(img.status, 200); assert.match(img.type, /image\/jpeg/);
      assert.equal((await agent.call('GET', `/api/agency/sales/${s.id}/proof`)).status, 200);
      assert.equal((await pub.call('GET', `/api/admin/sales/${s.id}/proof`)).status, 401);
      assert.equal((await pub.call('GET', `/api/agency/sales/${s.id}/proof`)).status, 401);
      assert.equal((await pub.call('GET', `/payment-proofs/${row.payment_proof}`)).status, 404);
      // reçu du client : « Preuve jointe », jamais l'image
      const recu = (await agent.call('GET', `/api/agency/sales/${s.id}/recu`)).data;
      assert.match(recu, /Preuve jointe/); assert.match(recu, /AIR-7788/);
      assert.ok(!recu.includes('/proof') && !recu.includes(row.payment_proof) && !/<img/.test(recu));
      assert.ok(!recu.includes('997778888'), 'le téléphone du client n’est pas sur le reçu');
      // espèces avec une photo jointe par erreur : vente normale, photo non gardée
      const c = await agent.ok('POST', '/api/agency/sales', withProof({ pay_method: 'cash', items: [{ product_id: starch.id, qty: 1 }] }), true);
      assert.equal(c.proof, false);
      assert.equal(fs.readdirSync(path.join(dir, 'payment-proofs')).filter((f) => f.startsWith('tmp-')).length, 0);
    });
    await check('historique : preuve, référence, produits ; filtre « Preuves manquantes »', async () => {
      const { db } = await import('../src/db.js');
      db.prepare("INSERT INTO sales (agency_id, user_id, total_fc, pay_method) VALUES (?, 1, 1000, 'mpesa')").run(agencyId); // ancienne vente de test sans photo
      const all = await admin.ok('GET', '/api/admin/sales');
      const withP = all.rows.find((r) => r.id === proofSale);
      assert.equal(withP.has_proof, true); assert.equal(withP.proof_missing, false); assert.equal(withP.payer_phone, '+243997778888'); assert.equal(withP.payment_ref, 'AIR-7788'); assert.match(withP.products, /1 × Spray amidon/);
      const miss = await admin.ok('GET', '/api/admin/sales?proof=missing');
      assert.equal(miss.total, 1); assert.ok(miss.rows.every((r) => ['mpesa', 'orange', 'airtel'].includes(r.pay_method) && r.proof_missing));
      assert.ok(all.rows.some((r) => r.pay_method === 'cash' && !r.proof_missing));
      db.prepare('DELETE FROM sales WHERE id = ?').run(miss.rows[0].id);
    });
    console.log('Caisse : paiement en dollars');
    await check('vente en $ : taux tapé à la caisse, monnaie en FC, enregistrée, caisse FC du soir = espèces FC − monnaie FC', async () => {
      const tel = await admin.ok('POST', '/api/admin/products', { name: 'Téléphone Itel', category: 'Fournitures', price_fc: 140000, purchase_price_fc: 100000, initial_qty: 3, agency_id: agencyId });
      const info0 = await agent.ok('GET', '/api/agency/info');
      assert.equal(info0.usd_rate_fc, null); // aucun taux encore enregistré
      const cashFc = (inf) => inf.cash.filter((c) => c.method === 'cash').reduce((t, c) => t + c.total, 0);
      const before = cashFc(info0);
      const noRate = await agent.call('POST', '/api/agency/sales', { pay_method: 'usd', received_usd: 100, items: [{ product_id: tel.id, qty: 1 }] });
      assert.equal(noRate.status, 400); assert.match(noRate.data.error, /Taux du jour obligatoire/);
      const short = await agent.call('POST', '/api/agency/sales', { pay_method: 'usd', usd_rate_fc: 2800, received_usd: 40, items: [{ product_id: tel.id, qty: 1 }] });
      assert.equal(short.status, 400); assert.match(short.data.error, /insuffisant/);
      const s = await agent.ok('POST', '/api/agency/sales', { pay_method: 'usd', usd_rate_fc: 2800, received_usd: 100, items: [{ product_id: tel.id, qty: 1 }] });
      assert.deepEqual([s.total_fc, s.currency, s.received_usd, s.rate_fc, s.total_usd, s.change_fc, s.amount_received_fc], [140000, 'USD', 100, 2800, 50, 140000, 280000]);
      const { db } = await import('../src/db.js');
      const row = db.prepare('SELECT total_fc, currency, received_usd, rate_fc, change_fc FROM sales WHERE id = ?').get(s.id);
      assert.deepEqual(row, { total_fc: 140000, currency: 'USD', received_usd: 100, rate_fc: 2800, change_fc: 140000 });
      const info1 = await agent.ok('GET', '/api/agency/info');
      assert.equal(info1.usd_rate_fc, 2800); // le taux tapé devient le taux enregistré
      assert.equal(cashFc(info1), before - 140000); // la monnaie FC sort de la caisse FC
      assert.equal(info1.cash.filter((c) => c.method === 'usd').reduce((t, c) => t + c.usd, 0), 100);
      assert.equal(info1.products.find((p) => p.id === tel.id).qty, 2);
      // reçu : « Payé en $ », « Apporté : 100,00 $ », monnaie en FC
      const recu = (await agent.call('GET', `/api/agency/sales/${s.id}/recu`)).data.replace(/[\u202f\u00a0]/g, ' ');
      for (const t of ['Payé en $', 'Taux : 1 $ = 2 800 FC', 'Total en $', '50,00 $', 'Apporté', '100,00 $ (280 000 FC)', 'Monnaie rendue (en FC)', '140 000 FC']) assert.ok(recu.includes(t), t);
      // historique : « $ » et le montant apporté
      const h = (await admin.ok('GET', `/api/admin/sales?q=${s.id}`)).rows[0];
      assert.deepEqual([h.currency, h.received_usd, h.rate_fc, h.change_fc], ['USD', 100, 2800, 140000]);
      // nouveau taux le lendemain : tapé à la caisse, devient le taux enregistré
      await agent.ok('POST', '/api/agency/sales', { pay_method: 'usd', usd_rate_fc: 2900, received_usd: 50, items: [{ product_id: tel.id, qty: 1 }] });
      assert.equal((await agent.ok('GET', '/api/agency/info')).usd_rate_fc, 2900);
      // caisse du soir : FC attendu tient compte de la monnaie, les dollars sont comptés à part
      const close = await agent.ok('POST', '/api/agency/close', { given_cash_fc: cashFc(await agent.ok('GET', '/api/agency/info')) });
      assert.equal(close.gap_fc, 0); assert.equal(close.usd_received, 150);
    });
    console.log('Caisse : paiement mixte, totaux par moyen, dollars');
    await check('vente mixte : enregistrée MIX, caisse $ et FC justes, reçu, historique ; refus sans rien vendre', async () => {
      const { db } = await import('../src/db.js');
      const tel = db.prepare("SELECT id FROM products WHERE name = 'Téléphone Itel'").get()
        || { id: (await admin.ok('POST', '/api/admin/products', { name: 'Téléphone Itel', category: 'Fournitures', price_fc: 140000, purchase_price_fc: 100000, agency_id: agencyId })).id };
      await admin.ok('POST', '/api/admin/stock', { agency_id: agencyId, product_id: tel.id, delta: 10 });
      const inf0 = await agent.ok('GET', '/api/agency/info');
      const qty0 = inf0.products.find((p) => p.id === tel.id).qty;
      const cashFc = (inf) => inf.cash.filter((c) => c.method === 'cash').reduce((t, c) => t + c.total, 0);
      const dollars = (inf) => inf.cash.filter((c) => c.method === 'usd').reduce((t, c) => t + c.usd, 0);
      const sale = (b) => agent.call('POST', '/api/agency/sales', { pay_method: 'mix', items: [{ product_id: tel.id, qty: 1 }], ...b });
      // refus : insuffisant, taux manquant, négatif → rien ne bouge
      for (const [b, re] of [[{ usd_rate_fc: 2800, received_usd: 10, received_fc: 50000 }, /Il manque 62\s000 FC/], [{ received_usd: 20, received_fc: 84000 }, /Taux du jour/],
        [{ usd_rate_fc: 2800, received_usd: -1, received_fc: 300000 }, /négatifs/]]) {
        const r = await sale(b); assert.equal(r.status, 400); assert.match(r.data.error, re);
      }
      const inf1 = await agent.ok('GET', '/api/agency/info');
      assert.equal(inf1.products.find((p) => p.id === tel.id).qty, qty0); assert.equal(cashFc(inf1), cashFc(inf0));
      // 20 $ + 84 000 FC → monnaie 0
      const a = (await sale({ usd_rate_fc: 2800, received_usd: 20, received_fc: 84000 })).data;
      assert.deepEqual([a.total_fc, a.currency, a.received_usd, a.rate_fc, a.change_fc, a.amount_received_fc], [140000, 'MIX', 20, 2800, 0, 140000]);
      // 20 $ + 90 000 FC → monnaie 6 000 FC
      const b = (await sale({ usd_rate_fc: 2800, received_usd: 20, received_fc: 90000 })).data;
      assert.equal(b.change_fc, 6000); assert.equal(b.amount_received_fc, 146000);
      // tout en FC, ou tout en $ : accepté
      assert.equal((await sale({ usd_rate_fc: 2800, received_usd: 0, received_fc: 140000 })).status, 201);
      assert.equal((await sale({ usd_rate_fc: 2800, received_usd: 50, received_fc: 0 })).status, 201);
      const row = db.prepare('SELECT currency, received_usd, rate_fc, amount_received_fc, change_fc FROM sales WHERE id = ?').get(a.id);
      assert.deepEqual(row, { currency: 'MIX', received_usd: 20, rate_fc: 2800, amount_received_fc: 140000, change_fc: 0 });
      const inf2 = await agent.ok('GET', '/api/agency/info');
      assert.equal(inf2.products.find((p) => p.id === tel.id).qty, qty0 - 4);
      // caisse FC : + 84 000 + 90 000 − 6 000 + 140 000 ; caisse $ : + 20 + 20 + 50
      assert.equal(cashFc(inf2) - cashFc(inf1), 84000 + 90000 - 6000 + 140000);
      assert.equal(Math.round((dollars(inf2) - dollars(inf1)) * 100) / 100, 90);
      assert.equal(inf2.usd_rate_fc, 2800);
      const recu = (await agent.call('GET', `/api/agency/sales/${b.id}/recu`)).data.replace(/[\u202f\u00a0]/g, ' ');
      for (const t of ['Payé en mixte', 'Taux : 1 $ = 2 800 FC', '50,00 $ (140 000 FC)', 'Apporté', '20,00 $ (56 000 FC) + 90 000 FC', 'Monnaie rendue (en FC)', '6 000 FC',
        'Payé en mixte : apporté 20,00 $ (56 000 FC) + 90 000 FC']) assert.ok(recu.includes(t), t);
      const h = (await admin.ok('GET', `/api/admin/sales?q=${b.id}`)).rows[0];
      assert.deepEqual([h.currency, h.received_usd, h.rate_fc, h.change_fc, h.pay_method, h.proof_missing], ['MIX', 20, 2800, 6000, 'mix', false]);
      // clôture du soir : écart 0, dollars comptés à part
      const close = await agent.ok('POST', '/api/agency/close', { given_cash_fc: cashFc(inf2) });
      assert.equal(close.gap_fc, 0); assert.ok(close.usd_received >= 90);
    });
    await check('rapport : totaux par moyen de paiement (même à 0), « dont payé en $ », tableau de bord', async () => {
      const r = await admin.ok('GET', '/api/admin/report-sales?period=today');
      assert.deepEqual(r.by_method.map((x) => x.method), ['cash', 'mpesa', 'orange', 'airtel', 'carte', 'usd', 'mix']);
      const { db } = await import('../src/db.js');
      for (const x of r.by_method) {
        const t = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(total_fc),0) t FROM sales WHERE pay_method = ? AND date(created_at) = date('now')").get(x.method);
        assert.deepEqual([x.count, x.total_fc], [t.n, t.t], x.method);
      }
      assert.deepEqual([r.by_method.find((x) => x.method === 'mix').count, r.by_method.find((x) => x.method === 'mix').total_fc], [4, 560000]);
      assert.equal(r.by_method.reduce((t, x) => t + x.total_fc, 0), r.revenue_fc);
      assert.ok(r.by_method.some((x) => x.count === 0 && x.total_fc === 0)); // un moyen à 0 s'affiche quand même
      // dollars : vente en $ 100 $ + 50 $ (taux 2 800 puis 2 900) + mixtes 20 + 20 + 0 + 50 $
      const usd = db.prepare("SELECT SUM(received_usd) u, SUM(ROUND(received_usd * rate_fc)) f FROM sales WHERE currency IN ('USD','MIX')").get();
      assert.equal(r.usd_received, usd.u); assert.equal(r.usd_received_fc, usd.f);
      seen.push(`par moyen (aujourd'hui) : ${r.by_method.map((x) => `${x.label} ${x.count} / ${x.total_fc}`).join(' · ')}`);
      seen.push(`dont payé en $ : ${r.usd_received} $ (${r.usd_received_fc} FC)`);
      const d = await admin.ok('GET', '/api/admin/dashboard');
      assert.deepEqual(d.by_method_today, r.by_method);
    });
    await check('Tarifs et réglages : « Taux du jour » = le même taux que la caisse', async () => {
      assert.equal((await admin.ok('GET', '/api/admin/rates')).settings.usd_rate_fc, '2800');
      await admin.ok('PUT', '/api/admin/rates', { settings: { usd_rate_fc: '2850' } });
      assert.equal((await agent.ok('GET', '/api/agency/info')).usd_rate_fc, 2850);
      assert.equal((await admin.call('PUT', '/api/admin/rates', { settings: { usd_rate_fc: '12' } })).status, 400);
      await admin.ok('PUT', '/api/admin/rates', { settings: { usd_rate_fc: '' } }); // vide : taux gardé
      assert.equal((await agent.ok('GET', '/api/agency/info')).usd_rate_fc, 2850);
    });
    console.log('Caisse : photo, mode vendeur');
    await check('photo du produit : enregistrée, visible seulement par le personnel connecté', async () => {
      const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
      const fd = new FormData(); fd.append('photo', new Blob([png], { type: 'image/png' }), 'p.png');
      const r = await admin.ok('POST', `/api/admin/products/${crackers.id}/photo`, fd, true);
      assert.match(r.photo_url, /\.png$/);
      assert.equal((await agent.call('GET', `/product-photos/${r.photo_url}`)).status, 200);
      assert.equal((await pub.call('GET', `/product-photos/${r.photo_url}`)).status, 401);
      const bad = new FormData(); bad.append('photo', new Blob([Buffer.from('pas une image')], { type: 'image/png' }), 'x.png');
      assert.equal((await admin.call('POST', `/api/admin/products/${crackers.id}/photo`, bad, true)).status, 400);
      await admin.ok('DELETE', `/api/admin/products/${crackers.id}/photo`);
    });
    await check('code PIN vendeur : 4 chiffres, haché, jamais renvoyé, changement avec l’ancien PIN', async () => {
      assert.equal((await admin.ok('GET', '/api/admin/rates')).seller_pin_set, false);
      assert.equal((await admin.call('POST', '/api/admin/seller-pin/check', { pin: '1234' })).status, 409);
      assert.equal((await admin.call('PUT', '/api/admin/seller-pin', { pin: '12a4' })).status, 400);
      await admin.ok('PUT', '/api/admin/seller-pin', { pin: '2468' });
      const rates = await admin.ok('GET', '/api/admin/rates');
      assert.equal(rates.seller_pin_set, true); assert.ok(!('seller_pin_hash' in rates.settings));
      assert.equal((await admin.call('POST', '/api/admin/seller-pin/check', { pin: '1111' })).status, 403);
      await admin.ok('POST', '/api/admin/seller-pin/check', { pin: '2468' });
      assert.equal((await admin.call('PUT', '/api/admin/seller-pin', { pin: '1357', old_pin: '0000' })).status, 403);
      await admin.ok('PUT', '/api/admin/seller-pin', { pin: '1357', old_pin: '2468' });
      await admin.ok('POST', '/api/admin/seller-pin/check', { pin: '1357' });
      assert.equal((await agent.call('PUT', '/api/admin/seller-pin', { pin: '0000' })).status, 403); // l'agent ne règle pas le PIN
    });
  } finally { server.close(); off.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  console.log('\nValeurs vues :\n  ' + seen.join('\n  '));
  console.log(`\nCaisse au comptoir : ${passed} contrôles réussis.`);
} catch (e) {
  console.error('\nÉCHEC :', e.message);
  process.exitCode = 1;
}
