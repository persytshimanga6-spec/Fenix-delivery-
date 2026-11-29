// Back office (administrateur) : tout voir et tout régler.
import express from 'express';
import { db, tx, setting } from '../db.js';
import { fail, STATUS_LABELS, today } from '../logic.js';
import { limits } from '../limits.js';
import { notifyNewCode, notifyMerchant } from '../notify.js';
import { hash, normPhone, checkPassword, revokeAllFor } from '../auth.js';
import { createShipment, mustGet, move, depotScan, amountDue, confirmPayment, renewOtp } from '../shipments.js';
import { createDriver, decide } from '../drivers.js';
import { searchSales, sendProof } from './agency.js';
import { cleanBarcode, grossProfit, receiptNo, imageType, lookupBarcode } from '../pos.js';
import { dataDir } from '../db.js';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { log, search as searchJournal, ACTIONS, fcTxt } from '../journal.js';
import { pricesOf, agencyPrice, setAgencyPrice, checkPriceGap } from '../prices.js';

const r = express.Router();
const int = (v) => Math.round(Number(v) || 0);

// ----- Manager (gérant d'agence) : seulement ces routes. Tout le reste du back office → 403 (refus du serveur). -----
const MANAGER_ROUTES = [
  ['GET', /^\/products$/], ['GET', /^\/products\/(lookup|barcode)\/[^/]+$/], ['POST', /^\/products$/], ['PATCH', /^\/products\/\d+$/],
  ['POST', /^\/products\/\d+\/photo$/], ['DELETE', /^\/products\/\d+\/photo$/], ['POST', /^\/stock$/],
  ['GET', /^\/users$/], ['POST', /^\/users$/], ['PATCH', /^\/users\/\d+$/], ['GET', /^\/applications$/], ['POST', /^\/applications\/\d+$/],
  ['GET', /^\/merchants$/], ['POST', /^\/merchants\/\d+\/status$/], ['GET', /^\/agencies$/], ['PATCH', /^\/agencies\/\d+$/], ['GET', /^\/whoami$/]
];
const isManager = (req) => req.user.role === 'manager';
r.use((req, _res, next) => {
  if (!isManager(req)) return next();
  if (!req.user.agency_id) return next(Object.assign(new Error('Compte manager sans agence : demandez au propriétaire'), { status: 403 }));
  const ok = MANAGER_ROUTES.some(([m, re]) => m === req.method && re.test(req.path));
  next(ok ? undefined : Object.assign(new Error('Accès refusé : réservé au propriétaire'), { status: 403 }));
});
r.get('/whoami', (req, res) => res.json({ role: req.user.role, agency_id: req.user.agency_id }));

r.get('/dashboard', (_req, res) => {
  const c = (sql, ...p) => db.prepare(sql).get(...p).n;
  res.json({
    today: c("SELECT COUNT(*) n FROM shipments WHERE date(created_at) = date('now')"),
    in_delivery: c("SELECT COUNT(*) n FROM shipments WHERE status = 'en_livraison'"),
    delivered_today: c("SELECT COUNT(*) n FROM shipments WHERE status IN ('livre','retire') AND date(delivered_at) = date('now')"),
    to_assign: c("SELECT COUNT(*) n FROM shipments WHERE driver_id IS NULL AND status IN ('cree','en_agence','au_depot','echec')"),
    failed: c("SELECT COUNT(*) n FROM shipments WHERE status = 'echec'"),
    pending_merchants: c("SELECT COUNT(*) n FROM merchants WHERE status = 'en_attente'"),
    cash_out_fc: c("SELECT COALESCE(SUM(amount_fc),0) n FROM cash WHERE closing_id IS NULL AND method = 'cash'"),
    payouts_due_fc: c("SELECT COALESCE(SUM(amount_fc),0) n FROM payouts WHERE status = 'a_reverser'"),
    revenue_today_fc: c("SELECT COALESCE(SUM(price_fc),0) n FROM shipments WHERE date(created_at) = date('now') AND status != 'annule'"),
    sales_today_fc: c("SELECT COALESCE(SUM(total_fc),0) n FROM sales WHERE date(created_at) = date('now')"),
    // Caisse au comptoir (POS)
    total_products: c('SELECT COUNT(*) n FROM products WHERE active = 1'),
    total_stock: c('SELECT COALESCE(SUM(st.qty),0) n FROM stock st JOIN products p ON p.id = st.product_id WHERE p.active = 1 AND p.is_service = 0'),
    stock_value_fc: stockValue(),
    transactions_today: c("SELECT COUNT(*) n FROM sales WHERE date(created_at) = date('now')"),
    low_stock: lowStock(),
    recent_sales: db.prepare(`SELECT x.id, x.agency_id, a.name agency_name, x.total_fc, x.pay_method, x.created_at FROM sales x JOIN agencies a ON a.id = x.agency_id
      ORDER BY x.id DESC LIMIT 5`).all().map((x) => ({ ...x, receipt_no: receiptNo(x.id) })),
    seller_pin_set: !!setting('seller_pin_hash'),
    by_method_today: salesReport('today').by_method,
    by_status: db.prepare('SELECT status, COUNT(*) n FROM shipments GROUP BY status').all(),
    drivers: db.prepare(`SELECT u.id, u.name, u.zone, u.last_lat, u.last_lng, u.last_seen,
      (SELECT COUNT(*) FROM shipments s WHERE s.driver_id = u.id AND s.status IN ('cree','ramasse','au_depot','en_livraison','echec')) open,
      (SELECT COUNT(*) FROM shipments s WHERE s.driver_id = u.id AND s.status = 'livre' AND date(s.delivered_at) = date('now')) done
      FROM users u WHERE u.role = 'livreur' AND u.active = 1 ORDER BY u.name`).all()
  });
});

// Valeur du stock : quantité × prix d'achat (ou prix de vente si pas de prix d'achat).
const stockValue = () => db.prepare(`SELECT COALESCE(SUM(st.qty * CASE WHEN COALESCE(p.purchase_price_fc,0) > 0 THEN p.purchase_price_fc ELSE COALESCE(ap.price_fc, p.price_fc) END),0) n
  FROM stock st JOIN products p ON p.id = st.product_id LEFT JOIN agency_prices ap ON ap.agency_id = st.agency_id AND ap.product_id = p.id WHERE p.active = 1 AND p.is_service = 0 AND st.qty > 0`).get().n;
// Stock bas : quantité <= seuil d'alerte, par agence (agences actives, articles actifs, hors services).
export const lowStock = () => db.prepare(`SELECT p.id product_id, p.name, p.barcode, p.photo_url, a.id agency_id, a.name agency_name, st.qty, p.min_stock
  FROM stock st JOIN products p ON p.id = st.product_id JOIN agencies a ON a.id = st.agency_id
  WHERE p.active = 1 AND p.is_service = 0 AND a.active = 1 AND st.qty <= p.min_stock ORDER BY st.qty, p.name`).all();

