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
  const ag = (await req('POST', '/api/admin/agencies', { name: 'fenix mot ngafula', kind: 'agence' })).data.id;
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

  await check('manager : menu limité (Produits et stock, Livreurs et vendeurs, Commerçants, Administrative, Caisse d’agence)', async () => {
    await login('0840000001', 'jean1234');
    await page.waitForSelector('#pList');
    const visible = await page.$$eval('.sidebar button:not(.hidden), .sidebar a:not(.hidden)', (xs) => xs.filter((x) => x.offsetParent).map((x) => x.textContent.trim()));
    seen.push(`menu du manager : ${visible.join(' · ')}`);
    assert.deepEqual(visible, ['Livreurs et vendeurs', 'Commerçants', 'Produits et stock', 'Administrative', 'Caisse d’agence', 'Déconnexion']);
    assert.match(await page.textContent('#who'), /Manager · Jean/);
    await shot('mgr-1-menu');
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
  await check('caisse (manager) : « Mode administrateur » visible, clic → « Accès réservé au propriétaire », PIN seul refusé', async () => {
    assert.ok(await page.locator('#adminMode').isVisible());
    await page.click('#adminMode'); await page.waitForSelector('#ownerDlg[open]');
    assert.equal(await page.locator('#pinDlg[open]').count(), 0, 'pas la fenêtre PIN seule');
    assert.equal(nb(await page.textContent('#ownerErr')), 'Accès réservé au propriétaire');
    await page.fill('#ownerForm [name=phone]', '0840000001'); await page.fill('#ownerForm [name=password]', 'jean1234'); await page.fill('#ownerForm [name=pin]', '2468');
    await page.click('#ownerForm button.primary'); await page.waitForTimeout(500);
    assert.equal(nb(await page.textContent('#ownerErr')), 'Accès réservé au propriétaire');
    assert.match(page.url(), /\/agence\//);
    seen.push(`Mode administrateur (Jean, son mot de passe + PIN) : « ${nb(await page.textContent('#ownerErr'))} »`);
    await shot('mgr-3-mode-admin-refuse');
  });
  await check('propriétaire depuis le compte de Jean : « Retour au mode administrateur » avec son mot de passe + PIN → back office complet', async () => {
    await page.fill('#ownerForm [name=phone]', '0800000000'); await page.fill('#ownerForm [name=password]', 'admin123'); await page.fill('#ownerForm [name=pin]', '2468');
    await page.click('#ownerForm button.primary');
    await page.waitForURL(/\/admin\//); await page.waitForSelector('#app:not(.hidden)');
    await page.waitForFunction(() => /Propriétaire/.test(document.querySelector('#who').textContent));
    assert.ok(await page.locator('[data-go=tarifs]').isVisible()); assert.ok(await page.locator('[data-go=journal]').isVisible());
    seen.push(`après le retour : ${nb(await page.textContent('#who'))}`);
  });
  await check('Journal (propriétaire) : création du produit, stock, vente de Jean avec l’heure ; filtres ; bouton Imprimer', async () => {
    await page.click('[data-go=journal]'); await page.waitForSelector('#jTable');
    const t = nb(await page.textContent('#jTable'));
    for (const s of ['Produit : création', 'Savon liquide', 'Stock : réception', 'Stock initial : 0 → 20 (+20)', 'Vente', '2 × Savon liquide', '9 950 FC', 'Stock : vente', '20 → 18', 'Jean', 'Manager', 'Connexion', 'Retour au mode administrateur'])
      assert.ok(t.includes(s), s);
    assert.ok(await page.locator('#jPrint').isVisible()); assert.equal(nb(await page.textContent('#jPrint')), 'Imprimer');
    await page.selectOption('#jF [name=action]', 'vente'); await page.click('#jF button.blue'); await page.waitForTimeout(300);
    const rows = await page.locator('#jTable tbody tr').count();
    assert.equal(rows, 1); assert.match(nb(await page.textContent('#jTable tbody')), /Jean/);
    seen.push(`journal filtré « Vente » : ${rows} ligne — ${nb(await page.textContent('#jTable tbody tr')).slice(0, 110)}`);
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
