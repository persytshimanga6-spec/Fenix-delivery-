// Caisse d'agence (comptoir) : envois, ventes d'articles et de services, retraits, caisse du soir.
import express from 'express';
import { db, tx, setting } from '../db.js';
import { fail, STATUS_LABELS, MOBILE } from '../logic.js';
import { createShipment, mustGet, depotScan, handOver, agencyReceive, amountDue, confirmPayment, renewOtp } from '../shipments.js';
import { notifyNewCode } from '../notify.js';
import { limits } from '../limits.js';
import { closeCash } from './admin.js';
import { log as journal, fcTxt } from '../journal.js';
import { agencyPrice } from '../prices.js';
// Prix et remise DE L'AGENCE (chaque agence a les siens).
const withAgencyPrice = (p, aid) => (p ? { ...p, ...agencyPrice(p, aid) } : p);
import { checkout, receiptNo, parseSaleQuery, cleanBarcode, code128Svg, priceLine, imageType, usdCheckout, mixCheckout } from '../pos.js';
import { dataDir } from '../db.js';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';

// Preuves de paiement Mobile Money (photo de la notification) : fichiers internes, jamais publics.
export const PROOF_DIR = path.join(dataDir, 'payment-proofs');
const proofUpload = multer({
  storage: multer.diskStorage({ destination: PROOF_DIR, filename: (_q, _f, cb) => cb(null, `tmp-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`) }),
  limits: { fileSize: 6 * 1024 * 1024, files: 1 },
  fileFilter: (_q, f, cb) => cb(null, /^image\/(jpeg|png|webp|heic|heif)$/.test(f.mimetype))
});
export function sendProof(res, sale) {
  if (!sale?.payment_proof || !/^[\w.-]+$/.test(sale.payment_proof)) fail(404, 'Pas de preuve pour cette vente');
  res.setHeader('Cache-Control', 'private, no-store');
  res.sendFile(path.join(PROOF_DIR, sale.payment_proof), (err) => { if (err && !res.headersSent) res.status(404).json({ error: 'Preuve introuvable' }); });
}

const r = express.Router();

// L'agent et le manager travaillent dans LEUR agence ; l'administrateur choisit l'agence (?agency_id=).
r.use((req, _res, next) => {
  const id = ['agent', 'manager'].includes(req.user.role) ? req.user.agency_id : Number(req.query.agency_id || req.body?.agency_id);
  const a = db.prepare('SELECT * FROM agencies WHERE id = ? AND active = 1').get(id);
  if (!a) return next(Object.assign(new Error('Agence introuvable : choisissez une agence'), { status: 400 }));
  req.agency = a;
  next();
});

r.get('/info', (req, res) => {
  const a = req.agency;
  res.json({
    agency: a,
    products: db.prepare(`SELECT p.*, st.qty FROM products p LEFT JOIN stock st ON st.product_id = p.id AND st.agency_id = @a
      WHERE p.active = 1 AND (p.agency_id IS NULL OR p.agency_id = @a) ORDER BY p.category, p.name`).all({ a: a.id }).map((p) => withAgencyPrice(p, a.id)),
    waiting: db.prepare(`SELECT tracking, recipient_name, recipient_phone, cod_amount_fc, price_fc, pay_method, shipping_paid, created_at
      FROM shipments WHERE pickup_agency_id = ? AND status = 'disponible_agence' ORDER BY id`).all(a.id)
      .map((s) => ({ ...s, due: amountDue(s).total })),
    deposited: db.prepare(`SELECT tracking, recipient_name, to_commune, created_at FROM shipments
      WHERE agency_id = ? AND status = 'en_agence' ORDER BY id`).all(a.id),
    cash: db.prepare(`SELECT method, kind, SUM(amount_fc) total, ROUND(SUM(COALESCE(amount_usd,0)), 2) usd FROM cash WHERE holder_type = 'agence' AND holder_id = ? AND closing_id IS NULL
      GROUP BY method, kind`).all(a.id),
    sales_today: db.prepare(`SELECT id, total_fc, pay_method, created_at FROM sales WHERE agency_id = ? AND date(created_at) = date('now') ORDER BY id DESC`).all(a.id),
    // Ajout rapide : les articles les plus vendus ici ces 30 derniers jours.
    frequent: db.prepare(`SELECT i.product_id id, SUM(i.qty) n FROM sale_items i JOIN sales x ON x.id = i.sale_id JOIN products p ON p.id = i.product_id
      WHERE x.agency_id = ? AND x.created_at >= datetime('now','-30 day') AND p.active = 1 GROUP BY i.product_id ORDER BY n DESC LIMIT 6`).all(a.id).map((x) => x.id),
    mailboxes: db.prepare('SELECT * FROM mailboxes WHERE agency_id = ? ORDER BY number').all(a.id),
    usd_rate_fc: Number(setting('usd_rate_fc', 0)) || null, // dernier taux du jour tapé à la caisse
  });
});

