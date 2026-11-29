// Test de la caisse au comptoir dans un vrai navigateur (Chrome) : fiche produit, scan (saisie du code), encaissement, reçu, mode vendeur.
// Ignoré proprement si Chrome ou playwright-core ne sont pas installés.  Variables : PLAYWRIGHT, CHROME, SHOTS (dossier de captures).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const pw = await import(process.env.PLAYWRIGHT || 'playwright-core').catch(() => null);
const chrome = [process.env.CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => p && fs.existsSync(p));
if (!pw || !chrome) { console.log('Caisse : test navigateur ignoré (Chrome / playwright-core absents).'); process.exit(0); }

const { startOffMock } = await import('./off-mock.js');
const off = await startOffMock(); // faux Open Food Facts
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenix-uipos-'));
Object.assign(process.env, { DATA_DIR: dir, NO_LISTEN: '1', SEED_DEMO: '1', NODE_ENV: 'test', ADMIN_PHONE: '0800000000', ADMIN_PASSWORD: 'admin123' });
const { app } = await import('../src/server.js');
const server = app.listen(0);
const base = `http://localhost:${server.address().port}`;
let passed = 0;
const check = async (name, fn) => { await fn(); passed++; console.log(`  ✓ ${name}`); };
const b = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
try {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('dialog', (d) => d.accept());
  await page.route(/basemaps\.cartocdn\.com|fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 204 }));
  // Après « Confirmer / Encaisser » : le reçu s'affiche dans la même page (pas de nouvel onglet).
  const payAndReceipt = async (p = page) => {
    const pages = ctx.pages().length;
    await p.click('#payGo');
    await p.waitForSelector('#recuDlg[open]');
    const f = p.frameLocator('#recuFrame'); await f.locator('.receipt').waitFor();
    assert.equal(ctx.pages().length, pages, 'aucun nouvel onglet');
    const text = (await f.locator('body').textContent()).replace(/[\u202f\u00a0]/g, ' ');
    const html = await f.locator('html').innerHTML();
    return { f, text, html, no: (await p.textContent('#recuNo')).replace('Reçu ', '') };
  };
  const shot = (n, p = page) => process.env.SHOTS && p.screenshot({ path: path.join(process.env.SHOTS, `${n}.png`), fullPage: false });

  await page.goto(`${base}/admin/`);
  await page.fill('input[name=phone]', '0800000000'); await page.fill('input[name=password]', 'admin123');
  await page.click('#login button[type=submit]');
  await page.waitForSelector('text=Caisse au comptoir');

  await check('tableau de bord : cartes POS, actions rapides, « Tous les stocks sont à un bon niveau » ou liste du stock bas', async () => {
    for (const t of ['Nouvelle vente', 'Ajouter un produit', 'Voir les produits', 'Historique des ventes', 'Valeur du stock', 'Transactions aujourd’hui']) assert.ok(await page.locator(`text=${t}`).first().isVisible(), t);
    assert.ok(await page.locator('text=/Stock bas \\(\\d+\\)/').isVisible());
    assert.ok(await page.locator('#sellerBtn').isDisabled(), 'mode vendeur désactivé sans PIN');
    await shot('pos-1-tableau-de-bord');
  });

  await check('fiche produit dans l’ordre : photo, code-barres (bandeau vert + nom pré-rempli), nom, catégorie, prix, stock, description', async () => {
    await page.click('[data-newprod]');
    await page.waitForSelector('#pf');
    const order = await page.$$eval('#pf > *', (els) => els.map((e) => e.id || e.className || e.tagName));
    assert.ok(order.indexOf('photo-pick') < order.findIndex((x) => /stack/.test(x)), `photo avant code-barres : ${order}`);
    await page.fill('#pfCode', '6001087340869'); await page.dispatchEvent('#pfCode', 'change');
    assert.match(await page.textContent('#pfBan'), /Code-barres : 6001087340869 — Remplissez le nom/);
    assert.equal(await page.inputValue('#pfName'), 'Article 0869');
    await page.fill('#pfName', 'Biscuits crackers');
    await page.fill('[name=category]', 'Fournitures');
    await page.fill('[name=purchase_price_fc]', '1500'); await page.fill('[name=price_fc]', '2500');
    await page.fill('[name=initial_qty]', '12'); await page.fill('[name=min_stock]', '3');
    await page.fill('[name=description]', 'Paquet 200 g');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    await page.setInputFiles('#pfFile', { name: 'crackers.png', mimeType: 'image/png', buffer: png });
    assert.match(await page.textContent('#pfPickT'), /Changer la photo/);
    await shot('pos-2-fiche-produit');
    await page.click('#pf button.primary');
    await page.waitForSelector('text=Biscuits crackers');
    assert.ok(await page.locator('text=/Tous les produits \\(\\d+\\)/').isVisible());
    assert.ok(await page.locator('#pList img.thumb').first().isVisible(), 'photo dans la liste');
    await shot('pos-3-liste-produits');
  });

  await check('scan pour AJOUTER : nom trouvé en ligne (modifiable), sinon « Article XXXX », erreur → aucun message d’erreur', async () => {
    const fresh = async () => { await page.click('#newProd'); await page.waitForSelector('#pf'); };
    const type = async (code) => { await page.fill('#pfCode', code); await page.press('#pfCode', 'Enter'); };
    await page.click('[data-go=articles]'); await page.waitForSelector('#newProd');
    // trouvé : SunnyD
    await fresh(); await type('050200500145');
    await page.waitForFunction(() => document.querySelector('#pfName').value === 'SunnyD Tangy Original');
    assert.equal(await page.textContent('#pfNameNote'), 'Nom trouvé en ligne — tu peux le modifier');
    assert.equal(await page.inputValue('[name=category]'), 'Boissons');
    assert.match(await page.textContent('#pfBan'), /SunnyD Tangy Original/);
    await shot('pos-8-nom-trouve-en-ligne');
    await page.fill('#pfName', 'SunnyD Tangy Original 1 L'); // modifiable à la main
    await page.fill('[name=price_fc]', '4500'); await page.fill('[name=initial_qty]', '6');
    await page.click('#pf button.primary'); await page.waitForSelector('text=SunnyD Tangy Original 1 L');
    // pas trouvé : repli
    await fresh(); await type('4000000000017'); await page.waitForTimeout(400);
    assert.equal(await page.inputValue('#pfName'), 'Article 0017'); assert.ok(await page.locator('#pfNameNote.hidden').count());
    assert.match(await page.textContent('#pfBan'), /Code-barres : 4000000000017 — Remplissez le nom/);
    await page.fill('[name=category]', 'Fournitures'); await page.fill('[name=price_fc]', '800');
    await page.click('#pf button.primary'); await page.waitForSelector('text=Article 0017');
    // erreur et délai dépassé : repli, pas de message d'erreur
    for (const code of ['1111111111111', '3333333333333']) {
      await fresh(); await type(code); await page.waitForTimeout(900);
      assert.equal(await page.inputValue('#pfName'), `Article ${code.slice(-4)}`);
      assert.equal(await page.locator('.toast.err').count(), 0);
      await page.click('[data-close]');
    }
    // code déjà enregistré : refusé
    await fresh(); await type('050200500145');
    assert.match(await page.textContent('#pfBan'), /déjà enregistré/);
    await page.click('[data-close]');
  });

  await check('code PIN vendeur défini dans Tarifs et réglages', async () => {
    await page.click('[data-go=tarifs]'); await page.waitForSelector('#pinF');
    await page.fill('#pinF [name=pin]', '2468'); await page.fill('#pinF [name=pin2]', '2468');
    await page.click('#pinF button'); await page.waitForSelector('.badge.b-ok'); await page.waitForSelector('#sellerBtn:not([disabled])');
    assert.ok(!(await page.locator('#sellerBtn').isDisabled()));
  });

  let receipt;
  await check('caisse : scan → paiement ouvert tout de suite ; « Scanner un autre article » ; code inconnu → pas de paiement ; encaissement et reçu', async () => {
    // Remise réglée sur le produit (back office) : Biscuits crackers à 20 % pour cette vente.
    const setPct = (pct) => page.evaluate(async (v) => {
      const { products } = await (await fetch('/api/admin/products')).json();
      const id = products.find((x) => x.name === 'Biscuits crackers').id;
      const r = await fetch(`/api/admin/products/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ discount_pct: v }) });
      if (!r.ok) throw new Error('remise produit : ' + r.status);
    }, pct);
    await setPct(20);
    await page.goto(`${base}/agence/#vente`); await page.waitForSelector('#codeIn');
    const money = async (sel) => (await page.textContent(sel)).replace(/[  ]/g, ' ');
    // 1er scan : ajouté (+1) et paiement ouvert avec le bon total
    await page.fill('#codeIn', '6001087340869'); await page.press('#codeIn', 'Enter');
    await page.waitForSelector('#payDlg[open]');
    assert.match(await page.textContent('#scanMsg'), /Ajouté : « Biscuits crackers » \(\+1\)/);
    assert.equal(await money('#payTotal'), '2 000 FC'); // 2 500 − 20 % (remise du produit)
    assert.match(await page.textContent('#payLines'), /Biscuits crackers/);
    assert.ok(await page.locator('#payLines .thumb').count(), 'photo de la ligne');
    // « Scanner un autre article » : retour à la vente, panier gardé, 2e scan → paiement avec le total des deux
    await page.click('#payMore'); assert.equal(await page.locator('#payDlg[open]').count(), 0);
    assert.equal(await money('#cartTotal'), '2 500 FC');
    await page.fill('#codeIn', '6001087340869'); await page.press('#codeIn', 'Enter');
    await page.waitForSelector('#payDlg[open]'); await page.waitForTimeout(100);
    assert.equal(await money('#payTotal'), '4 000 FC');
    // code inconnu : message clair, le paiement ne s'ouvre pas
    await page.click('#payMore');
    await page.fill('#codeIn', '999'); await page.press('#codeIn', 'Enter'); await page.waitForTimeout(400);
    assert.equal(await page.textContent('#scanMsg'), 'Produit introuvable — vérifiez le code ou ajoutez le produit');
    assert.equal(await page.locator('#payDlg[open]').count(), 0);
    await shot('pos-4-caisse-panier');
    // « Encaisser » rouvre le paiement ; remise du produit (20 %) appliquée toute seule, le vendeur ne peut pas la changer
    await page.click('#checkout'); await page.waitForSelector('#payDlg[open]');
    assert.equal(await page.locator('#payLines [data-pct], #payLines input').count(), 0, 'pas de champ % pour le vendeur');
    assert.equal(await money('#paySub'), '5 000 FC'); assert.equal(await money('#payDiscTotal'), '− 1 000 FC'); assert.equal(await money('#payTotal'), '4 000 FC');
    assert.match(await money('#payLines [data-disc]'), /Remise 20 % : − 1 000 FC/); assert.equal(await money('#payLines [data-net]'), '4 000 FC');
    await page.fill('#payReceived', '1000');
    assert.ok(await page.locator('#payGo').isDisabled(), 'bloqué si montant reçu < total après remises');
    assert.ok(await page.locator('#payChange.bad').count());
    await page.fill('#payReceived', '10000');
    assert.equal(await money('#payChange'), '6 000 FC');
    await shot('pos-5-encaissement');
    const r1 = await payAndReceipt();
    await setPct(0);
    receipt = r1.text;
    assert.equal(r1.no, '#000001'); assert.match((await page.textContent('#recuSum')).replace(/[\u202f\u00a0]/g, ' '), /Total 4 000 FC · monnaie à rendre 6 000 FC/);
    for (const t of ['#000001', 'Sous-total', '5 000 FC', 'Remise 20 %', '− 1 000 FC', 'Total de la ligne', '4 000 FC', 'Remise totale', 'Montant reçu', '10 000 FC', 'Monnaie rendue', '6 000 FC',
      'Merci de votre achat !', 'Nouvelle vente', 'Partager']) assert.ok(receipt.includes(t), t);
    assert.ok(await r1.f.locator('.r-code svg').isVisible());
    await shot('pos-6-recu');
    // « Nouvelle vente » (dans le reçu) : retour au panneau Vente, panier vide
    await r1.f.locator('[data-new]').click();
    await page.waitForFunction(() => !document.querySelector('#recuDlg').open);
    assert.match(await page.textContent('#cart'), /Scannez un article/);
    assert.ok(await page.isVisible('[data-panel=vente]'));
    // stock baissé : 12 − 2 = 10
    await page.waitForTimeout(300);
    assert.match(await page.textContent('[data-add]:has-text("Biscuits crackers") small'), /Stock : 10/);
  });

  await check('ajout rapide (+ article) : ajouté au panier sans ouvrir le paiement ; « Encaisser » l’ouvre', async () => {
    const chip = page.locator('#quick [data-add]').first();
    await chip.waitFor(); await chip.click(); await chip.click(); await page.waitForTimeout(200);
    assert.equal(await page.locator('#payDlg[open]').count(), 0);
    assert.match((await page.textContent('#cartTotal')).replace(/[  ]/g, ' '), /5 000 FC/);
    await page.click('#checkout'); await page.waitForSelector('#payDlg[open]');
    await page.click('#payDlg [data-cancel]');
    await page.click('#clearCart').catch(() => {}); // vider (confirmation acceptée ci-dessous)
  });

  await check('Mobile Money : photo de la notification + téléphone du client obligatoires ; preuve dans l’historique, jamais sur le reçu', async () => {
    await page.fill('#codeIn', '6001087340869'); await page.press('#codeIn', 'Enter'); await page.waitForSelector('#payDlg[open]');
    await page.click('#payMethod [data-v=mpesa]');
    assert.ok(await page.locator('#momoBox:not(.hidden)').count());
    assert.ok(await page.locator('#payGo').isDisabled());
    assert.match(await page.textContent('#proofMsg'), /photo de la notification/);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    await page.setInputFiles('#proofFile', { name: 'notif.png', mimeType: 'image/png', buffer: png });
    await page.waitForSelector('#proofX:not(.hidden)');
    assert.ok(await page.locator('#payGo').isDisabled(), 'téléphone encore manquant');
    assert.match(await page.textContent('#proofMsg'), /téléphone du client/);
    await page.fill('#payPhone', '0812345678'); await page.fill('#payRef', 'MP-555');
    assert.ok(!(await page.locator('#payGo').isDisabled()));
    // retour en espèces : plus rien de demandé
    await page.click('#payMethod [data-v=cash]'); await page.fill('#payReceived', '5000');
    assert.ok(await page.locator('#momoBox.hidden').count()); assert.ok(!(await page.locator('#payGo').isDisabled()));
    await page.click('#payMethod [data-v=mpesa]');
    await shot('pos-9-preuve-mobile-money');
    const r2 = await payAndReceipt();
    const recu = r2.html;
    assert.match(recu, /Preuve jointe/); assert.match(recu, /MP-555/); assert.ok(!/<img/.test(recu)); assert.ok(!recu.includes('0812345678'));
    await page.click('#recuNew');
    await page.goto(`${base}/admin/#ventes`); await page.waitForSelector('#hRows tr');
    assert.ok(await page.locator('#hRows img.thumb').count(), 'miniature de la preuve');
    await shot('pos-10-historique-preuves');
    assert.match(await page.textContent('#hRows'), /MP-555/); assert.match(await page.textContent('#hRows'), /0812345678/);
    await page.locator('#hRows [data-proof]').first().click(); await page.waitForSelector('#dlg[open] img');
    await page.click('#dlg [data-close]');
    await page.check('[name=proof]'); await page.click('#hs button.blue'); await page.waitForTimeout(400);
    assert.match(await page.textContent('#hRows'), /Aucune vente trouvée/);
  });

  await check('paiement en dollars : taux du jour demandé à la caisse, total en $ et FC, monnaie en FC, reçu « Payé en $ »', async () => {
    await page.goto(`${base}/agence/#vente`); await page.waitForSelector('#codeIn');
    await page.fill('#codeIn', '6001087340869'); await page.press('#codeIn', 'Enter'); await page.waitForSelector('#payDlg[open]');
    await page.click('#payMethod [data-v=usd]');
    assert.ok(await page.locator('#usdBox:not(.hidden)').count());
    assert.equal(await page.inputValue('#usdRate'), ''); // aucun taux encore enregistré : à taper
    assert.ok(await page.locator('#payGo').isDisabled());
    assert.match(await page.textContent('#payErr'), /taux du jour/);
    await page.fill('#usdRate', '2800');
    const m = async (sel) => (await page.textContent(sel)).replace(/[\u202f\u00a0]/g, ' ');
    assert.equal(await m('#usdTotal'), '0,90 $ · 2 500 FC'); // le total en $ ET en FC
    assert.equal(await page.textContent('#payRecLabel'), 'Montant apporté par le client ($)');
    await page.fill('#payReceived', '0.5'); assert.ok(await page.locator('#payGo').isDisabled());
    await page.fill('#payReceived', '1');
    assert.equal(await m('#payChange'), '300 FC'); assert.equal(await page.textContent('#payChangeLabel'), 'Monnaie à rendre (en FC)');
    await shot('pos-11-paiement-dollars');
    const r3 = await payAndReceipt();
    const recu = r3.text;
    for (const t of ['Payé en $', 'Taux : 1 $ = 2 800 FC', 'Apporté', '1,00 $ (2 800 FC)', 'Monnaie rendue (en FC)', '300 FC']) assert.ok(recu.includes(t), t);
    await shot('pos-14-recu-dollars');
    await page.click('#recuNew');
    // la fois suivante, le taux est déjà rempli (dernier taux)
    await page.fill('#codeIn', '6001087340869'); await page.press('#codeIn', 'Enter'); await page.waitForSelector('#payDlg[open]');
    await page.click('#payMethod [data-v=usd]'); assert.equal(await page.inputValue('#usdRate'), '2800');
    await page.click('#payDlg [data-cancel]');
    await page.goto(`${base}/admin/#ventes`); await page.waitForSelector('#hRows tr');
    assert.match((await page.textContent('#hRows')).replace(/[\u202f\u00a0]/g, ' '), /apporté 1,00 \$/);
  });

  await check('double toucher sur « Confirmer » : une seule vente, un seul reçu ; un envoi répété rend la même vente', async () => {
    await page.goto(`${base}/agence/#vente`); await page.waitForURL(/agency_id=/); await page.waitForSelector('.pos-scan', { state: 'visible' });
    const count0 = (await (await page.request.get(`${base}/api/admin/sales`)).json()).total;
    await page.fill('#codeIn', '6001087340869'); await page.press('#codeIn', 'Enter'); await page.waitForSelector('#payDlg[open]');
    await page.fill('#payReceived', '5000');
    await page.evaluate(() => { const b = document.querySelector('#payGo'); b.click(); b.click(); document.querySelector('#payForm').requestSubmit(); });
    await page.waitForSelector('#recuDlg[open]'); await page.waitForTimeout(800);
    assert.equal((await (await page.request.get(`${base}/api/admin/sales`)).json()).total, count0 + 1, 'une seule vente');
    const { db } = await import('../src/db.js');
    const last = db.prepare('SELECT id, client_key, agency_id FROM sales ORDER BY id DESC LIMIT 1').get();
    assert.ok(last.client_key);
    const pid = db.prepare("SELECT id FROM products WHERE barcode = '6001087340869'").get().id;
    const qty0 = db.prepare('SELECT qty FROM stock WHERE agency_id = ? AND product_id = ?').get(last.agency_id, pid).qty;
    const again = await page.request.post(`${base}/api/agency/sales?agency_id=${last.agency_id}`, { headers: { origin: base },
      data: { client_key: last.client_key, pay_method: 'cash', amount_received_fc: 5000, items: [{ product_id: pid, qty: 1 }] } });
    assert.equal(again.status(), 200); assert.equal((await again.json()).id, last.id);
    assert.equal((await (await page.request.get(`${base}/api/admin/sales`)).json()).total, count0 + 1);
    assert.equal(db.prepare('SELECT qty FROM stock WHERE agency_id = ? AND product_id = ?').get(last.agency_id, pid).qty, qty0, 'stock inchangé');
    await page.click('#recuNew');
  });

  await check('mode vendeur : la vente seulement, bouton « Mode administrateur » caché, badge cliquable, retour avec le code PIN', async () => {
    await page.goto(`${base}/admin/`); await page.waitForSelector('#sellerBtn:not([disabled])');
    await page.click('#sellerBtn');
    await page.waitForTimeout(600); if (await page.locator('#sellGo').count()) await page.click('#sellGo');
    await page.waitForURL(/\/agence\/.*#vente/); await page.waitForSelector('#sellerBadge:not(.hidden)');
    assert.ok(!(await page.locator('a[href="#envoi"]').isVisible()) && !(await page.locator('a[href="#caisse"]').isVisible()));
    await page.goto(`${base}/admin/#tarifs`); await page.waitForURL(/\/agence\//); // le back-office renvoie à la caisse
    await page.waitForSelector('#sellerBadge:not(.hidden)');
    assert.equal(await page.locator('#adminMode').isVisible(), false, 'bouton caché en Mode vendeur');
    assert.equal(await page.locator('#backOffice').isVisible(), false);
    const visibleNav = await page.$$eval('header nav a', (xs) => xs.filter((x) => x.offsetParent).map((x) => x.textContent.trim()));
    assert.deepEqual(visibleNav, ['Vente', 'Déconnexion']); // Déconnexion reste la sortie
    const badge = page.locator('#sellerBadge');
    assert.equal(await badge.getAttribute('title'), 'Revenir au back-office');
    assert.equal(await badge.getAttribute('role'), 'button');
    assert.equal(await badge.evaluate((b) => getComputedStyle(b).cursor), 'pointer');
    await badge.click(); await page.waitForSelector('#pinDlg[open]');
    assert.equal(await page.locator('#ownerDlg[open]').count(), 0, 'propriétaire : fenêtre PIN');
    await page.fill('#pinForm [name=pin]', '1111'); await page.click('#pinForm button.primary');
    await page.waitForTimeout(400); assert.match(await page.url(), /\/agence\//); // PIN faux : refusé, on reste
    assert.match(await page.textContent('body'), /Code PIN incorrect/);
    await page.fill('#pinForm [name=pin]', '2468'); await page.click('#pinForm button.primary');
    await page.waitForURL(/\/admin\//);
  });

  await check('historique et rapports dans le back-office', async () => {
    await page.click('[data-go=ventes]'); await page.waitForSelector('#hRows tr');
    assert.match(await page.textContent('#hRows'), /#000001/);
    await page.click('[data-go=rapports]'); await page.waitForSelector('.bars');
    const t = (await page.textContent('#rOut')).replace(/[  ]/g, ' ');
    assert.match(t, /Bénéfice brut/); assert.match(t, /Bénéfice brut\s*4 000 FC/); // (4 000 après 20 % + 2 500 M-Pesa + 2 500 en $ + 2 500 double toucher) − 5 × 1 500
    // Par produit : trié par recettes, bénéfice = recettes − coût
    const rows = await page.$$eval('#byProduct tr', (trs) => trs.map((tr) => [...tr.cells].map((c) => c.textContent.replace(/[\u202f\u00a0]/g, ' ').trim())));
    assert.ok(rows.length >= 1);
    assert.deepEqual(rows[0], ['Biscuits crackers', '5', '11 500 FC', '7 500 FC', '4 000 FC', '7']);
    const n = (t) => Number(t.replace(/\D/g, ''));
    for (let i = 1; i < rows.length; i++) assert.ok(n(rows[i - 1][2]) >= n(rows[i][2]));
    await page.click('#rp [data-v=week]'); await page.waitForFunction(() => /sur 7 jours/.test(document.querySelector('#rOut').textContent));
    assert.ok(await page.locator('#byProduct').count());
    await page.click('#rp [data-v=today]'); await page.waitForTimeout(300);
    await page.locator('#byProduct').scrollIntoViewIfNeeded();
    await shot('pos-7-rapports');
  });
  await check('téléphone (390 px) : page Vente en une colonne, rien de coupé ni superposé ; vente complète ; ordinateur inchangé', async () => {
    // ordinateur : deux colonnes, scanner à gauche, panier à droite
    await page.goto(`${base}/agence/#vente`); await page.waitForURL(/agency_id=/); await page.waitForSelector('.pos-scan', { state: 'visible' });
    const box = async (p, sel) => { const r = await p.locator(sel).first().boundingBox(); if (!r) throw new Error('invisible : ' + sel); return r; };
    let scan = await box(page, '.pos-scan'), cart = await box(page, '.pos-cart');
    assert.ok(cart.x > scan.x + scan.width - 1 && Math.abs(cart.y - scan.y) < 2, 'ordinateur : panier à droite');
    // téléphone
    const phone = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, storageState: await ctx.storageState() });
    const m = await phone.newPage();
    const errs = []; m.on('pageerror', (e) => errs.push(e.message)); m.on('dialog', (d) => d.accept());
    await m.route(/basemaps\.cartocdn\.com|fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 204 }));
    await m.goto(`${base}/agence/#vente`); await m.waitForURL(/agency_id=/); await m.waitForSelector('.pos-scan', { state: 'visible' });
    await m.waitForSelector('#catalog .prod');
    const overflowX = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflowX <= 0, `débordement horizontal : ${overflowX}px`);
    scan = await box(m, '.pos-scan'); cart = await box(m, '.pos-cart'); const cat = await box(m, '#catalog');
    assert.ok(scan.y + scan.height <= cart.y + 1 && cart.y + cart.height <= cat.y + 1, 'scanner, puis panier, puis produits');
    for (const sel of ['#scanBtn', '#codeIn', '#codeForm button', '#search', '.pos-cart', '#checkout', '#clearCart']) {
      const r = await box(m, sel); assert.ok(r.x >= 0 && r.x + r.width <= 390 + 0.5, `${sel} coupé (${r.x}, ${r.width})`);
    }
    // aucun texte ne déborde de son bouton / champ
    const clipped = await m.evaluate(() => [...document.querySelectorAll('[data-panel=vente] button, [data-panel=vente] input, .prod span, .prod strong, header nav a')]
      .filter((e) => e.offsetParent && e.scrollWidth > e.clientWidth + 1 && !['INPUT'].includes(e.tagName)).map((e) => e.textContent.trim().slice(0, 30)));
    assert.deepEqual(clipped, []);
    // le menu du haut reste dans l'écran
    const nav = await m.$$eval('header nav a:not(.hidden)', (as) => as.map((a) => { const r = a.getBoundingClientRect(); return [r.left, r.right]; }));
    assert.ok(nav.every(([l, r]) => l >= 0 && r <= 390.5), 'menu lisible');
    await m.screenshot({ path: process.env.SHOTS ? path.join(process.env.SHOTS, 'pos-12-telephone-vente.png') : '/dev/null', fullPage: false }).catch(() => {});
    // vente complète au toucher, encaissée en espèces FC
    await m.locator('#catalog .prod:not([disabled])').first().tap();
    await m.tap('#checkout'); await m.waitForSelector('#payDlg[open]');
    const dlgBox = await box(m, '#payDlg');
    assert.ok(dlgBox.x >= 0 && dlgBox.width <= 390.5, 'encaissement en pleine largeur');
    for (const sel of ['#payMethod', '#payReceived', '#payGo', '#payMore', '#payLines [data-net]']) {
      const r = await box(m, sel); assert.ok(r.x >= 0 && r.x + r.width <= 390.5, `${sel} coupé`);
    }
    const nameBox = await box(m, '#payLines .cartline > span:not(.thumb)');
    assert.ok(nameBox.width > 150, `nom de l'article lisible (${nameBox.width}px)`);
    await m.click('#payMethod [data-v=usd]'); const pr = await box(m, '#usdRate'); assert.ok(pr.x + pr.width <= 390.5);
    await m.click('#payMethod [data-v=cash]');
    await m.fill('#payReceived', '100000');
    await m.locator('#payLines').scrollIntoViewIfNeeded();
    await m.screenshot({ path: process.env.SHOTS ? path.join(process.env.SHOTS, 'pos-13-telephone-encaissement.png') : '/dev/null' }).catch(() => {});
    await m.tap('#payGo'); await m.waitForSelector('#recuDlg[open]');
    const fr = m.frameLocator('#recuFrame'); await fr.locator('.receipt').waitFor();
    assert.match(await fr.locator('body').textContent(), /Merci de votre achat/);
    assert.equal(phone.pages().length, 1, 'aucun nouvel onglet sur le téléphone');
    const rb = await m.locator('#recuDlg').boundingBox(); assert.ok(rb.x >= 0 && rb.x + rb.width <= 390.5, 'reçu dans l’écran');
    await m.screenshot({ path: process.env.SHOTS ? path.join(process.env.SHOTS, 'pos-15-telephone-recu.png') : '/dev/null' }).catch(() => {});
    assert.deepEqual(errs, []);
    await phone.close();
  });

  await check('paiement mixte ($ + FC) : taux, « Il manque X FC », monnaie en FC, reçu « Payé en mixte »', async () => {
    await page.goto(`${base}/agence/#vente`); await page.waitForURL(/agency_id=/); await page.waitForSelector('.pos-scan', { state: 'visible' });
    await page.fill('#codeIn', '6001087340869'); await page.press('#codeIn', 'Enter'); await page.waitForSelector('#payDlg[open]');
    await page.click('#payMethod [data-v=mix]');
    assert.ok(await page.locator('#mixBox:not(.hidden)').count()); assert.ok(await page.locator('#payRecWrap.hidden').count());
    assert.equal(await page.inputValue('#usdRate'), '2800'); // dernier taux
    const m = async (sel) => (await page.textContent(sel)).replace(/[\u202f\u00a0]/g, ' ');
    await page.fill('#mixUsd', '0.5'); await page.fill('#mixFc', '500');
    assert.ok(await page.locator('#payGo').isDisabled()); assert.equal(await m('#payErr'), 'Il manque 600 FC');
    await page.fill('#usdRate', ''); assert.match(await m('#payErr'), /taux du jour/); assert.ok(await page.locator('#payGo').isDisabled());
    await page.fill('#usdRate', '2800');
    await page.fill('#mixUsd', '0.5'); await page.fill('#mixFc', '2000');
    assert.equal(await m('#mixSum'), '0,50 $ (1 400 FC) + 2 000 FC = 3 400 FC'); assert.equal(await m('#payChange'), '900 FC');
    assert.equal(await m('#usdTotal'), '0,90 $ · 2 500 FC'); assert.equal(await page.textContent('#payChangeLabel'), 'Monnaie à rendre (en FC)');
    assert.ok(await page.locator('#momoBox.hidden').count(), 'pas de photo ni de téléphone pour le mixte');
    await shot('pos-16-paiement-mixte');
    const r = await payAndReceipt();
    for (const t of ['Payé en mixte', 'Taux : 1 $ = 2 800 FC', 'Apporté', '0,50 $ (1 400 FC) + 2 000 FC', 'Monnaie rendue (en FC)', '900 FC']) assert.ok(r.text.includes(t), t);
    await shot('pos-17-recu-mixte');
    await page.click('#recuNew');
  });

  await check('Rapports et tableau de bord : par moyen de paiement, « dont payé en $ » ; taux du jour dans Tarifs et réglages', async () => {
    await page.goto(`${base}/admin/#rapports`); await page.waitForSelector('#byMethod tr');
    const rows = await page.$$eval('#byMethod tr', (trs) => trs.map((tr) => [...tr.cells].map((c) => c.textContent.replace(/[\u202f\u00a0]/g, ' ').trim())));
    assert.deepEqual(rows.map((x) => x[0]), ['Espèces', 'M-Pesa', 'Orange Money', 'Airtel Money', 'Carte bancaire', 'Dollars', 'Mixte']);
    assert.deepEqual(rows.find((x) => x[0] === 'Mixte'), ['Mixte', '1', '2 500 FC']);
    assert.deepEqual(rows.find((x) => x[0] === 'Orange Money'), ['Orange Money', '0', '0 FC']);
    const t = (await page.textContent('#rOut')).replace(/[\u202f\u00a0]/g, ' ');
    assert.match(t, /dont payé en \$\s*1,50 \$ \(4 200 FC\)/); // 1 $ (vente en $) + 0,50 $ (mixte), au taux 2 800
    await page.locator('#byMethod').scrollIntoViewIfNeeded(); await shot('pos-18-rapports-moyens');
    await page.click('[data-go=dashboard]'); await page.waitForSelector('#dashMethods');
    assert.match((await page.textContent('#dashMethods')).replace(/[\u202f\u00a0]/g, ' '), /Mixte · 1 · 2 500 FC/);
    await page.click('[data-go=tarifs]'); await page.waitForSelector('#usdRateSetting');
    assert.equal(await page.inputValue('#usdRateSetting'), '2800');
    await page.fill('#usdRateSetting', '2900'); await page.click('#f button.primary'); await page.waitForTimeout(500);
    await page.goto(`${base}/agence/#vente`); await page.waitForURL(/agency_id=/); await page.waitForSelector('.pos-scan', { state: 'visible' });
    await page.fill('#codeIn', '6001087340869'); await page.press('#codeIn', 'Enter'); await page.waitForSelector('#payDlg[open]');
    await page.click('#payMethod [data-v=usd]'); assert.equal(await page.inputValue('#usdRate'), '2900');
    await page.click('#payDlg [data-cancel]');
  });

  assert.deepEqual(errors, []);
  console.log(`Caisse (navigateur) : ${passed} contrôles réussis dans Chrome.`);
} catch (e) {
  console.error('\nÉCHEC :', e.message);
  process.exitCode = 1;
} finally {
  await b.close(); server.close(); off.close(); fs.rmSync(dir, { recursive: true, force: true });
}