// Paiements en attente (Mobile Money à vérifier sur le téléphone de l'entreprise).
r.get('/payments', (_req, res) => res.json(db.prepare(`SELECT id, tracking, sender_name, sender_phone, recipient_name, recipient_phone, from_commune, to_commune, price_fc, cod_amount_fc,
  price_fc + cod_amount_fc AS total_fc, pay_method, payment_ref, merchant_id, created_at FROM shipments
  WHERE payment_status = 'en_attente' AND status != 'annule' ORDER BY id DESC LIMIT 200`).all()));
r.post('/shipments/:t/confirm-payment', (req, res) => {
  const { otp_hash, ...s } = confirmPayment(mustGet(req.params.t), req.user, { method: req.body.method, ref: req.body.ref });
  res.json(s);
});

r.get('/shipments', (req, res) => {
  const where = []; const p = {};
  if (req.query.status) { where.push('s.status = @status'); p.status = req.query.status; }
  if (req.query.q) { where.push('(s.tracking LIKE @q OR s.recipient_name LIKE @q OR s.recipient_phone LIKE @q OR s.sender_name LIKE @q)'); p.q = `%${req.query.q}%`; }
  if (req.query.unassigned) where.push("s.driver_id IS NULL AND s.status IN ('cree','en_agence','au_depot','echec','ramasse')");
  const rows = db.prepare(`SELECT s.id, s.tracking, s.sender_name, s.recipient_name, s.recipient_phone, s.from_commune, s.to_commune,
    s.to_lat, s.to_lng, s.size, s.express, s.price_fc, s.pay_method, s.payment_status, s.payment_ref, s.cod_amount_fc, s.status, s.shelf, s.attempts, s.created_at,
    s.pickup_agency_id, u.name driver_name, s.driver_id
    FROM shipments s LEFT JOIN users u ON u.id = s.driver_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY s.express DESC, s.id DESC LIMIT 500`).all(p);
  res.json(rows.map((x) => ({ ...x, label: STATUS_LABELS[x.status] })));
});

r.get('/shipments/:t', (req, res) => {
  const { otp_hash, ...s } = mustGet(req.params.t);
  res.json({
    ...s, label: STATUS_LABELS[s.status], due: amountDue(s),
    events: db.prepare(`SELECT e.*, u.name user_name FROM events e LEFT JOIN users u ON u.id = e.user_id
      WHERE e.shipment_id = ? ORDER BY e.id`).all(s.id).map((e) => ({ ...e, label: STATUS_LABELS[e.status] }))
  });
});

r.post('/shipments', async (req, res) => res.status(201).json(await createShipment(req.body, req.user)));

r.post('/shipments/:t/assign', (req, res) => {
  const s = mustGet(req.params.t);
  const d = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'livreur' AND active = 1").get(req.body.driver_id);
  if (s.payment_status === 'en_attente') fail(402, 'Colis non payé : confirmez d’abord le paiement');
  if (!d) fail(400, 'Livreur inconnu');
  if (!['cree', 'en_agence', 'ramasse', 'au_depot', 'echec'].includes(s.status)) fail(409, 'Ce colis ne peut plus être assigné');
  db.prepare('UPDATE shipments SET driver_id = ? WHERE id = ?').run(d.id, s.id);
  db.prepare('INSERT INTO events (shipment_id, status, note, user_id) VALUES (?, ?, ?, ?)').run(s.id, s.status, `Assigné à ${d.name}`, req.user.id);
  res.json({ ok: true });
});

r.post('/shipments/:t/status', (req, res) => {
  const s = mustGet(req.params.t);
  if (['livre', 'retire'].includes(req.body.status)) fail(400, 'La remise se fait avec le code du destinataire');
  res.json(move(s, req.body.status, req.user, { note: req.body.note || 'Changement manuel' }));
});

r.post('/shipments/:t/resend-code', limits.resend, async (req, res) => {
  const s = mustGet(req.params.t);
  if (['livre', 'retire', 'annule'].includes(s.status)) fail(409, 'Colis déjà remis ou annulé');
  // On ne connaît pas le code (il est chiffré) : on en crée un nouveau, valable 24 h.
  const otp = renewOtp(s);
  await notifyNewCode(s, otp);
  res.json({ ok: true });
});

r.post('/depot/scan', (req, res) => res.json(depotScan(mustGet(req.body.tracking), req.user)));

// ----- Personnes -----
r.get('/users', (req, res) => {
  const rows = db.prepare(`SELECT u.id, u.role, u.name, u.phone, u.zone, u.active, u.agency_id, a.name agency_name, u.created_at, u.driver_kind,
  p.license_no, p.experience_years, p.status application_status
  FROM users u LEFT JOIN agencies a ON a.id = u.agency_id LEFT JOIN driver_profiles p ON p.user_id = u.id
  WHERE u.role != 'commercant' AND COALESCE(p.status, 'valide') != 'en_attente' ORDER BY u.role, u.name`).all();
  // Manager : les livreurs et les vendeurs de SON agence seulement.
  res.json(isManager(req) ? rows.filter((u) => u.role === 'livreur' || (u.role === 'agent' && u.agency_id === req.user.agency_id)) : rows);
});