r.post('/shipments', async (req, res) => res.status(201).json(await createShipment(req.body, req.user, { agency: req.agency })));

// Nouveau code de livraison (expiré après 24 h ou bloqué après 3 essais) pour un colis qui attend dans cette agence.
r.post('/shipments/:t/resend-code', limits.resend, async (req, res) => {
  const s = mustGet(req.params.t);
  if (s.status !== 'disponible_agence' || s.agency_id !== req.agency.id) fail(403, 'Ce colis n’attend pas dans votre agence');
  await notifyNewCode(s, renewOtp(s));
  res.json({ ok: true });
});

// Paiements à confirmer : réservations en ligne et envois Mobile Money des commerçants.
r.get('/payments', (_req, res) => res.json(db.prepare(`SELECT id, tracking, sender_name, sender_phone, recipient_name, recipient_phone, from_commune, to_commune, price_fc, cod_amount_fc,
  price_fc + cod_amount_fc AS total_fc, pay_method, payment_ref, merchant_id, created_at FROM shipments
  WHERE payment_status = 'en_attente' AND status != 'annule' ORDER BY id DESC LIMIT 200`).all()));
r.post('/shipments/:t/confirm-payment', (req, res) => {
  const { otp_hash, ...s } = confirmPayment(mustGet(req.params.t), req.user,
    { method: req.body.method, ref: req.body.ref, agency: req.agency, deposit: !!req.body.deposit });
  res.json({ ...s, label: STATUS_LABELS[s.status] });
});

r.get('/shipments/:t', (req, res) => {
  const { otp_hash, ...s } = mustGet(req.params.t);
  res.json({ ...s, label: STATUS_LABELS[s.status], due: amountDue(s) });
});

// Scan d'un code-barres à la caisse : l'article et son stock dans CETTE agence.
r.get('/products/barcode/:code', (req, res) => {
  const code = cleanBarcode(req.params.code);
  const p = db.prepare(`SELECT p.*, st.qty FROM products p LEFT JOIN stock st ON st.product_id = p.id AND st.agency_id = ?
    WHERE p.barcode = ? AND p.active = 1 AND (p.agency_id IS NULL OR p.agency_id = ?)`).get(req.agency.id, code, req.agency.id);
  if (!p) fail(404, 'Produit introuvable — vérifiez le code ou ajoutez le produit');
  res.json(withAgencyPrice(p, req.agency.id));
});

