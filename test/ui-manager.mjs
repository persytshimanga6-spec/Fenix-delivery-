// Rôle manager dans un vrai navigateur (Chrome) : menu du back office, « Administrative » refusée (403),
// fiche produit avec « Remise % », caisse sans champ %, « Mode administrateur » refusé, retour du propriétaire, Journal.
// Ignoré proprement si Chrome ou playwright-core ne sont pas installés.  Variables : PLAYWRIGHT, CHROME, SHOTS.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const pw = await import(process.env.PLAYWRIGHT || 'playwright-core').catch(() => null);
const chrome = [process.env.CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => p && fs.existsSync(p));
if (!pw || !chrome) { console.log('Manager : test navigateur ignoré (Chrome / playwright-core absents).'); process.exit(0); }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenix-uimgr-'));
Object.assign(process.env, { DATA_DIR: dir, NO_LISTEN: '1', SEED_DEMO: '1', NODE_ENV: 'test', ADMIN_PHONE: '0800000000', ADMIN_PASSWORD: 'admin123' });
const { app } = await import('../src/server.js');
const server = app.listen(0);
const base = `http://localhost:${server.address().port}`;
let passed = 0;
const seen = [];
const check = async (name, fn) => { await fn(); passed++; console.log(`  ✓ ${name}`); };
const b = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
const nb = (s) => String(s).replace(/[  ]/g, ' ').replace(/\s+/g, ' ').trim();
try {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('dialog', (d) => d.accept());
  await page.route(/basemaps\.cartocdn\.com|fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 204 }));
  const shot = (n) => process.env.SHOTS && page.screenshot({ path: path.join(process.env.SHOTS, `${n}.png`), fullPage: false });
  const login = async (phone, password) => {
    await page.goto(`${base}/admin/`); await page.waitForSelector('#login form');
    await page.fill('#login [name=phone]', phone); await page.fill('#login [name=password]', password); await page.click('#login button');
    await page.waitForSelector('#app:not(.hidden)');
  };
  const req = (method, url, body) => page.evaluate(async ([m, u, bd]) => {
    const r = await fetch(u, { method: m, headers: bd ? { 'content-type': 'application/json' } : {}, body: bd ? JSON.stringify(bd) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  }, [method, url, body]);

  // Le propriétaire prépare : PIN, agence « fenix mot ngafula », manager Jean.
  await login('0800000000', 'admin123');
  assert.equal((await req('PUT', '/api/admin/seller-pin', { pin: '2468' })).status, 200);
  const ag = (await req('POST', '/api/admin/agencies', { name: 'fenix mot ngafula', kind: 'agence', address: 'Av. de l’Université 45, Mont-Ngafula', email: 'ngafula@fenix.cd', phone: '+243 812 345 678' })).data.id;
  await check('propriétaire : coordonnées de l’agence affichées sur la page Agences (adresse, e-mail, téléphone)', async () => {
    await page.click('[data-go=agences]'); await page.waitForSelector('#agTable');
    for (const n of ['address', 'email', 'phone']) assert.equal(await page.locator(`#add [name=${n}]`).count(), 1, n);
    const row = nb(await page.locator(`#agTable tr[data-ag="${ag}"]`).textContent());
    for (const t of ['Adresse : Av. de l’Université 45, Mont-Ngafula', 'E-mail : ngafula@fenix.cd', 'Téléphone : +243 812 345 678']) assert.ok(row.includes(t), t);
    seen.push(`page Agences (propriétaire) : « ${row.slice(0, 140)} »`);
  });
  await check('propriétaire : « Manager » dans « Ajouter un membre », bouton Journal dans le menu', async () => {
    await page.click('[data-go=equipe]'); await page.waitForSelector('#addRole');
    const roles = await page.$$eval('#addRole option', (os) => os.map((o) => o.textContent));
    assert.ok(roles.includes('Manager (gérant d’agence)'), roles.join());
    await page.selectOption('#addRole', 'manager');
    await page.fill('#add [name=phone]', '0840000001'); await page.fill('#add [name=password]', 'jean1234'); await page.fill('#add [name=name]', 'Jean');
    await page.selectOption('#add [name=agency_id]', String(ag));
    await page.click('#add button.primary'); await page.waitForSelector('text=Compte créé');
    assert.ok(await page.locator('[data-go=journal]').isVisible());
    assert.ok(!(await page.locator('[data-go=administrative]').isVisible()));
  });
  await page.evaluate(() => fetch('/api/logout', { method: 'POST' }));

  await check('manager : menu limité (Produits et stock, Livreurs et vendeurs, Commerçants, Messages, Administrative, Caisse d’agence)', async () => {
    await login('0840000001', 'jean1234');
    await page.waitForSelector('#myAgency');
    const visible = await page.$$eval('.sidebar button:not(.hidden), .sidebar a:not(.hidden)', (xs) => xs.filter((x) => x.offsetParent).map((x) => x.innerText.trim()));
    seen.push(`menu du manager : ${visible.join(' · ')}`);
    assert.deepEqual(visible, ['Mon agence', 'Livreurs et vendeurs', 'Commerçants', 'Produits et stock', 'Messages', 'Administrative', 'Caisse d’agence', 'Déconnexion']);
    assert.match(await page.textContent('#who'), /Manager · Jean/);
    await shot('mgr-1-menu');
  });
  await check('manager : « Mon agence » affiche ses coordonnées ; il met à jour l’adresse → accepté', async () => {
    assert.match(nb(await page.textContent('#myContact')), /E-mail : ngafula@fenix\.cd/);
    await page.click('#myAgency [data-agedit]'); await page.waitForSelector('#agF');
    assert.equal(await page.locator('#agF [name=name]').count(), 0, 'pas de nom pour le manager');
    await page.fill('#agF [name=address]', 'Av. Kimwenza 12, Q. Kindele, Mont-Ngafula'); await page.click('#agF button.primary');
    await page.waitForSelector('text=Coordonnées de l’agence enregistrées');
    await page.waitForFunction(() => document.querySelector('#myContact').textContent.includes('Kimwenza 12'));
    seen.push(`Mon agence (Jean) : « ${nb(await page.textContent('#myContact'))} »`);
    await shot('mgr-7-mon-agence');
  });
  await check('manager : « Administrative » visible, l’ouvrir → « Accès refusé (403) » ; #tarifs dans l’adresse → refusé aussi', async () => {
    await page.click('[data-go=administrative]'); await page.waitForSelector('#adm403');
    const t = nb(await page.textContent('#adm403'));
    assert.match(t, /Accès refusé \(403\)/); assert.match(t, /réservé au propriétaire/);
    seen.push(`Administrative (manager) : « ${t.slice(0, 70)}… »`);
    await page.goto(`${base}/admin/#tarifs`); await page.waitForSelector('#adm403');
    await page.goto(`${base}/admin/#journal`); await page.waitForSelector('#adm403');
    await shot('mgr-2-administrative-403');
  });
  await check('manager : fiche produit avec « Remise % » (0,5), Savon liquide 5 000 FC + 20 en stock', async () => {
    await page.click('[data-go=articles]'); await page.waitForSelector('#newProd');
    await page.click('#newProd'); await page.waitForSelector('#pf');
    assert.equal(await page.locator('#pf [name=agency_id]').count(), 0, 'pas de choix d’agence pour le manager');
    await page.fill('#pfName', 'Savon liquide'); await page.fill('#pf [name=category]', 'Fournitures');
    await page.fill('#pf [name=price_fc]', '5000'); await page.fill('#pf [name=initial_qty]', '20'); await page.fill('#pfPct', '0,5');
    await page.click('#pf button.primary'); await page.waitForSelector('text=Produit enregistré');
    await page.waitForSelector('#pList [data-edit]');
    const row = nb(await page.locator('table tr', { hasText: 'Savon liquide' }).textContent());
    assert.match(row, /0,5 %/); assert.match(row, /20/);
    seen.push(`stock du manager : « ${row} »`);
  });
  await check('caisse (manager) : remise 0,5 % appliquée toute seule, pas de champ % ; 2 savons → 9 950 FC', async () => {
    await page.click('#openPos'); await page.waitForSelector('#catalog .prod');
    await page.locator('#catalog .prod', { hasText: 'Savon liquide' }).click();
    await page.locator('#catalog .prod', { hasText: 'Savon liquide' }).click();
    await page.click('#checkout'); await page.waitForSelector('#payDlg[open]');
    assert.equal(await page.locator('#payLines input').count(), 0);
    assert.equal(nb(await page.textContent('#paySub')), '10 000 FC');
    assert.equal(nb(await page.textContent('#payDiscTotal')), '− 50 FC');
    assert.equal(nb(await page.textContent('#payTotal')), '9 950 FC');
    assert.match(nb(await page.textContent('#payLines [data-disc]')), /Remise 0,5 % : − 50 FC/);
    await page.fill('#payReceived', '10000');
    await page.click('#payGo'); await page.waitForSelector('#recuDlg[open]');
    const f = page.frameLocator('#recuFrame'); await f.locator('.receipt').waitFor();
    const r = nb(await f.locator('body').textContent());
    assert.ok(r.includes('Remise 0,5 %') && r.includes('9 950 FC'), 'reçu');
    seen.push(`caisse : sous-total 10 000 FC, remise − 50 FC, total 9 950 FC ; reçu « Remise 0,5 % »`);
    await page.click('#recuNew');
  });
  await page.goto(`${base}/admin/#articles`); await page.waitForSelector('#app:not(.hidden)');
  await check('manager : change le prix de « Carton moyen » (article commun) dans SON agence → alerte en haut + message automatique', async () => {
    await page.click('[data-go=articles]'); await page.waitForSelector('#stockTable');
    const row = page.locator('#stockTable tr', { hasText: 'Carton moyen' });
    const inp = row.locator('[data-price]');
    assert.equal(await inp.inputValue(), '2500');
    await inp.fill('2700'); await inp.press('Tab');
    await page.waitForSelector('[data-price-alert]');
    const al = nb(await page.textContent('#topAlerts'));
    assert.match(al, /Prix différent : Carton moyen — fenix mot ngafula \(Jean\) 2 700 FC au lieu de 2 500 FC · Agence : Av\. Kimwenza 12, Q\. Kindele, Mont-Ngafula · ngafula@fenix\.cd · \+243 812 345 678/);
    seen.push(`alerte dans le back office de Jean : « ${al} »`);
    await page.waitForFunction(() => document.querySelector('#msgBadge').textContent === '1');
    await page.click('[data-go=messages]'); await page.waitForSelector('#msgList [data-msg]');
    assert.match(nb(await page.textContent('#msgList')), /Message automatique.*Prix différent : Carton moyen/);
    await page.fill('#msgIn', 'Prix du carton moyen changé après la réunion.'); await page.click('#msgF button');
    await page.waitForSelector('text=Prix du carton moyen changé après la réunion.');
    await shot('mgr-5-chat-manager');
    await page.goto(`${base}/agence/#vente`); await page.waitForSelector('#catalog .prod');
    assert.match(nb(await page.locator('#catalog .prod', { hasText: 'Carton moyen' }).textContent()), /2 700 FC/);
  });
  await check('caisse (manager) : « Mode administrateur » caché, « Back office » visible', async () => {
    assert.equal(await page.locator('#adminMode').isVisible(), false, 'manager : pas de Mode administrateur');
    assert.equal(await page.locator('#backOffice').isVisible(), true, 'manager : Back office');
    const nav = await page.$$eval('header nav a, header nav button', (xs) => xs.filter((x) => x.offsetParent).map((x) => x.innerText.trim()).filter(Boolean));
    seen.push(`menu du manager sur la Caisse : ${nav.join(' · ')}`);
    assert.deepEqual(nav, ['Vente', 'Nouvel envoi', 'Paiements', 'Retrait', 'Réception', 'Boîtes postales', 'Caisse', 'Déconnexion', 'Back office']);
    await shot('mgr-3-caisse-manager');
  });
  await check('caisse : « Mode administrateur » caché pour le vendeur et le manager, caché pour le propriétaire hors Mode vendeur ; en Mode vendeur le badge ramène au back-office', async () => {
    assert.equal(await page.locator('#adminMode').isVisible(), false, 'manager');
    assert.equal(await page.locator('#backOffice').isVisible(), true, 'manager : Back office');
    const open2 = async (phone, password, seller) => {
      const c2 = await b.newContext(); const p2 = await c2.newPage();
      await p2.route(/basemaps\.cartocdn\.com|fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 204 }));
      if (seller) await p2.addInitScript(() => { try { localStorage.setItem('fx_seller_mode', '1'); } catch { /* rien */ } });
      await p2.request.post(`${base}/api/login`, { data: { phone, password } });
      await p2.goto(`${base}/agence/#vente`); await p2.waitForSelector('#catalog .prod');
      return { c2, p2 };
    };
    // Vendeur (agent) : ni « Mode administrateur » ni « Back office », il vend normalement.
    const v = await open2('0830000001', 'demo123');
    assert.equal(await v.p2.locator('#adminMode').isVisible(), false, 'vendeur');
    assert.equal(await v.p2.locator('#backOffice').isVisible(), false, 'vendeur : Back office');
    const nav = await v.p2.$$eval('header nav a, header nav button', (xs) => xs.filter((x) => x.offsetParent).map((x) => x.innerText.trim()).filter(Boolean));
    seen.push(`menu du vendeur : ${nav.join(' · ')}`);
    await v.p2.locator('#catalog .prod').first().click();
    await v.p2.click('#checkout'); await v.p2.waitForSelector('#payDlg[open]');
    await v.p2.fill('#payReceived', '100000'); await v.p2.click('#payGo'); await v.p2.waitForSelector('#recuDlg[open]');
    await v.c2.close();
    // Vendeur avec « Mode vendeur » actif sur l'appareil : ni bouton, ni badge, jamais la fenêtre « Retour au mode administrateur ».
    const vs = await open2('0830000001', 'demo123', true);
    assert.equal(await vs.p2.locator('#adminMode').isVisible(), false, 'vendeur en Mode vendeur');
    assert.equal(await vs.p2.locator('#sellerBadge').isVisible(), false, 'vendeur : pas de badge');
    await vs.p2.locator('#sellerBadge').dispatchEvent('click'); // clic là où le badge était
    await vs.p2.locator('#sellerBadge').dispatchEvent('keydown', { key: 'Enter' });
    await vs.p2.waitForTimeout(300);
    assert.equal(await vs.p2.locator('#ownerDlg[open], #pinDlg[open]').count(), 0, 'aucune fenêtre pour le vendeur');
    const vnav = await vs.p2.$$eval('header nav a', (xs) => xs.filter((x) => x.offsetParent).map((x) => x.innerText.trim()));
    assert.deepEqual(vnav, ['Vente', 'Déconnexion']);
    seen.push(`vendeur en Mode vendeur : ${vnav.join(' · ')} (pas de badge, pas de fenêtre)`);
    await vs.p2.locator('#catalog .prod').first().click(); await vs.p2.click('#checkout'); await vs.p2.waitForSelector('#payDlg[open]');
    await vs.p2.fill('#payReceived', '100000'); await vs.p2.click('#payGo'); await vs.p2.waitForSelector('#recuDlg[open]');
    await vs.p2.click('#recuNew');
    // Paul se déconnecte ; le propriétaire se connecte sur ce navigateur → le badge apparaît pour lui, PIN → back-office.
    await vs.p2.click('#out'); await vs.p2.waitForTimeout(300);
    await vs.p2.request.post(`${base}/api/login`, { data: { phone: '0800000000', password: 'admin123' } });
    await vs.p2.reload(); await vs.p2.waitForSelector('#sellerBadge:not(.hidden)');
    await vs.p2.click('#sellerBadge'); await vs.p2.waitForSelector('#pinDlg[open]');
    await vs.p2.fill('#pinForm [name=pin]', '2468'); await vs.p2.click('#pinForm button.primary'); await vs.p2.waitForURL(/\/admin\//);
    await vs.c2.close();
    // Propriétaire hors Mode vendeur : caché ; en Mode vendeur : visible (fenêtre PIN, inchangé).
    const o = await open2('0800000000', 'admin123');
    assert.equal(await o.p2.locator('#adminMode').isVisible(), false, 'propriétaire hors Mode vendeur');
    assert.equal(await o.p2.locator('#backOffice').isVisible(), false, 'propriétaire : Back office'); await o.c2.close();
    // Mode vendeur (écran du vendeur) : bouton caché pour tous ; le badge ouvre le PIN (propriétaire) ou les identifiants du propriétaire (manager).
    const os = await open2('0800000000', 'admin123', true);
    assert.equal(await os.p2.locator('#adminMode').isVisible(), false, 'propriétaire en Mode vendeur');
    assert.ok(await os.p2.locator('#out').isVisible(), 'Déconnexion visible en Mode vendeur');
    await os.p2.click('#sellerBadge'); await os.p2.waitForSelector('#pinDlg[open]'); await os.c2.close();
    const ms = await open2('0840000001', 'jean1234', true);
    assert.ok(await ms.p2.locator('#sellerBadge').isVisible(), 'manager : badge');
    assert.equal(await ms.p2.locator('#adminMode').isVisible(), false, 'manager en Mode vendeur');
    assert.equal(await ms.p2.locator('#backOffice').isVisible(), false, 'manager en Mode vendeur : Back office');
    await ms.p2.click('#sellerBadge'); await ms.p2.waitForSelector('#ownerDlg[open]');
    assert.equal(await ms.p2.locator('#pinDlg[open]').count(), 0, 'pas la fenêtre PIN seule');
    // Jean avec ses propres identifiants + PIN : refusé.
    await ms.p2.fill('#ownerForm [name=phone]', '0840000001'); await ms.p2.fill('#ownerForm [name=password]', 'jean1234'); await ms.p2.fill('#ownerForm [name=pin]', '2468');
    await ms.p2.click('#ownerForm button.primary'); await ms.p2.waitForTimeout(500);
    assert.equal(nb(await ms.p2.textContent('#ownerErr')), 'Accès réservé au propriétaire'); assert.match(ms.p2.url(), /\/agence\//);
    await ms.p2.fill('#ownerForm [name=phone]', '0800000000'); await ms.p2.fill('#ownerForm [name=password]', 'admin123'); await ms.p2.fill('#ownerForm [name=pin]', '2468');
    await ms.p2.click('#ownerForm button.primary'); await ms.p2.waitForURL(/\/admin\//); await ms.c2.close();
    seen.push('Mode administrateur : vendeur caché · manager caché (Back office visible) · propriétaire caché ; en Mode vendeur : caché, badge → PIN (propriétaire) ou identifiants du propriétaire (manager, les siens refusés)');
  });
  await check('propriétaire : se déconnecte du compte de Jean et se connecte avec son propre compte → back office complet', async () => {
    await page.click('#out'); await page.waitForTimeout(300);
    await login('0800000000', 'admin123');
    await page.waitForFunction(() => /Propriétaire/.test(document.querySelector('#who').textContent));
    assert.ok(await page.locator('[data-go=tarifs]').isVisible()); assert.ok(await page.locator('[data-go=journal]').isVisible());
    seen.push(`après le retour : ${nb(await page.textContent('#who'))}`);
  });
  await check('propriétaire : prix par agence, écart surligné, notification, conversation avec Jean', async () => {
    await page.click('[data-go=articles]'); await page.waitForSelector('#stockTable');
    const row = page.locator('#stockTable tr', { hasText: 'Carton moyen' });
    assert.ok(await row.locator('[data-gap]').isVisible(), 'badge « Prix différent »');
    const off = row.locator('td.price-off');
    assert.equal(await off.count(), 1); assert.equal(await off.locator('[data-aprice]').inputValue(), '2700');
    seen.push(`propriétaire, ligne Carton moyen : « ${nb(await row.textContent())} »`);
    await row.scrollIntoViewIfNeeded();
    await shot('mgr-6-prix-par-agence');
    assert.equal(nb(await page.textContent('#alertBadge')), '1');
    await page.click('[data-go=sms]'); await page.waitForSelector('#priceAlerts');
    const n = nb(await page.textContent('#priceAlerts'));
    assert.match(n, /Prix différent : Carton moyen — fenix mot ngafula \(Jean\) 2 700 FC au lieu de 2 500 FC · Agence : Av\. Kimwenza 12.*\+243 812 345 678/);
    seen.push(`Notifications du propriétaire : « ${n} »`);
    await page.click('[data-go=messages]'); await page.waitForSelector('#msgList');
    assert.match(nb(await page.textContent('#msgList')), /Prix du carton moyen changé après la réunion\./);
    await page.fill('#msgIn', 'Merci Jean, on garde 2 700 FC chez toi.'); await page.click('#msgF button');
    await page.waitForSelector('text=Merci Jean, on garde 2 700 FC chez toi.');
    // le propriétaire aligne toutes les agences : plus d'écart
    await page.click('[data-go=articles]'); await page.waitForSelector('#stockTable');
    const all = page.locator('#stockTable tr', { hasText: 'Carton moyen' }).locator('[data-price]');
    await all.fill('2700'); await all.press('Tab');
    await page.waitForFunction(() => ![...document.querySelectorAll('#stockTable tr')].find((t) => t.textContent.includes('Carton moyen'))?.querySelector('[data-gap]'));
    await page.waitForFunction(() => document.querySelector('#alertBadge').classList.contains('hidden'));
  });
  await check('Journal (propriétaire) : création du produit, stock, vente de Jean avec l’heure ; filtres ; bouton Imprimer', async () => {
    await page.click('[data-go=journal]'); await page.waitForSelector('#jTable');
    const t = nb(await page.textContent('#jTable'));
    for (const s of ['Produit : création', 'Savon liquide', 'Stock : réception', 'Stock initial : 0 → 20 (+20)', 'Vente', '2 × Savon liquide', '9 950 FC', 'Stock : vente', '20 → 18', 'Jean', 'Manager', 'Connexion', 'Retour au mode administrateur'])
      assert.ok(t.includes(s), s);
    assert.ok(await page.locator('#jPrint').isVisible()); assert.equal(nb(await page.textContent('#jPrint')), 'Imprimer');
    await page.selectOption('#jF [name=action]', 'vente'); await page.click('#jF button.blue'); await page.waitForTimeout(300);
    const rows = await page.locator('#jTable tbody tr').count();
    assert.equal(rows, 3); assert.match(nb(await page.textContent('#jTable tbody')), /Jean/); // vente de Jean + 2 ventes du vendeur (tests du bouton et du Mode vendeur)
    seen.push(`journal filtré « Vente » : ${rows} lignes — ${nb(await page.textContent('#jTable tbody tr')).slice(0, 110)}`);
    await shot('mgr-4-journal');
  });

  assert.deepEqual(errors, []);
  console.log(`Manager (navigateur) : ${passed} contrôles réussis dans Chrome.`);
  console.log('Vu dans Chrome :'); for (const s of seen) console.log('  ' + s);
} catch (e) {
  console.error('\nÉCHEC :', e.message);
  process.exitCode = 1;
} finally {
  await b.close(); server.close(); fs.rmSync(dir, { recursive: true, force: true });
}