// Candidatures de livreurs (formulaire « Postuler »).
r.get('/applications', (req, res) => {
  const st = ['en_attente', 'valide', 'refuse'].includes(req.query.status) ? req.query.status : 'en_attente';
  res.json(db.prepare(`SELECT p.*, u.name full_name, u.phone, u.driver_kind FROM driver_profiles p JOIN users u ON u.id = p.user_id
    WHERE p.status = ? ORDER BY p.created_at`).all(st));
});
r.post('/applications/:id', (req, res) => {
  const out = decide(Number(req.params.id), req.body.decision, req.user.id, req.body.zone);
  const u = db.prepare('SELECT id, name FROM users WHERE id = ?').get(Number(req.params.id));
  log(req.user, 'candidature_livreur', { entity: 'user', entity_id: u?.id, detail: `${u?.name || ''} : ${req.body.decision === 'valide' ? 'validée' : 'refusée'}` });
  res.json(out);
});
r.post('/users', async (req, res) => {
  const { role, name, phone, password, zone } = req.body;
  let agency_id = req.body.agency_id ? Number(req.body.agency_id) : null;
  if (!['livreur', 'agent', 'manager', 'admin'].includes(role)) fail(400, 'Rôle invalide');
  // Manager : il crée des livreurs et des vendeurs (agents) de SA propre agence, jamais un manager ni un admin.
  if (isManager(req)) {
    if (!['livreur', 'agent'].includes(role)) fail(403, 'Accès refusé : seul le propriétaire crée un manager ou un administrateur');
    if (role === 'agent') {
      if (agency_id && agency_id !== req.user.agency_id) fail(403, 'Accès refusé : vous créez des vendeurs pour votre agence seulement');
      agency_id = req.user.agency_id;
    }
  }
  const ROLE_LABEL = { livreur: 'livreur', agent: 'vendeur (agent)', manager: 'manager', admin: 'administrateur' };
  // Livreur ajouté par le bureau : mêmes champs que la candidature, validé tout de suite.
  if (role === 'livreur') {
    const id = await createDriver(req.body, { validated: true, by: req.user.id, zone });
    const u = db.prepare('SELECT name, phone FROM users WHERE id = ?').get(id);
    log(req.user, 'compte_creation', { entity: 'user', entity_id: id, detail: `${u?.name || ''} (${u?.phone || ''}) · rôle livreur` });
    return res.status(201).json({ id });
  }
  if (!name || !phone) fail(400, 'Nom et téléphone obligatoires');
  checkPassword(password);
  if (['agent', 'manager'].includes(role) && !agency_id) fail(400, role === 'manager' ? 'Choisissez l’agence du manager' : 'Choisissez l’agence de l’agent');
  if (agency_id && !db.prepare('SELECT 1 FROM agencies WHERE id = ?').get(agency_id)) fail(400, 'Agence inconnue');
  if (db.prepare('SELECT 1 FROM users WHERE phone = ?').get(normPhone(phone))) fail(409, 'Ce numéro a déjà un compte');
  const id = db.prepare('INSERT INTO users (role, name, phone, password_hash, agency_id, zone) VALUES (?, ?, ?, ?, ?, ?)')
    .run(role, String(name).trim(), normPhone(phone), await hash(password), ['agent', 'manager'].includes(role) ? agency_id : null, zone || null).lastInsertRowid;
  const ag = agency_id ? db.prepare('SELECT name FROM agencies WHERE id = ?').get(agency_id)?.name : null;
  log(req.user, 'compte_creation', { entity: 'user', entity_id: id, agency_id, detail: `${String(name).trim()} (${normPhone(phone)}) · rôle ${ROLE_LABEL[role]}${ag ? ` · agence ${ag}` : ''}` });
  res.status(201).json({ id });
});
r.patch('/users/:id', async (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id) || fail(404, 'Introuvable');
  // Manager : seulement bloquer / débloquer un vendeur (agent) de SA propre agence.
  if (isManager(req)) {
    if (u.role !== 'agent' || u.agency_id !== req.user.agency_id) fail(403, 'Accès refusé : vous gérez seulement les vendeurs de votre agence');
    if (Object.keys(req.body).some((k) => k !== 'active')) fail(403, 'Accès refusé : vous pouvez seulement bloquer ou débloquer ce vendeur');
  }
  if (u.id === req.user.id && req.body.active === false) fail(400, 'Vous ne pouvez pas désactiver votre propre compte');
  if (u.role === 'admin' && u.id !== req.user.id && req.body.password) fail(403, 'Le mot de passe d’un autre administrateur se change seulement par lui-même');
  if (u.role === 'admin' && req.body.active === false
      && db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND active = 1 AND id != ?").get(u.id).n === 0) fail(400, 'Impossible de désactiver le dernier administrateur');
  if (req.body.active && db.prepare("SELECT 1 FROM driver_profiles WHERE user_id = ? AND status != 'valide'").get(u.id)) fail(409, 'Validez d’abord la candidature de ce livreur');
  if ('active' in req.body) db.prepare('UPDATE users SET active = ? WHERE id = ?').run(req.body.active ? 1 : 0, u.id);
  if ('driver_kind' in req.body) {
    if (!['salarie', 'independant'].includes(req.body.driver_kind)) fail(400, 'Type de chauffeur : salarié ou indépendant');
    db.prepare('UPDATE users SET driver_kind = ? WHERE id = ?').run(req.body.driver_kind, u.id);
  }
  if (req.body.password) {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hash(checkPassword(req.body.password)), u.id);
    revokeAllFor(u.id);
  }
  if (req.body.active === false) revokeAllFor(u.id);
  if ('zone' in req.body) db.prepare('UPDATE users SET zone = ? WHERE id = ?').run(req.body.zone || null, u.id);
  const who = `${u.name} (${u.role})`;
  if ('active' in req.body && !!req.body.active !== !!u.active) log(req.user, req.body.active ? 'compte_deblocage' : 'compte_blocage', { entity: 'user', entity_id: u.id, agency_id: u.agency_id, detail: who });
  if (req.body.password) log(req.user, 'compte_mot_de_passe', { entity: 'user', entity_id: u.id, detail: `${who} : nouveau mot de passe` });
  res.json({ ok: true });
});

r.get('/merchants', (req, res) => {
  const rows = db.prepare(`SELECT m.*,
  (SELECT COUNT(*) FROM shipments s WHERE s.merchant_id = m.id) shipments,
  (SELECT COALESCE(SUM(price_fc),0) FROM shipments s WHERE s.merchant_id = m.id AND s.pay_method = 'compte' AND s.shipping_paid = 0 AND s.status != 'annule') unpaid_fc
  FROM merchants m ORDER BY CASE m.status WHEN 'en_attente' THEN 0 ELSE 1 END, m.name`).all();
  // Manager : pas d'argent ni de numéros de reversement.
  res.json(isManager(req) ? rows.map(({ unpaid_fc, payout_number, payout_operator, ...m }) => m) : rows);
});
r.post('/merchants/:id/status', async (req, res) => {
  const m = db.prepare('SELECT * FROM merchants WHERE id = ?').get(req.params.id) || fail(404, 'Introuvable');
  if (!['actif', 'suspendu', 'en_attente'].includes(req.body.status)) fail(400, 'Statut invalide');
  if (isManager(req) && req.body.status !== 'actif') fail(403, 'Accès refusé : le manager valide les commerçants, seul le propriétaire les suspend');
  db.prepare('UPDATE merchants SET status = ? WHERE id = ?').run(req.body.status, m.id);
  log(req.user, 'commercant_statut', { entity: 'merchant', entity_id: m.id, detail: `${m.name} : ${m.status} → ${req.body.status}` });
  // Le compte de connexion du commerçant n'est actif que s'il est validé.
  db.prepare("UPDATE users SET active = ? WHERE merchant_id = ? AND role = 'commercant'").run(req.body.status === 'actif' ? 1 : 0, m.id);
  if (req.body.status !== 'actif') db.prepare("SELECT id FROM users WHERE merchant_id = ?").all(m.id).forEach((u) => revokeAllFor(u.id));
  if (req.body.status === 'actif' && m.status !== 'actif') {
    await notifyMerchant(m, 'Votre compte commerçant est validé', 'Votre compte commerçant est validé. Vous pouvez créer vos envois.');
  }
  res.json({ ok: true });
});
// Le commerçant paie ses envois « sur compte » (facture de la semaine).
r.post('/merchants/:id/settle-shipping', (req, res) => {
  const n = db.prepare("UPDATE shipments SET shipping_paid = 1 WHERE merchant_id = ? AND pay_method = 'compte' AND shipping_paid = 0 AND status != 'annule'")
    .run(req.params.id).changes;
  res.json({ settled: n });
});