// Vente d'articles et de services : tout passe par l'écran d'encaissement (montant reçu, monnaie).
// La remise % vient de la fiche du produit (réglée par le propriétaire ou le manager) : le vendeur ne la choisit pas.
// Paiement Mobile Money : la photo de la notification est OBLIGATOIRE (règle de l'entreprise), même si l'écran est contourné.
r.post('/sales', proofUpload.single('proof'), (req, res) => {
  const file = req.file;
  try {
  // Envoi avec photo (multipart) : la vente est dans le champ « data » (JSON).
  if (typeof req.body?.data === 'string') { try { req.body = JSON.parse(req.body.data); } catch { fail(400, 'Vente illisible'); } }
  const items = (req.body.items || []).filter((i) => Number(i.qty) > 0);
  if (!items.length) fail(400, 'Panier vide');
  const mobile = MOBILE.includes(req.body.pay_method);
  let proofType = null;
  if (file) { proofType = imageType(file.path); if (!proofType) fail(400, 'La preuve doit être une photo (JPEG, PNG, WebP ou HEIC)'); }
  if (mobile && !file) fail(400, 'Photo de la notification Mobile Money obligatoire : joignez-la pour confirmer la vente');
  // Téléphone du client qui a payé, lu sur la notification : obligatoire aussi pour le Mobile Money.
  const payer = String(req.body.payer_phone ?? '').replace(/[^\d+]/g, '').slice(0, 20);
  if (mobile && payer.replace(/\D/g, '').length < 9) fail(400, 'Téléphone du client qui a payé obligatoire (au moins 9 chiffres), lu sur la notification Mobile Money');
  const ref = String(req.body.payment_ref ?? '').trim().slice(0, 80) || null;
  const key = /^[\w-]{8,64}$/.test(String(req.body.client_key || '')) ? String(req.body.client_key) : null;
  const sale = tx(() => {
    // Même encaissement envoyé 2 fois (double toucher, réseau qui réessaie) : on rend la vente déjà faite.
    const dup = key && db.prepare('SELECT * FROM sales WHERE agency_id = ? AND client_key = ?').get(req.agency.id, key);
    if (dup) {
      return { id: dup.id, receipt_no: receiptNo(dup.id), total_fc: dup.total_fc, discount_fc: dup.discount_fc, amount_received_fc: dup.amount_received_fc,
        change_fc: dup.change_fc, proof: !!dup.payment_proof, currency: dup.currency, received_usd: dup.received_usd, rate_fc: dup.rate_fc, already: true };
    }
    let subtotal = 0, discount = 0;
    const lines = items.map((i) => {
      const p = withAgencyPrice(db.prepare('SELECT * FROM products WHERE id = ? AND active = 1 AND (agency_id IS NULL OR agency_id = ?)').get(i.product_id, req.agency.id) || fail(400, 'Article inconnu'), req.agency.id);
      const qty = Math.round(Number(i.qty));
      const ppct = Number(p.discount_pct) || 0;
      // Une remise envoyée par la caisse qui n'est pas celle du produit est refusée (écran contourné, ancienne version…).
      if (i.discount_pct !== undefined && i.discount_pct !== null && i.discount_pct !== '' && Math.abs(Number(String(i.discount_pct).replace(',', '.')) - ppct) > 0.001)
        fail(400, `Remise non autorisée pour « ${p.name} » : la remise est réglée sur le produit (${String(ppct).replace('.', ',')} %)`);
      let before = null;
      if (!p.is_service) {
        // Le stock baisse dans la même transaction que la vente : si une ligne échoue, rien n'est enregistré.
        const st = db.prepare('SELECT qty FROM stock WHERE agency_id = ? AND product_id = ?').get(req.agency.id, p.id);
        if (!st || st.qty < qty) fail(409, `Stock insuffisant : ${p.name}`);
        before = st.qty;
        db.prepare('UPDATE stock SET qty = qty - ? WHERE agency_id = ? AND product_id = ?').run(qty, req.agency.id, p.id);
      }
      const l = priceLine({ qty, price: p.price_fc, pct: ppct, name: p.name }); // % du produit
      subtotal += l.gross; discount += l.discount;
      return { p, qty, before, ...l };
    });
    const usd = req.body.pay_method === 'usd', mix = req.body.pay_method === 'mix';
    const total = subtotal - discount;
    // En $ : le montant reçu en FC = dollars apportés × taux ; la monnaie est rendue en FC.
    const u = usd ? usdCheckout({ total, rate: req.body.usd_rate_fc, receivedUsd: req.body.received_usd }) : null;
    // Mixte : dollars × taux + francs ; la monnaie est rendue en FC.
    const m = mix ? mixCheckout({ total, rate: req.body.usd_rate_fc, receivedUsd: req.body.received_usd, receivedFc: req.body.received_fc }) : null;
    const c = checkout({ subtotal, discount, method: req.body.pay_method, received: usd ? u.receivedFc : mix ? m.sumFc : req.body.amount_received_fc });
    const sid = db.prepare(`INSERT INTO sales (agency_id, user_id, total_fc, pay_method, discount_fc, amount_received_fc, change_fc)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(req.agency.id, req.user.id, c.total, req.body.pay_method, c.discount, c.received, c.change).lastInsertRowid;
    for (const l of lines) {
      db.prepare('INSERT INTO sale_items (sale_id, product_id, qty, unit_price_fc, unit_cost_fc, discount_pct, discount_fc) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(sid, l.p.id, l.qty, l.p.price_fc, Math.round(Number(l.p.purchase_price_fc) || 0), l.pct, l.discount);
    }
    if (mix) {
      // Dollars → caisse $ ; partie en FC → caisse FC ; monnaie rendue → sort de la caisse FC.
      if (m.receivedUsd) db.prepare(`INSERT INTO cash (holder_type, holder_id, sale_id, kind, method, amount_fc, amount_usd) VALUES ('agence', ?, ?, 'vente', 'usd', ?, ?)`)
        .run(req.agency.id, sid, m.usdFc, m.receivedUsd);
      if (m.fcPart) db.prepare(`INSERT INTO cash (holder_type, holder_id, sale_id, kind, method, amount_fc) VALUES ('agence', ?, ?, 'vente', 'cash', ?)`)
        .run(req.agency.id, sid, m.fcPart);
      if (m.changeFc) db.prepare(`INSERT INTO cash (holder_type, holder_id, sale_id, kind, method, amount_fc) VALUES ('agence', ?, ?, 'monnaie', 'cash', ?)`)
        .run(req.agency.id, sid, -m.changeFc);
      db.prepare('UPDATE sales SET currency = ?, received_usd = ?, rate_fc = ? WHERE id = ?').run('MIX', m.receivedUsd, m.rate, sid);
      db.prepare("INSERT INTO settings (key, value) VALUES ('usd_rate_fc', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(m.rate));
    } else if (usd) {
      // Les dollars entrent dans la caisse $ ; la monnaie sort de la caisse FC.
      db.prepare(`INSERT INTO cash (holder_type, holder_id, sale_id, kind, method, amount_fc, amount_usd) VALUES ('agence', ?, ?, 'vente', 'usd', ?, ?)`)
        .run(req.agency.id, sid, u.receivedFc, u.receivedUsd);
      if (u.changeFc) db.prepare(`INSERT INTO cash (holder_type, holder_id, sale_id, kind, method, amount_fc) VALUES ('agence', ?, ?, 'monnaie', 'cash', ?)`)
        .run(req.agency.id, sid, -u.changeFc);
      db.prepare('UPDATE sales SET currency = ?, received_usd = ?, rate_fc = ? WHERE id = ?').run('USD', u.receivedUsd, u.rate, sid);
      // Le taux tapé devient le nouveau taux enregistré.
      db.prepare("INSERT INTO settings (key, value) VALUES ('usd_rate_fc', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(u.rate));
    } else {
      // L'argent gardé par l'agence = le total (la monnaie rendue ne reste pas dans la caisse).
      db.prepare(`INSERT INTO cash (holder_type, holder_id, sale_id, kind, method, amount_fc) VALUES ('agence', ?, ?, 'vente', ?, ?)`)
        .run(req.agency.id, sid, req.body.pay_method, c.total);
    }
    // Journal : la vente et chaque baisse de stock (avant → après).
    const PAY = { cash: 'espèces', usd: 'dollars', mix: 'mixte ($ + FC)', mpesa: 'M-Pesa', orange: 'Orange Money', airtel: 'Airtel Money', carte: 'carte' };
    journal(req.user, 'vente', { entity: 'sale', entity_id: sid, agency_id: req.agency.id,
      product: lines.length === 1 ? lines[0].p : null,
      detail: `Reçu ${receiptNo(sid)} · ${lines.map((l) => `${l.qty} × ${l.p.name} à ${fcTxt(l.p.price_fc)}${l.discount ? ` (remise ${String(l.pct).replace('.', ',')} % = −${fcTxt(l.discount)})` : ''}`).join(', ')}`
        + ` · total ${fcTxt(c.total)} · ${PAY[req.body.pay_method] || req.body.pay_method}` });
    for (const l of lines) if (l.before !== null) {
      journal(req.user, 'stock_vente', { product: l.p, entity: 'sale', entity_id: sid, agency_id: req.agency.id,
        detail: `Vente reçu ${receiptNo(sid)} : ${l.before} → ${l.before - l.qty} (−${l.qty})` });
    }
    let proof = null;
    if (file && mobile) { // photo rangée sous le numéro de la vente
      proof = `${String(sid).padStart(6, '0')}.${proofType}`;
      fs.renameSync(file.path, path.join(PROOF_DIR, proof));
    }
    db.prepare('UPDATE sales SET payment_ref = ?, payment_proof = ?, payer_phone = ?, client_key = ? WHERE id = ?').run(mobile ? ref : null, proof, mobile ? payer : null, key, sid);
    return { id: sid, receipt_no: receiptNo(sid), total_fc: c.total, subtotal_fc: c.subtotal, discount_fc: c.discount, amount_received_fc: c.received, change_fc: c.change, proof: !!proof,
      ...(usd ? { currency: 'USD', received_usd: u.receivedUsd, rate_fc: u.rate, total_usd: u.totalUsd }
        : mix ? { currency: 'MIX', received_usd: m.receivedUsd, received_fc: m.fcPart, rate_fc: m.rate, total_usd: m.totalUsd } : { currency: 'FC' }) };
  })();
  if (file && (!sale.proof || sale.already)) fs.unlink(file.path, () => {}); // espèces / carte, ou envoi en double : pas de photo gardée
  res.status(sale.already ? 200 : 201).json(sale);
  } catch (e) { if (file) fs.unlink(file.path, () => {}); throw e; }
});
// Preuve d'une vente de CETTE agence (personnel connecté seulement).
r.get('/sales/:id/proof', (req, res) => sendProof(res, db.prepare('SELECT payment_proof FROM sales WHERE id = ? AND agency_id = ?').get(req.params.id, req.agency.id)));

// Historique des ventes de l'agence : recherche par n° de reçu ou par date.
r.get('/sales', (req, res) => res.json(searchSales({ ...req.query, agency_id: req.agency.id })));

export function searchSales({ q, from, to, agency_id, page = 1, proof }) {
  const where = [], p = {};
  const f = parseSaleQuery(q);
  if (f.none) return { rows: [], total: 0, page: 1, pages: 1 };
  if (f.id) { where.push('x.id = @id'); p.id = f.id; }
  if (f.day) { where.push('date(x.created_at) = @day'); p.day = f.day; }
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null);
  if (day(from)) { where.push('date(x.created_at) >= @from'); p.from = from; }
  if (day(to)) { where.push('date(x.created_at) <= @to'); p.to = to; }
  if (agency_id) { where.push('x.agency_id = @agency_id'); p.agency_id = Number(agency_id); }
  if (proof === 'missing') where.push(`x.pay_method IN (${MOBILE.map((m) => `'${m}'`).join(',')}) AND (x.payment_proof IS NULL OR x.payer_phone IS NULL)`);
  const W = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const total = db.prepare(`SELECT COUNT(*) n FROM sales x ${W}`).get(p).n;
  const per = 50, pages = Math.max(1, Math.ceil(total / per)), pg = Math.min(pages, Math.max(1, Math.round(Number(page) || 1)));
  const rows = db.prepare(`SELECT x.id, x.agency_id, a.name agency_name, x.total_fc, x.discount_fc, x.pay_method, x.payment_ref, x.payer_phone, x.currency, x.received_usd, x.rate_fc, x.change_fc, x.created_at, u.name seller,
    x.payment_proof IS NOT NULL has_proof,
    (SELECT GROUP_CONCAT(i.qty || ' × ' || pr.name, ', ') FROM sale_items i JOIN products pr ON pr.id = i.product_id WHERE i.sale_id = x.id) products
    FROM sales x JOIN agencies a ON a.id = x.agency_id LEFT JOIN users u ON u.id = x.user_id ${W} ORDER BY x.id DESC LIMIT ${per} OFFSET ${(pg - 1) * per}`).all(p)
    .map((x) => ({ ...x, has_proof: !!x.has_proof, receipt_no: receiptNo(x.id), proof_missing: MOBILE.includes(x.pay_method) && (!x.has_proof || !x.payer_phone) }));
  return { rows, total, page: pg, pages };
}

// Reçu imprimable 72 mm : partage, impression / PDF, nouvelle vente.
const PAY_LABEL = { cash: 'Espèces', usd: 'Dollars ($)', mix: 'Mixte ($ + FC)', mpesa: 'M-Pesa', orange: 'Orange Money', airtel: 'Airtel Money', carte: 'Carte bancaire' };
r.get('/sales/:id/recu', (req, res) => {
  const s = db.prepare('SELECT * FROM sales WHERE id = ? AND agency_id = ?').get(req.params.id, req.agency.id) || fail(404, 'Vente introuvable');
  const items = db.prepare('SELECT i.*, p.name FROM sale_items i JOIN products p ON p.id = i.product_id WHERE i.sale_id = ?').all(s.id);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fc = (n) => `${Number(n || 0).toLocaleString('fr-FR')} FC`;
  const usd = (n) => `${Number(n || 0).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;
  const pctTxt = (n) => Number(n).toLocaleString('fr-FR', { maximumFractionDigits: 2 });
  const no = receiptNo(s.id), company = setting('company_name', 'Fenix Delivery');
  const subtotal = items.reduce((t, i) => t + i.qty * i.unit_price_fc, 0);
  const received = s.amount_received_fc ?? s.total_fc;
  const addr = setting('company_address', ''), phone = setting('company_phone', '');
  const when = new Date(String(s.created_at).replace(' ', 'T') + 'Z').toLocaleString('fr-FR', { timeZone: 'Africa/Kinshasa', dateStyle: 'short', timeStyle: 'short' });
  const shareText = `${company} — Reçu ${no}\n${items.map((i) => `${i.qty} × ${i.name} = ${fc(i.qty * i.unit_price_fc - i.discount_fc)}${i.discount_fc ? ` (remise ${pctTxt(i.discount_pct)} %)` : ''}`).join('\n')}\nTotal : ${fc(s.total_fc)} (${PAY_LABEL[s.pay_method] || s.pay_method})${s.currency === 'USD' ? `\nPayé en $ : apporté ${usd(s.received_usd)}, taux 1 $ = ${fc(s.rate_fc)}, monnaie ${fc(s.change_fc)}` : ''}${s.currency === 'MIX' ? `\nPayé en mixte : apporté ${usd(s.received_usd)} (${fc(Math.round(s.received_usd * s.rate_fc))}) + ${fc(received - Math.round(s.received_usd * s.rate_fc))}, taux 1 $ = ${fc(s.rate_fc)}, monnaie ${fc(s.change_fc)}` : ''}\nMerci de votre achat !`;
  const back = req.user.role === 'admin' ? `/agence/?agency_id=${req.agency.id}#vente` : '/agence/#vente';
  const embed = req.query.embed === '1'; // affiché dans la caisse, juste après l'encaissement
  if (embed) { // la caisse (même site) peut afficher ce reçu dans sa page
    const csp = res.getHeader('Content-Security-Policy');
    if (csp) res.setHeader('Content-Security-Policy', String(csp).replace("frame-ancestors 'none'", "frame-ancestors 'self'"));
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  }
  res.type('html').send(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Reçu ${esc(no)}</title><link rel="stylesheet" href="/assets/label.css"></head><body>
<div class="receipt-tools noprint"><button type="button" data-share title="Partager" aria-label="Partager">⤴ Partager</button><button type="button" data-print title="Imprimer ou PDF" aria-label="Imprimer ou PDF">⎙ Imprimer / PDF</button></div>
<div class="receipt"><b class="r-company">${esc(company)}</b>
${addr ? `<div>${esc(addr)}</div>` : ''}${phone ? `<div>Tél. ${esc(phone)}</div>` : ''}
<div>${esc(req.agency.name)}</div><div class="line"><span>Reçu ${esc(no)}</span><span>${esc(when)}</span></div><hr>
${items.map((i) => `<div class="line"><span>${i.qty} × ${esc(i.name)}</span><span>${fc(i.qty * i.unit_price_fc)}</span></div>
${i.discount_fc ? `<div class="line r-disc"><span>Remise ${pctTxt(i.discount_pct)} %</span><span>− ${fc(i.discount_fc)}</span></div>
<div class="line r-disc"><span>Total de la ligne</span><span>${fc(i.qty * i.unit_price_fc - i.discount_fc)}</span></div>` : ''}`).join('')}
<hr><div class="line"><span>Sous-total</span><span>${fc(subtotal)}</span></div>
<div class="line"><span>Remise totale</span><span>${s.discount_fc ? '− ' + fc(s.discount_fc) : fc(0)}</span></div>
<div class="line r-total"><b>Total</b><b>${fc(s.total_fc)}</b></div>
${s.currency === 'MIX' ? `<div class="line"><b>Payé en mixte</b><span>Taux : 1 $ = ${fc(s.rate_fc)}</span></div>
<div class="line"><span>Total en $</span><span>${usd(Math.ceil((s.total_fc / s.rate_fc) * 100) / 100)} (${fc(s.total_fc)})</span></div>
<div class="line"><span>Apporté</span><span>${usd(s.received_usd)} (${fc(Math.round(s.received_usd * s.rate_fc))}) + ${fc(received - Math.round(s.received_usd * s.rate_fc))}</span></div>` : ''}
${s.currency === 'USD' ? `<div class="line"><b>Payé en $</b><span>Taux : 1 $ = ${fc(s.rate_fc)}</span></div>
<div class="line"><span>Total en $</span><span>${usd(Math.ceil((s.total_fc / s.rate_fc) * 100) / 100)}</span></div>
<div class="line"><span>Apporté</span><span>${usd(s.received_usd)} (${fc(received)})</span></div>` : `${s.currency === 'MIX' ? '' : `<div class="line"><span>Montant reçu</span><span>${fc(received)}</span></div>`}`}
<div class="line"><span>Monnaie rendue${['USD', 'MIX'].includes(s.currency) ? ' (en FC)' : ''}</span><span>${fc(s.change_fc)}</span></div>
<div class="line"><span>Payé par</span><span>${esc(PAY_LABEL[s.pay_method] || s.pay_method)}</span></div>
${s.payment_ref ? `<div class="line"><span>Référence</span><span>${esc(s.payment_ref)}</span></div>` : ''}
${s.payment_proof ? '<div class="line"><span>Preuve de paiement</span><span>Preuve jointe</span></div>' : ''}
<p class="r-thanks">Merci de votre achat !</p>
<div class="r-code">${code128Svg(no)}<div class="r-no">${esc(no)}</div></div></div>
<div class="receipt-tools noprint"><button type="button" data-share>Partager (WhatsApp…)</button><button type="button" data-print>Imprimer / PDF</button><a class="r-new" href="${esc(back)}" data-new>Nouvelle vente</a></div>
<script nonce="${res.locals.nonce}">
const text = ${JSON.stringify(shareText).replace(/</g, '\\u003c')};
document.addEventListener('click', async (e) => {
  if (e.target.closest('[data-print]')) return window.print();
  if (e.target.closest('[data-share]')) {
    if (navigator.share) { try { await navigator.share({ title: ${JSON.stringify(`Reçu ${no}`)}, text }); return; } catch (err) { if (err.name === 'AbortError') return; } }
    window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank', 'noopener');
  }
  if (e.target.closest('[data-new]') && ${embed ? 'true' : 'false'}) { e.preventDefault(); parent.postMessage({ type: 'fenix-new-sale' }, location.origin); return; }
  if (e.target.closest('[data-new]') && window.opener === null && history.length <= 1) { e.preventDefault(); window.close(); setTimeout(() => (location.href = ${JSON.stringify(back)}), 300); }
});
</script></body></html>`);
});

// Scan d'arrivée au dépôt central (agences de type « agence » seulement).
r.post('/depot-scan', (req, res) => {
  if (req.agency.kind !== 'agence') fail(403, 'Le tri se fait au dépôt central');
  res.json(depotScan(mustGet(req.body.tracking), req.user));
});

// Un colis « à retirer » arrive dans cette agence.
r.post('/receive', (req, res) => res.json(agencyReceive(mustGet(req.body.tracking), req.user, req.agency)));

// Le destinataire vient chercher son colis avec son code.
r.post('/handover', (req, res) => {
  const s = mustGet(req.body.tracking);
  if (s.status !== 'disponible_agence' || s.pickup_agency_id !== req.agency.id) fail(409, 'Ce colis n’est pas disponible dans cette agence');
  res.json(handOver(s, req.user, { otp: req.body.otp, method: req.body.method, holder: { type: 'agence', id: req.agency.id } }));
});

r.post('/mailboxes', (req, res) => {
  const { number, holder_name, holder_phone, months = 12 } = req.body;
  if (!number || !holder_name || !holder_phone) fail(400, 'Numéro, titulaire et téléphone obligatoires');
  const d = new Date(); d.setMonth(d.getMonth() + Math.max(1, Number(months) || 12));
  try {
    db.prepare('INSERT INTO mailboxes (agency_id, number, holder_name, holder_phone, expires_on) VALUES (?, ?, ?, ?, ?)')
      .run(req.agency.id, String(number), holder_name, holder_phone, d.toISOString().slice(0, 10));
  } catch { fail(409, 'Cette boîte est déjà attribuée'); }
  res.status(201).json({ ok: true });
});

// Caisse du soir de l'agence.
r.post('/close', (req, res) => res.json(closeCash('agence', req.agency.id, Math.round(Number(req.body.given_cash_fc) || 0), req.body.note, req.user)));

export default r;
