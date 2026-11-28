// Test du formulaire de réservation avec les codes postaux, dans Chrome (ignoré sans Chrome / playwright-core).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const pw = await import(process.env.PLAYWRIGHT || 'playwright-core').catch(() => null);
const chrome = [process.env.CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => p && fs.existsSync(p));
if (!pw || !chrome) { console.log('Codes postaux : test navigateur ignoré (Chrome / playwright-core absents).'); process.exit(0); }
const here = path.dirname(fileURLToPath(import.meta.url));
const REAL = path.join(here, '..', 'src', 'data', 'fenix-postal-codes-rdc-seed.sql');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenix-uipostal-'));
Object.assign(process.env, { DATA_DIR: dir, NO_LISTEN: '1', SEED_DEMO: '1', NODE_ENV: 'test', ADMIN_PHONE: '0800000000', ADMIN_PASSWORD: 'admin123',
  POSTAL_SEED_FILE: fs.existsSync(REAL) ? REAL : path.join(here, 'fixtures', 'postal-mini.sql') });
const { app } = await import('../src/server.js');
const server = app.listen(0);
const base = `http://localhost:${server.address().port}`;
let passed = 0;
const check = async (name, fn) => { await fn(); passed++; console.log(`  ✓ ${name}`); };
const b = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
try {
  const page = await (await b.newContext({ viewport: { width: 1100, height: 1000 } })).newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.route(/basemaps\.cartocdn\.com|fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 204 }));
  const shot = (n) => process.env.SHOTS && page.screenshot({ path: path.join(process.env.SHOTS, `${n}.png`) });
  const sel = async (s, label) => { await page.waitForFunction(([s, l]) => [...document.querySelector(s).options].some((o) => o.textContent === l), [s, label]);
    await page.selectOption(s, { label }); };
  await page.goto(base + '/');
  await page.selectOption('#qFrom', 'Lemba'); await page.selectOption('#qTo', 'Selembao');
  await page.waitForSelector('#go2:not([disabled])'); await page.click('#go2');
  await page.waitForSelector('#postalBox:not(.hidden)');
  await check('Kinshasa par défaut : Kinshasa → Kinshasa → SELEMBAO (commune du devis) → CITE-VERTE → 1016020 tout seul', async () => {
    assert.equal(await page.$eval('#pProv', (e) => e.selectedOptions[0].textContent), 'Kinshasa');
    await page.waitForFunction(() => document.querySelector('#pCom').value === 'SELEMBAO');
    assert.equal(await page.$eval('#pVille', (e) => e.selectedOptions[0].textContent), 'Kinshasa');
    await sel('#pQuart', 'CITE-VERTE');
    assert.equal(await page.inputValue('#pCode'), '1016020');
    assert.equal(await page.getAttribute('#pCode', 'readonly'), '');
  });
  await check('hors Kinshasa : Haut-Katanga → Lubumbashi → ANNEXE → KALEBUKA → 7110100 (information)', async () => {
    await sel('#pProv', 'Haut-Katanga'); await sel('#pVille', 'Lubumbashi'); await sel('#pCom', 'ANNEXE'); await sel('#pQuart', 'KALEBUKA');
    assert.equal(await page.inputValue('#pCode'), '7110100');
    assert.match(await page.textContent('#pOut'), /hors Kinshasa/);
  });
  await check('changer Province, Ville ou Commune vide tout de suite Quartier et Code postal (même si le réseau est lent)', async () => {
    const empty = async (why) => {
      assert.equal(await page.inputValue('#pCode'), '', `code encore affiché après ${why}`);
      assert.equal(await page.$eval('#pQuart', (e) => e.options.length), 1, `quartiers encore là après ${why}`);
    };
    await sel('#pProv', 'Tshuapa'); await sel('#pVille', 'Ikela (territoire)'); await sel('#pCom', 'IKELA');
    await page.waitForFunction(() => document.querySelectorAll('#pQuart option').length > 1);
    await page.selectOption('#pQuart', { label: 'TSHUAPA' }); assert.equal(await page.inputValue('#pCode'), '4505050');
    // réseau lent : la réponse arrive 1,5 s plus tard, l'écran doit déjà être vide
    await page.route('**/api/postal/**', async (r) => { await new Promise((ok) => setTimeout(ok, 1500)); await r.continue(); });
    await page.selectOption('#pProv', { label: 'Kinshasa' }); await empty('Tshuapa → Kinshasa');
    assert.equal(await page.$eval('#pCom', (e) => e.options.length), 1);
    await page.unroute('**/api/postal/**');
    await page.waitForFunction(() => document.querySelector('#pVille').value !== '');
    await sel('#pCom', 'GOMBE'); await page.waitForFunction(() => document.querySelectorAll('#pQuart option').length > 1);
    await page.selectOption('#pQuart', { label: 'LEMERA' }); assert.equal(await page.inputValue('#pCode'), '1003101');
    await page.route('**/api/postal/**', async (r) => { await new Promise((ok) => setTimeout(ok, 1500)); await r.continue(); });
    await page.selectOption('#pCom', 'KALAMU'); await empty('GOMBE → KALAMU');
    await page.unroute('**/api/postal/**');
    await page.waitForFunction(() => document.querySelectorAll('#pQuart option').length > 1);
    await page.selectOption('#pQuart', { label: 'MATONGE II' }); assert.equal(await page.inputValue('#pCode'), '1022091');
    await sel('#pProv', 'Haut-Katanga'); await sel('#pVille', 'Lubumbashi'); await sel('#pCom', 'ANNEXE');
    await page.waitForFunction(() => document.querySelectorAll('#pQuart option').length > 1);
    await page.selectOption('#pQuart', { label: 'KALEBUKA' });
    await page.route('**/api/postal/**', async (r) => { await new Promise((ok) => setTimeout(ok, 1500)); await r.continue(); });
    const other = await page.$eval('#pVille', (e) => [...e.options].find((o) => o.value && o.textContent !== 'Lubumbashi').value);
    await page.selectOption('#pVille', other); await empty('changement de ville');
    await page.unroute('**/api/postal/**');
    await page.waitForTimeout(1700);
  });

  await check('cas (b) : Kwilu → Gungu → GUNGU montre « GUNGU — 3203011 » et « GUNGU — 3203020 »', async () => {
    await sel('#pProv', 'Kwilu'); await sel('#pVille', 'Gungu (territoire)'); await sel('#pCom', 'GUNGU');
    await page.waitForFunction(() => document.querySelectorAll('#pQuart option').length > 1);
    const labels = await page.$$eval('#pQuart option', (os) => os.map((o) => o.textContent));
    assert.ok(labels.includes('GUNGU — 3203011') && labels.includes('GUNGU — 3203020'), labels.join(' | '));
    await sel('#pQuart', 'GUNGU — 3203020'); assert.equal(await page.inputValue('#pCode'), '3203020');
  });
  await check('recherche inverse : 4505050 → 2 lieux (Ikela, Monkoto) ; 1016020 → remplit tout', async () => {
    await page.fill('#pFind', '4505050'); await page.click('#pFindBtn'); await page.waitForSelector('#pFound [data-pick]');
    const t = await page.textContent('#pFound');
    assert.match(t, /2 lieux ont ce code/); assert.match(t, /Ikela/); assert.match(t, /Monkoto/);
    await shot('postal-1-recherche-inverse');
    await page.fill('#pFind', '1016020'); await page.click('#pFindBtn'); await page.waitForSelector('#pFound [data-pick]');
    await page.click('#pFound [data-pick]');
    await page.waitForFunction(() => document.querySelector('#pCode').value === '1016020');
    assert.equal(await page.$eval('#pCom', (e) => e.value), 'SELEMBAO');
  });
  await check('Lingwala et Kisenso : la commune du devis est proposée d’office (LINGAWALA, KINSENSO)', async () => {
    for (const [fen, ocpt] of [['Lingwala', 'LINGAWALA'], ['Kisenso', 'KINSENSO']]) {
      await page.click('[data-back="1"]'); await page.selectOption('#qTo', fen); await page.waitForTimeout(300); await page.click('#go2');
      await page.waitForFunction((c) => document.querySelector('#pCom').value === c, ocpt);
    }
    // et dans l'autre sens : choisir LINGAWALA dans la liste remet « Lingwala » au devis
    await sel('#pCom', 'LINGAWALA'); await page.waitForFunction(() => document.querySelector('#qTo').value === 'Lingwala');
    await page.click('[data-back="1"]'); await page.selectOption('#qTo', 'Selembao'); await page.waitForTimeout(300); await page.click('#go2');
    await page.waitForFunction(() => document.querySelector('#pCom').value === 'SELEMBAO');
    await sel('#pQuart', 'CITE-VERTE');
  });
  let trk;
  await check('réservation complète : 1016020 sur l’étiquette et la page de suivi', async () => {
    const f = { sender_nom: 'Tshimanga', sender_postnom: 'Tshimena', sender_prenom: 'Persy', sender_phone: '0817777777', from_landmark: 'Arrêt Righini',
      recipient_nom: 'Kabila', recipient_postnom: 'Mbuyi', recipient_prenom: 'Paul', recipient_phone: '0818888888', recipient_email: 'paul@exemple.com', to_landmark: 'Près de l’école' };
    for (const [k, v] of Object.entries(f)) await page.fill(`#who [name=${k}]`, v);
    await page.locator('#map').scrollIntoViewIfNeeded();
    const m = await page.locator('#map').boundingBox(); await page.mouse.click(m.x + m.width / 2, m.y + m.height / 2);
    await shot('postal-2-formulaire');
    await page.click('#who button.primary');
    await page.waitForSelector('[data-step="3"]:not(.hidden)');
    await page.fill('#payRef', 'MP-777'); await page.click('#payBtn');
    await page.waitForSelector('[data-step="4"]:not(.hidden)'); trk = (await page.textContent('#cTrk')).trim();
    const admin = await page.context().browser().newContext(); const ap = await admin.newPage();
    await ap.request.post(base + '/api/login', { data: { phone: '0800000000', password: 'admin123' }, headers: { origin: base } });
    const lbl = await (await ap.request.get(`${base}/etiquette/${trk}`)).text();
    assert.match(lbl, /Code postal 1016020/);
    await admin.close();
    await page.goto(`${base}/suivi?n=${trk}`);
    await page.waitForSelector('#p4');
    await page.fill('#p4', '8888'); await page.press('#p4', 'Enter');
    await page.waitForSelector('text=code postal'); assert.match(await page.textContent('body'), /1016020/);
    await shot('postal-3-suivi');
  });
  assert.deepEqual(errors, []);
  console.log(`Codes postaux (navigateur) : ${passed} contrôles réussis dans Chrome.`);
} catch (e) {
  console.error('\nÉCHEC :', e.message);
  process.exitCode = 1;
} finally { await b.close(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