// ----- Tarifs et réglages -----
r.get('/rates', (_req, res) => res.json({
  rates: db.prepare('SELECT * FROM rates ORDER BY zone, CASE size WHEN \'petit\' THEN 0 WHEN \'moyen\' THEN 1 ELSE 2 END').all(),
  // Jamais renvoyés : le secret des sessions et le code PIN vendeur (même haché).
  settings: Object.fromEntries(db.prepare("SELECT key, value FROM settings WHERE key NOT IN ('jwt_secret', 'seller_pin_hash')").all().map((x) => [x.key, x.value])),
  seller_pin_set: !!setting('seller_pin_hash'),
  communes: db.prepare('SELECT * FROM communes ORDER BY secteur, name').all(),
  // Voyant seulement : aucun identifiant ni mot de passe SMTP n'est jamais renvoyé.
  email_configured: !!process.env.SMTP_HOST
}));
r.put('/rates', (req, res) => {
  tx(() => {
    for (const x of req.body.rates || []) {
      if (int(x.price_fc) <= 0) fail(400, 'Prix invalide');
      db.prepare('UPDATE rates SET price_fc = ? WHERE zone = ? AND size = ?').run(int(x.price_fc), int(x.zone), x.size);
    }
    const allowed = ['company_name', 'company_address', 'company_phone', 'express_supplement_fc', 'retry_fee_fc', 'insurance_pct', 'driver_share_salarie_pct', 'driver_share_independant_pct', 'relay_commission_pct',
      'base_petit_fc', 'base_moyen_fc', 'base_grand_fc', 'fuel_price_fc', 'fuel_l_per_km', 'minute_fc', 'speed_normal_kmh', 'speed_rush_kmh',
      'rush_hours', 'road_factor', 'momo_mpesa', 'momo_orange', 'momo_airtel', 'carto_api_key', 'usd_rate_fc'];
    for (let [k, v] of Object.entries(req.body.settings || {})) {
      if (k === 'usd_rate_fc') { // taux du jour, le même que celui de la caisse
        if (v === '' || v === null) continue;
        const n = Math.round(Number(v));
        if (!Number.isFinite(n) || n < 100 || n > 100000) fail(400, 'Taux du jour invalide : 1 $ = … FC (entre 100 et 100 000)');
        v = String(n);
      }
      if (allowed.includes(k)) db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));
    }
    for (const c of req.body.communes || []) db.prepare('UPDATE communes SET secteur = ? WHERE name = ?').run(String(c.secteur), c.name);
  })();
  res.json({ ok: true });
});

