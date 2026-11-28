// Test du bouton « Me localiser » (réservation) dans Chrome, avec une position GPS simulée. Ignoré sans Chrome / playwright-core.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const pw = await import(process.env.PLAYWRIGHT || 'playwright-core').catch(() => null);
const chrome = [process.env.CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => p && fs.existsSync(p));
if (!pw || !chrome) { console.log('Me localiser : test navigateur ignoré (Chrome / playwright-core absents).'); process.exit(0); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenix-locate-'));
Object.assign(process.env, { DATA_DIR: dir, NO_LISTEN: '1', SEED_DEMO: '1', NODE_ENV: 'test', ADMIN_PHONE: '0800000000', ADMIN_PASSWORD: 'admin123' });
const { app } = await import('../src/server.js');
const server = app.listen(0);
const base = `http://localhost:${server.address().port}`;
let passed = 0;
const seen = [];
const check = async (name, fn) => { await fn(); passed++; console.log(`  ✓ ${name}`); };
const b = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
async function open(ctxOpts) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, ...ctxOpts });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.route(/basemaps\.cartocdn\.com|fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 204 }));
  await page.goto(base + '/');
  await page.selectOption('#qFrom', 'Lemba'); await page.selectOption('#qTo', 'Lemba');
  await page.waitForSelector('#go2:not([disabled])'); await page.click('#go2');
  await page.waitForSelector('#locateBtn', { state: 'visible' });
  return { ctx, page, errors, st: () => page.evaluate(() => { const s = window.__fenixBooking(); return { ...s, center: s.center && { lat: s.center.lat, lng: s.center.lng } }; }) };
}
try {
  await check('(a) GPS simulé à Kinshasa (-4.32, 15.31) : carte centrée zoom 17, marqueur à ces coordonnées, déplaçable', async () => {
    const { ctx, page, errors, st } = await open({ geolocation: { latitude: -4.32, longitude: 15.31, accuracy: 10 }, permissions: ['geolocation'] });
    assert.equal((await st()).to_lat, null);
    await page.click('#locateBtn');
    await page.waitForFunction(() => window.__fenixBooking().to_lat !== null);
    const s = await st();
    assert.equal(s.to_lat, -4.32); assert.equal(s.to_lng, 15.31); assert.equal(s.zoom, 17);
    assert.ok(Math.abs(s.center.lat + 4.32) < 1e-6 && Math.abs(s.center.lng - 15.31) < 1e-6);
    assert.match(await page.textContent('#locateMsg'), /vérifiez le point/);
    seen.push(`(a) marqueur ${s.to_lat}, ${s.to_lng} · zoom ${s.zoom} · message « ${await page.textContent('#locateMsg')} »`);
    // le client glisse le marqueur sur sa maison
    const m = await page.locator('.leaflet-marker-icon').boundingBox();
    await page.mouse.move(m.x + m.width / 2, m.y + m.height - 4); await page.mouse.down();
    await page.mouse.move(m.x + m.width / 2 + 40, m.y + m.height - 4 + 30, { steps: 6 }); await page.mouse.up();
    const d = await st();
    assert.ok(d.to_lat !== -4.32 || d.to_lng !== 15.31, 'marqueur déplacé');
    seen.push(`(a) après glisser : ${d.to_lat.toFixed(6)}, ${d.to_lng.toFixed(6)}`);
    // devis recalculé depuis le point
    const f = { sender_nom: 'T', sender_postnom: 'T', sender_prenom: 'P', sender_phone: '0817777777', from_landmark: 'Arrêt', recipient_nom: 'K', recipient_postnom: 'M',
      recipient_prenom: 'P', recipient_phone: '0818888888', recipient_email: 'p@exemple.com', to_landmark: 'Portail bleu' };
    for (const [k, v] of Object.entries(f)) await page.fill(`#who [name=${k}]`, v);
    if (await page.locator('#pQuart').isVisible()) await page.selectOption('#pQuart', { index: 1 });
    await page.click('#who button.primary'); await page.waitForSelector('[data-step="3"]:not(.hidden)');
    seen.push(`(a) devis depuis le point : ${(await page.textContent('#pPrice')).replace(/[  ]/g, ' ')}`);
    assert.deepEqual(errors, []); await ctx.close();
  });
  let pg;
  await check('(b) permission refusée : message affiché, carte et point inchangés', async () => {
    const o = await open({ permissions: [] }); pg = o;
    await o.page.waitForTimeout(400); // la carte finit de se mettre en place
    const before = await o.st();
    await o.page.click('#locateBtn');
    await o.page.waitForSelector('#locateMsg:not(.hidden)');
    const msg = await o.page.textContent('#locateMsg');
    assert.equal(msg, 'Position GPS refusée ou introuvable — touchez la carte pour poser le point.');
    const after = await o.st();
    assert.equal(after.to_lat, null); assert.deepEqual(after.center, before.center); assert.equal(after.zoom, before.zoom);
    assert.equal(await o.page.locator('.leaflet-marker-icon').count(), 0);
    seen.push(`(b) message « ${msg} » · centre ${after.center.lat}, ${after.center.lng} (zoom ${after.zoom}) inchangé`);
  });
  await check('(c) après le refus, toucher la carte pose toujours le point', async () => {
    const box = await pg.page.locator('#map').boundingBox();
    await pg.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    const s = await pg.st();
    assert.ok(s.to_lat !== null && s.to_lng !== null);
    assert.equal(await pg.page.locator('.leaflet-marker-icon').count(), 1);
    seen.push(`(c) point posé au toucher : ${s.to_lat.toFixed(5)}, ${s.to_lng.toFixed(5)}`);
    assert.deepEqual(pg.errors, []); await pg.ctx.close();
  });
  await check('le bouton n’apparaît qu’avec la carte (livraison à domicile)', async () => {
    const o = await open({ permissions: [] });
    await o.page.click('#destMode [data-v=agence]');
    assert.equal(await o.page.isVisible('#locateBtn'), false);
    await o.page.click('#destMode [data-v=domicile]');
    assert.equal(await o.page.isVisible('#locateBtn'), true);
    await o.ctx.close();
  });
  console.log('\nValeurs vues :\n  ' + seen.join('\n  '));
  console.log(`\nMe localiser (navigateur) : ${passed} contrôles réussis dans Chrome.`);
} catch (e) {
  console.error('\nÉCHEC :', e.message);
  process.exitCode = 1;
} finally { await b.close(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