// ----- Agences, points relais, franchises -----
r.get('/agencies', (req, res) => {
  if (isManager(req)) return res.json(db.prepare('SELECT id, name, kind, commune, address, email, phone, active FROM agencies WHERE id = ?').all(req.user.agency_id)); // la sienne seulement
  res.json(db.prepare(`SELECT a.*,
  (SELECT COALESCE(SUM(total_fc),0) FROM sales x WHERE x.agency_id = a.id AND date(x.created_at) = date('now')) sales_today_fc,
  (SELECT COUNT(*) FROM shipments s WHERE s.agency_id = a.id AND s.status = 'disponible_agence') waiting
  FROM agencies a ORDER BY a.name`).all());
});
// Coordonnées de l'agence : adresse complète, e-mail, téléphone (vérifiés, vides acceptés).
function agencyContact(b) {
  const out = {};
  if ('address' in b) { const v = String(b.address ?? '').trim(); if (v.length > 200) fail(400, 'Adresse trop longue (200 caractères au plus)'); out.address = v || null; }
  if ('email' in b) {
    const v = String(b.email ?? '').trim().toLowerCase();
    if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) fail(400, 'E-mail de l’agence invalide (ex. agence@exemple.com)');
    out.email = v.slice(0, 120) || null;
  }
  if ('phone' in b) {
    const v = String(b.phone ?? '').trim();
    if (v && (!/^[+\d\s().-]{9,20}$/.test(v) || v.replace(/\D/g, '').length < 9)) fail(400, 'Téléphone de l’agence invalide (au moins 9 chiffres)');
    out.phone = v || null;
  }
  return out;
}
r.post('/agencies', (req, res) => {
  const b = req.body;
  if (!b.name || !['agence', 'relais', 'franchise'].includes(b.kind)) fail(400, 'Nom et type obligatoires');
  const c = agencyContact({ address: b.address, email: b.email, phone: b.phone });
  const id = tx(() => {
    const aid = db.prepare('INSERT INTO agencies (name, kind, commune, address, email, phone, lat, lng, commission_pct) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(b.name, b.kind, b.commune || null, c.address, c.email, c.phone, Number(b.lat) || null, Number(b.lng) || null, Number(b.commission_pct) || 0).lastInsertRowid;
    for (const p of db.prepare('SELECT id FROM products WHERE is_service = 0').all()) db.prepare('INSERT INTO stock (agency_id, product_id, qty) VALUES (?, ?, 0)').run(aid, p.id);
    return aid;
  })();
  res.status(201).json({ id });
});
r.patch('/agencies/:id', (req, res) => {
  const a = db.prepare('SELECT * FROM agencies WHERE id = ?').get(req.params.id) || fail(404, 'Agence introuvable');
  const CONTACT = ['address', 'email', 'phone'];
  // Manager : adresse, e-mail et téléphone de SA propre agence seulement (pas le nom, le type, la commune, la commission).
  if (isManager(req)) {
    if (a.id !== req.user.agency_id) fail(403, 'Accès refusé : vous modifiez seulement votre agence');
    if (Object.keys(req.body).some((k) => !CONTACT.includes(k))) fail(403, 'Accès refusé : vous changez seulement l’adresse, l’e-mail et le téléphone de votre agence');
  }
  const c = agencyContact(req.body);
  const fields = ['name', 'kind', 'commune', 'lat', 'lng', 'commission_pct', 'active'].filter((k) => k in req.body);
  tx(() => {
    for (const k of fields) db.prepare(`UPDATE agencies SET ${k} = ? WHERE id = ?`).run(typeof req.body[k] === 'boolean' ? Number(req.body[k]) : req.body[k], a.id);
    const changed = Object.keys(c).filter((k) => String(c[k] ?? '') !== String(a[k] ?? ''));
    for (const k of changed) db.prepare(`UPDATE agencies SET ${k} = ? WHERE id = ?`).run(c[k], a.id);
    const L = { address: 'adresse', email: 'e-mail', phone: 'téléphone' };
    if (changed.length) log(req.user, 'agence_coordonnees', { entity: 'agency', entity_id: a.id, agency_id: a.id,
      detail: `${a.name} : ${changed.map((k) => `${L[k]} ${a[k] || '—'} → ${c[k] || '—'}`).join(' · ')}` });
  })();
  res.json({ ok: true });
});

// ----- Articles et services (avec code-barres, photo, prix d'achat, seuil d'alerte) -----
const PHOTO_DIR = path.join(dataDir, 'product-photos');
const photoUpload = multer({
  storage: multer.diskStorage({ destination: PHOTO_DIR, filename: (_q, _f, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}.img`) }),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_q, f, cb) => cb(null, /^image\/(jpeg|png|webp|heic|heif)$/.test(f.mimetype))
});
const dropPhoto = (name) => { if (name && /^[\w.-]+$/.test(name)) fs.unlink(path.join(PHOTO_DIR, name), () => {}); };
const PRODUCT_COLS = 'p.id, p.name, p.category, p.price_fc, p.is_service, p.active, p.barcode, p.purchase_price_fc, p.photo_url, p.min_stock, p.description, p.discount_pct, p.agency_id';
r.get('/products', (req, res) => {
  if (isManager(req)) {
    const aid = req.user.agency_id; // le manager voit le catalogue de SON agence et le stock de SON agence
    // Le manager voit le prix et la remise de SON agence seulement.
    return res.json({
      products: db.prepare(`SELECT ${PRODUCT_COLS} FROM products p WHERE p.agency_id IS NULL OR p.agency_id = ? ORDER BY p.category, p.name`).all(aid)
        .map((p) => ({ ...p, ...agencyPrice(p, aid) })),
      stock: db.prepare('SELECT * FROM stock WHERE agency_id = ?').all(aid), agency_id: aid
    });
  }
  // Propriétaire : tous les prix, agence par agence ; « gap » = le prix ou la remise n'est pas le même partout.
  const products = db.prepare(`SELECT ${PRODUCT_COLS} FROM products p ORDER BY p.category, p.name`).all().map((p) => {
    const prices = pricesOf(p);
    return { ...p, prices, gap: new Set(prices.map((x) => `${x.price_fc}|${x.discount_pct}`)).size > 1 };
  });
  res.json({ products, stock: db.prepare('SELECT * FROM stock').all() });
});
// Le manager modifie seulement les articles de SON agence (un article commun change le prix de toutes les agences).
const managerOwns = (req, p) => {
  if (isManager(req) && p.agency_id !== req.user.agency_id)
    fail(403, p.agency_id ? 'Accès refusé : article d’une autre agence' : 'Accès refusé : article commun à toutes les agences, seul le propriétaire le modifie');
};
const pctTxt = (n) => `${String(Number(n || 0)).replace('.', ',')} %`;
// Nom du produit trouvé en ligne (Open Food Facts, gratuit). Ne renvoie JAMAIS d'erreur : { found: false } au pire.
r.get('/products/lookup/:code', limits.lookup, async (req, res) => {
  let code = null;
  try { code = cleanBarcode(req.params.code); } catch { /* code bizarre */ }
  res.json(code ? await lookupBarcode(code) : { found: false });
});
r.get('/products/barcode/:code', (req, res) => {
  const p = db.prepare(`SELECT ${PRODUCT_COLS} FROM products p WHERE p.barcode = ?`).get(cleanBarcode(req.params.code));
  if (!p) fail(404, 'Produit introuvable — vérifiez le code ou ajoutez le produit');
  res.json(p);
});
function productFields(b, partial) {
  const out = {};
  const has = (k) => !partial || k in b;
  if (has('name')) { const v = String(b.name ?? '').trim(); if (!v) fail(400, 'Nom obligatoire'); out.name = v.slice(0, 120); }
  if (has('category')) { const v = String(b.category ?? '').trim(); if (!v) fail(400, 'Catégorie obligatoire'); out.category = v.slice(0, 60); }
  if (has('price_fc')) { if (int(b.price_fc) <= 0) fail(400, 'Prix de vente obligatoire'); out.price_fc = int(b.price_fc); }
  if ('purchase_price_fc' in b) { if (int(b.purchase_price_fc) < 0) fail(400, 'Prix d’achat invalide'); out.purchase_price_fc = int(b.purchase_price_fc); }
  if ('min_stock' in b) { if (int(b.min_stock) < 0) fail(400, 'Seuil d’alerte invalide'); out.min_stock = int(b.min_stock); }
  if ('description' in b) out.description = String(b.description ?? '').trim().slice(0, 500) || null;
  if ('barcode' in b) out.barcode = cleanBarcode(b.barcode);
  if ('is_service' in b) out.is_service = b.is_service ? 1 : 0;
  if ('active' in b) out.active = b.active ? 1 : 0;
  if ('discount_pct' in b) {
    const v = Number(String(b.discount_pct ?? 0).replace(',', '.'));
    if (!Number.isFinite(v) || v < 0 || v > 100) fail(400, 'Remise invalide : entre 0 et 100 %');
    out.discount_pct = Math.round(v * 100) / 100;
  }
  return out;
}
const barcodeTaken = (code, id = 0) => code && db.prepare('SELECT name FROM products WHERE barcode = ? AND id != ?').get(code, id);
r.post('/products', (req, res) => {
  const b = req.body;
  if (!b.name || !b.category || int(b.price_fc) <= 0) fail(400, 'Nom, catégorie et prix obligatoires');
  const f = productFields(b, false);
  const dup = barcodeTaken(f.barcode); if (dup) fail(409, `Ce code-barres est déjà utilisé par « ${dup.name} »`);
  const initial = int(b.initial_qty);
  if (initial < 0 || initial > 100000) fail(400, 'Stock initial invalide');
  const id = tx(() => {
    const own = isManager(req) ? req.user.agency_id : null;
    if (own && int(b.agency_id) && int(b.agency_id) !== own) fail(403, 'Accès refusé : vous gérez le stock de votre agence seulement');
    const pid = db.prepare(`INSERT INTO products (name, category, price_fc, is_service, barcode, purchase_price_fc, min_stock, description, discount_pct, agency_id)
      VALUES (@name, @category, @price_fc, @is_service, @barcode, @purchase_price_fc, @min_stock, @description, @discount_pct, @agency_id)`)
      .run({ is_service: 0, barcode: null, purchase_price_fc: 0, min_stock: 5, description: null, discount_pct: 0, ...f, agency_id: own }).lastInsertRowid;
    const prod = { id: pid, name: f.name };
    log(req.user, 'produit_creation', { product: prod, entity: 'product', entity_id: pid,
      detail: `${f.name} · ${f.category} · prix ${fcTxt(f.price_fc)}${f.purchase_price_fc ? ` · achat ${fcTxt(f.purchase_price_fc)}` : ''} · remise ${pctTxt(f.discount_pct)}${own ? ' · article de l’agence' : ''}` });
    if (!f.is_service) {
      for (const a of db.prepare('SELECT id FROM agencies').all()) db.prepare('INSERT INTO stock (agency_id, product_id, qty) VALUES (?, ?, 0)').run(a.id, pid);
      if (initial) {
        // Le stock initial va dans l'agence du manager, de l'administrateur, ou l'agence choisie.
        const aid = own || int(b.agency_id) || req.user.agency_id || db.prepare('SELECT id FROM agencies WHERE active = 1 ORDER BY id').get()?.id;
        if (!db.prepare('SELECT 1 FROM agencies WHERE id = ?').get(aid)) fail(400, 'Choisissez l’agence du stock initial');
        db.prepare('UPDATE stock SET qty = ? WHERE agency_id = ? AND product_id = ?').run(initial, aid, pid);
        log(req.user, 'stock_reception', { product: prod, entity: 'stock', agency_id: aid, detail: `Stock initial : 0 → ${initial} (+${initial})` });
      }
    }
    return pid;
  })();
  res.status(201).json({ id });
});
r.patch('/products/:id', (req, res) => {
  const p = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id) || fail(404, 'Article introuvable');
  const f = productFields(req.body, true);
  const PRICE = ['price_fc', 'discount_pct'];
  // Prix et remise : PAR AGENCE. Le manager → son agence seulement (même pour un article commun).
  // Le propriétaire → une agence (agency_id) ou, sans agence, toutes les agences d'un coup.
  const priceKeys = PRICE.filter((k) => k in f);
  const mgr = isManager(req);
  const target = mgr ? req.user.agency_id : (req.body.agency_id ? Number(req.body.agency_id) : null);
  if (mgr && p.agency_id && p.agency_id !== target) fail(403, 'Accès refusé : article d’une autre agence');
  if (target && !mgr && !db.prepare('SELECT 1 FROM agencies WHERE id = ?').get(target)) fail(400, 'Agence inconnue');
  if (target && p.agency_id && p.agency_id !== target) fail(400, 'Cet article n’est vendu que dans une autre agence');
  const others = Object.keys(f).filter((k) => !PRICE.includes(k));
  if (mgr && !p.agency_id && others.some((k) => k !== 'is_service' && String(f[k] ?? '') !== String(p[k] ?? '')))
    fail(403, 'Accès refusé : article commun à toutes les agences ; vous changez seulement son prix et sa remise dans votre agence');
  const dup = barcodeTaken(f.barcode, p.id); if (dup) fail(409, `Ce code-barres est déjà utilisé par « ${dup.name} »`);
  const keys = others.filter((k) => k !== 'is_service' && String(f[k] ?? '') !== String(p[k] ?? ''));
  const agName = (id) => db.prepare('SELECT name FROM agencies WHERE id = ?').get(id)?.name || `agence ${id}`;
  let gaps = [];
  tx(() => {
    const prod = { id: p.id, name: f.name || p.name };
    if (priceKeys.length) {
      const vals = Object.fromEntries(priceKeys.map((k) => [k, f[k]]));
      // Une seule agence visée (manager, ou propriétaire avec agency_id), ou toutes.
      const list = target ? [target] : pricesOf(p).map((x) => x.agency_id);
      for (const aid of list) {
        const { before, after } = setAgencyPrice(p, aid, vals, req.user.id);
        if (before.price_fc !== after.price_fc) log(req.user, 'prix', { product: prod, entity: 'product', entity_id: p.id, agency_id: aid, detail: `${agName(aid)} : prix de vente ${fcTxt(before.price_fc)} → ${fcTxt(after.price_fc)}` });
        if (before.discount_pct !== after.discount_pct) log(req.user, 'remise', { product: prod, entity: 'product', entity_id: p.id, agency_id: aid, detail: `${agName(aid)} : remise ${pctTxt(before.discount_pct)} → ${pctTxt(after.discount_pct)}` });
      }
      // Prix de base (nouvelles agences) : changé quand tout le monde change, ou pour un article d'une seule agence.
      if (!target || p.agency_id) db.prepare(`UPDATE products SET ${priceKeys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...vals, id: p.id });
      gaps = checkPriceGap(p.id); // vérification au moment du changement
    }
    if (!keys.length) return;
    db.prepare(`UPDATE products SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...f, id: p.id });
    const LBL = { name: 'nom', category: 'catégorie', purchase_price_fc: 'prix d’achat', min_stock: 'seuil d’alerte', description: 'description', barcode: 'code-barres', active: 'actif' };
    const other = keys.filter((k) => LBL[k]);
    if (other.length) log(req.user, 'produit_modification', { product: prod, entity: 'product', entity_id: p.id,
      detail: other.map((k) => {
        const v = (x) => (k === 'purchase_price_fc' ? fcTxt(x) : k === 'active' ? (x ? 'oui' : 'non') : (x ?? '—'));
        return `${LBL[k]} : ${v(p[k])} → ${v(f[k])}`;
      }).join(' · ') });
  })();
  res.json({ ok: true, price_gaps: gaps });
});
// Photo : sert à reconnaître l'article dans le stock. Visible seulement par le personnel connecté, JAMAIS publiée en ligne.
r.post('/products/:id/photo', photoUpload.single('photo'), (req, res) => {
  try {
    const p = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id) || fail(404, 'Article introuvable');
    managerOwns(req, p);
    if (!req.file) fail(400, 'Choisissez une photo (JPEG, PNG, WebP ou HEIC)');
    const type = imageType(req.file.path);
    if (!type) fail(400, 'La photo doit être une image JPEG, PNG, WebP ou HEIC');
    const name = req.file.filename.replace(/\.img$/, `.${type}`);
    fs.renameSync(req.file.path, path.join(PHOTO_DIR, name));
    req.file.path = path.join(PHOTO_DIR, name);
    db.prepare('UPDATE products SET photo_url = ? WHERE id = ?').run(name, p.id);
    dropPhoto(p.photo_url);
    res.json({ photo_url: name });
  } catch (e) { if (req.file) fs.unlink(req.file.path, () => {}); throw e; }
});
r.delete('/products/:id/photo', (req, res) => {
  const p = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id) || fail(404, 'Article introuvable');
  managerOwns(req, p);
  db.prepare('UPDATE products SET photo_url = NULL WHERE id = ?').run(p.id);
  dropPhoto(p.photo_url);
  res.json({ ok: true });
});
// Réception de marchandise dans une agence (+) ou correction (-).
r.post('/stock', (req, res) => {
  const { product_id, delta } = req.body;
  const agency_id = Number(req.body.agency_id);
  if (isManager(req) && agency_id !== req.user.agency_id) fail(403, 'Accès refusé : vous gérez le stock de votre agence seulement');
  if (!db.prepare('SELECT 1 FROM agencies WHERE id = ?').get(agency_id)) fail(400, 'Agence inconnue');
  const p = db.prepare('SELECT * FROM products WHERE id = ?').get(product_id) || fail(400, 'Article inconnu');
  if (isManager(req) && p.agency_id && p.agency_id !== req.user.agency_id) fail(403, 'Accès refusé : article d’une autre agence');
  if (!Number.isInteger(Number(delta)) || Math.abs(Number(delta)) > 100000) fail(400, 'Quantité invalide');
  const out = tx(() => {
    const before = db.prepare('SELECT qty FROM stock WHERE agency_id = ? AND product_id = ?').get(agency_id, p.id)?.qty ?? 0;
    db.prepare(`INSERT INTO stock (agency_id, product_id, qty) VALUES (?, ?, ?)
      ON CONFLICT(agency_id, product_id) DO UPDATE SET qty = qty + excluded.qty`).run(agency_id, p.id, int(delta));
    const row = db.prepare('SELECT * FROM stock WHERE agency_id = ? AND product_id = ?').get(agency_id, p.id);
    const d = int(delta);
    log(req.user, d >= 0 ? 'stock_reception' : 'stock_correction', { product: p, entity: 'stock', agency_id,
      detail: `${d >= 0 ? 'Réception' : 'Correction'} : ${before} → ${row.qty} (${d >= 0 ? '+' : ''}${d})` });
    return row;
  })();
  res.json(out);
});

// ----- Caisse du soir -----
// Argent encore entre les mains des livreurs et des agences.
r.get('/cash', (_req, res) => {
  const open = db.prepare(`SELECT holder_type, holder_id,
    SUM(CASE WHEN method = 'cash' THEN amount_fc ELSE 0 END) cash_fc,
    SUM(CASE WHEN method NOT IN ('cash','usd') THEN amount_fc ELSE 0 END) mobile_fc,
    ROUND(SUM(CASE WHEN method = 'usd' THEN COALESCE(amount_usd,0) ELSE 0 END), 2) usd,
    COUNT(DISTINCT shipment_id) shipments
    FROM cash WHERE closing_id IS NULL GROUP BY holder_type, holder_id`).all();
  // Chaque livreur a le taux de SON type (salarié ou indépendant).
  const pct = { salarie: Number(setting('driver_share_salarie_pct', 0)), independant: Number(setting('driver_share_independant_pct', 0)) };
  const rows = open.map((o) => {
    const h = o.holder_type === 'livreur'
      ? db.prepare('SELECT name FROM users WHERE id = ?').get(o.holder_id)
      : db.prepare('SELECT name FROM agencies WHERE id = ?').get(o.holder_id);
    return { ...o, name: h?.name || '?' };
  });
  const drivers = db.prepare(`SELECT u.id, u.name, u.driver_kind, COUNT(s.id) delivered, COALESCE(SUM(s.price_fc),0) port_fc
    FROM users u LEFT JOIN shipments s ON s.driver_id = u.id AND s.status = 'livre' AND date(s.delivered_at) = date('now')
    WHERE u.role = 'livreur' AND u.active = 1 GROUP BY u.id ORDER BY u.name`).all()
    .map((d) => {
      const rate = pct[d.driver_kind] ?? pct.salarie;
      return { ...d, share_pct: rate, share_fc: Math.round(d.port_fc * rate / 100) };
    });
  const closings = db.prepare(`SELECT c.*, CASE c.holder_type WHEN 'livreur' THEN (SELECT name FROM users WHERE id = c.holder_id)
    ELSE (SELECT name FROM agencies WHERE id = c.holder_id) END name FROM closings c WHERE c.day = ? ORDER BY c.id DESC`).all(today());
  res.json({ open: rows, drivers, closings });
});

r.post('/cash/close', (req, res) => res.json(closeCash(req.body.holder_type, int(req.body.holder_id), int(req.body.given_cash_fc), req.body.note, req.user)));

export function closeCash(holderType, holderId, given, note, user) {
  if (!['livreur', 'agence'].includes(holderType)) fail(400, 'Type invalide');
  return tx(() => {
    const rows = db.prepare('SELECT * FROM cash WHERE holder_type = ? AND holder_id = ? AND closing_id IS NULL').all(holderType, holderId);
    if (!rows.length) fail(409, 'Rien à remettre');
    const expected = rows.filter((x) => x.method === 'cash').reduce((s, x) => s + x.amount_fc, 0);
    const mobile = rows.filter((x) => !['cash', 'usd'].includes(x.method)).reduce((s, x) => s + x.amount_fc, 0);
    const dollars = Math.round(rows.filter((x) => x.method === 'usd').reduce((s, x) => s + (x.amount_usd || 0), 0) * 100) / 100;
    const id = db.prepare(`INSERT INTO closings (holder_type, holder_id, day, expected_cash_fc, given_cash_fc, mobile_fc, gap_fc, note, validated_by, usd_received)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(holderType, holderId, today(), expected, given, mobile, given - expected, note || null, user.id, dollars).lastInsertRowid;
    db.prepare(`UPDATE cash SET closing_id = ? WHERE id IN (${rows.map(() => '?').join(',')})`).run(id, ...rows.map((x) => x.id));
    const holder = holderType === 'agence' ? db.prepare('SELECT name FROM agencies WHERE id = ?').get(holderId)?.name : db.prepare('SELECT name FROM users WHERE id = ?').get(holderId)?.name;
    log(user, 'cloture_caisse', { entity: 'closing', entity_id: id, agency_id: holderType === 'agence' ? holderId : null,
      detail: `${holderType === 'agence' ? 'Agence' : 'Livreur'} ${holder || holderId} : attendu ${fcTxt(expected)}, remis ${fcTxt(given)}, écart ${fcTxt(given - expected)}${dollars ? `, dollars ${dollars} $` : ''}, Mobile Money ${fcTxt(mobile)}` });
    return db.prepare('SELECT * FROM closings WHERE id = ?').get(id);
  })();
}

// ----- Reversements aux commerçants -----
r.get('/payouts', (_req, res) => res.json({
  due: db.prepare(`SELECT m.id merchant_id, m.name, m.payout_operator, m.payout_number, COUNT(p.id) shipments, SUM(p.amount_fc) amount_fc,
    MIN(p.created_at) oldest FROM payouts p JOIN merchants m ON m.id = p.merchant_id WHERE p.status = 'a_reverser'
    GROUP BY m.id ORDER BY oldest`).all(),
  recent: db.prepare(`SELECT p.reference, m.name, SUM(p.amount_fc) amount_fc, p.paid_at FROM payouts p JOIN merchants m ON m.id = p.merchant_id
    WHERE p.status = 'reverse' GROUP BY p.reference, m.id ORDER BY p.paid_at DESC LIMIT 30`).all()
}));
r.post('/payouts/pay', async (req, res) => {
  const { merchant_id, reference } = req.body;
  if (!reference) fail(400, 'Indiquez la référence de la transaction Mobile Money');
  const total = db.prepare("SELECT COALESCE(SUM(amount_fc),0) v FROM payouts WHERE merchant_id = ? AND status = 'a_reverser'").get(merchant_id).v;
  if (!total) fail(409, 'Rien à reverser');
  db.prepare("UPDATE payouts SET status = 'reverse', reference = ?, paid_at = datetime('now') WHERE merchant_id = ? AND status = 'a_reverser'")
    .run(String(reference).slice(0, 80), merchant_id);
  const m = db.prepare('SELECT * FROM merchants WHERE id = ?').get(merchant_id);
  await notifyMerchant(m, 'Paiement reçu', `${total.toLocaleString('fr-FR')} FC vous ont été reversés (réf. ${reference}).`);
  res.json({ paid_fc: total });
});

// ----- Boîtes postales -----
r.get('/mailboxes', (_req, res) => res.json(db.prepare(`SELECT b.*, a.name agency_name FROM mailboxes b JOIN agencies a ON a.id = b.agency_id ORDER BY a.name, b.number`).all()));

// Journal des SMS et e-mails envoyés automatiquement.
r.get('/sms', (_req, res) => res.json(db.prepare("SELECT id, to_addr phone, message, status, created_at FROM notifications WHERE channel = 'sms' ORDER BY id DESC LIMIT 100").all()));
r.get('/notifications', (req, res) => {
  const ch = ['sms', 'email'].includes(req.query.channel) ? req.query.channel : null;
  res.json(db.prepare(`SELECT n.*, s.tracking, m.name merchant_name FROM notifications n
    LEFT JOIN shipments s ON s.id = n.shipment_id LEFT JOIN merchants m ON m.id = n.merchant_id
    ${ch ? 'WHERE n.channel = ?' : ''} ORDER BY n.id DESC LIMIT 200`).all(...(ch ? [ch] : [])));
});

// ----- Caisse au comptoir : rapports, historique -----
const PERIODS = { today: 0, week: 6, month: 29 };
const SALE_METHODS = [['cash', 'Espèces'], ['mpesa', 'M-Pesa'], ['orange', 'Orange Money'], ['airtel', 'Airtel Money'], ['carte', 'Carte bancaire'], ['usd', 'Dollars'], ['mix', 'Mixte']];
export function salesReport(period = 'today') {
  const days = PERIODS[period] ?? 0;
  const since = `date('now','-${days} day')`;
  const one = (sql) => db.prepare(sql).get();
  const s = one(`SELECT COUNT(*) transactions, COALESCE(SUM(total_fc),0) revenue FROM sales WHERE date(created_at) >= ${since}`);
  const it = one(`SELECT COALESCE(SUM(i.qty),0) sold, COALESCE(SUM(i.qty * i.unit_cost_fc),0) cogs FROM sale_items i JOIN sales x ON x.id = i.sale_id
    WHERE date(x.created_at) >= ${since}`);
  const byDay = db.prepare(`SELECT date(created_at) day, COUNT(*) transactions, SUM(total_fc) revenue_fc FROM sales
    WHERE date(created_at) >= ${since} GROUP BY day ORDER BY day`).all();
  // Tous les jours de la période, même sans vente (graphique sans trou).
  const series = [];
  for (let d = days; d >= 0; d--) {
    const day = db.prepare(`SELECT date('now', ?) d`).get(`-${d} day`).d;
    const row = byDay.find((x) => x.day === day);
    series.push({ day, transactions: row?.transactions || 0, revenue_fc: row?.revenue_fc || 0 });
  }
  // Par produit : ce que chaque article a vendu (recettes après remises, coût figé à la vente), du plus gros au plus petit.
  const byProduct = db.prepare(`SELECT p.id product_id, p.name, p.is_service, SUM(i.qty) sold,
      SUM(i.qty * i.unit_price_fc - i.discount_fc) revenue_fc, SUM(i.qty * i.unit_cost_fc) cogs_fc,
      CASE WHEN p.is_service THEN NULL ELSE (SELECT COALESCE(SUM(st.qty),0) FROM stock st JOIN agencies a ON a.id = st.agency_id
        WHERE st.product_id = p.id AND a.active = 1) END stock_left
    FROM sale_items i JOIN sales x ON x.id = i.sale_id JOIN products p ON p.id = i.product_id
    WHERE date(x.created_at) >= ${since} GROUP BY p.id HAVING sold > 0 ORDER BY revenue_fc DESC, sold DESC, p.name`).all()
    .map((x) => ({ ...x, is_service: !!x.is_service, profit_fc: grossProfit(x.revenue_fc, x.cogs_fc) }));
  return {
    period: PERIODS[period] === undefined ? 'today' : period,
    by_product: byProduct,
    // Par moyen de paiement : nombre de ventes et total (FC), même à 0.
    by_method: SALE_METHODS.map(([method, label]) => {
      const x = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(total_fc),0) t FROM sales WHERE pay_method = ? AND date(created_at) >= ${since}`).get(method);
      return { method, label, count: x.n, total_fc: x.t };
    }),
    // « dont payé en $ » : dollars apportés (ventes en $ et partie en $ des ventes mixtes) et leur valeur au taux de chaque vente.
    ...(() => { const x = db.prepare(`SELECT COALESCE(SUM(received_usd),0) usd, COALESCE(SUM(ROUND(received_usd * rate_fc)),0) fc FROM sales
        WHERE currency IN ('USD','MIX') AND date(created_at) >= ${since}`).get();
      return { usd_received: Math.round(x.usd * 100) / 100, usd_received_fc: x.fc }; })(),
    total_sales_fc: s.revenue, revenue_fc: s.revenue, transactions: s.transactions, products_sold: it.sold,
    stock_value_fc: stockValue(), cogs_fc: it.cogs, gross_profit_fc: grossProfit(s.revenue, it.cogs), by_day: series
  };
}
r.get('/report-sales', (req, res) => res.json(salesReport(req.query.period)));
// Journal d'activité : propriétaire seulement (le manager est refusé plus haut).
r.get('/journal', (req, res) => res.json({ ...searchJournal(req.query), actions: ACTIONS,
  people: db.prepare("SELECT DISTINCT j.user_id id, j.user_name name, j.user_role role FROM journal j WHERE j.user_id IS NOT NULL ORDER BY j.user_name").all() }));
r.get('/sales', (req, res) => res.json(searchSales(req.query)));
// Preuve Mobile Money d'une vente (photo de la notification) : back-office seulement, jamais publique.
r.get('/sales/:id/proof', (req, res) => sendProof(res, db.prepare('SELECT payment_proof FROM sales WHERE id = ?').get(req.params.id)));

// ----- Mode vendeur : code PIN à 4 chiffres (haché comme les mots de passe) -----
const PIN = /^\d{4}$/;
r.put('/seller-pin', limits.sensitive, async (req, res) => {
  const { pin, old_pin } = req.body || {};
  if (!PIN.test(String(pin || ''))) fail(400, 'Le code PIN doit avoir 4 chiffres');
  const cur = setting('seller_pin_hash');
  if (cur && !(await bcrypt.compare(String(old_pin || ''), cur))) fail(403, 'Ancien code PIN incorrect');
  db.prepare("INSERT INTO settings (key, value) VALUES ('seller_pin_hash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(await bcrypt.hash(String(pin), 12));
  res.json({ ok: true });
});
r.post('/seller-pin/check', limits.sensitive, async (req, res) => {
  const cur = setting('seller_pin_hash');
  if (!cur) fail(409, 'Définissez d’abord un code PIN');
  if (!(await bcrypt.compare(String(req.body?.pin || ''), cur))) fail(403, 'Code PIN incorrect');
  res.json({ ok: true });
});

// Rapport par jour sur 30 jours
r.get('/report', (_req, res) => res.json(db.prepare(`SELECT date(created_at) day, COUNT(*) shipments, SUM(price_fc) revenue_fc,
  SUM(CASE WHEN status IN ('livre','retire') THEN 1 ELSE 0 END) delivered
  FROM shipments WHERE created_at >= date('now','-30 day') AND status != 'annule' GROUP BY day ORDER BY day`).all()));

export default r;
