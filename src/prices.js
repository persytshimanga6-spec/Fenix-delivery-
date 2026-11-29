// Prix et remise PAR AGENCE, alerte « prix différent » et messages automatiques au manager.
// Règle : une agence sans ligne dans agency_prices vend au prix de base du produit.
import { db } from './db.js';

const fcTxt = (n) => `${Number(n || 0).toLocaleString('fr-FR')} FC`;
const pctTxt = (n) => `${String(Number(n || 0)).replace('.', ',')} %`;
const combo = (x) => `${fcTxt(x.price_fc)}${x.discount_pct ? ` (remise ${pctTxt(x.discount_pct)})` : ''}`;

/** Coordonnées de l'agence en une ligne : adresse · e-mail · téléphone (seulement ce qui est rempli). */
export const contactLine = (a) => [a.address, a.email, a.phone].map((x) => String(x || '').trim()).filter(Boolean).join(' · ');
/** Agences où le produit est vendu : toutes (article commun) ou seulement la sienne. */
export function productAgencies(p) {
  return p.agency_id ? db.prepare('SELECT id, name FROM agencies WHERE id = ?').all(p.agency_id)
    : db.prepare('SELECT id, name FROM agencies WHERE active = 1 ORDER BY id').all();
}
/** Prix et remise du produit dans une agence. */
export function agencyPrice(p, agencyId) {
  const r = db.prepare('SELECT price_fc, discount_pct FROM agency_prices WHERE agency_id = ? AND product_id = ?').get(agencyId, p.id);
  return r ? { price_fc: r.price_fc, discount_pct: Number(r.discount_pct) || 0 } : { price_fc: p.price_fc, discount_pct: Number(p.discount_pct) || 0 };
}
/** Tous les prix d'un produit : [{ agency_id, agency_name, price_fc, discount_pct }]. */
export function pricesOf(p) {
  return productAgencies(p).map((a) => ({ agency_id: a.id, agency_name: a.name, ...agencyPrice(p, a.id) }));
}
export function setAgencyPrice(p, agencyId, { price_fc, discount_pct }, userId) {
  const cur = agencyPrice(p, agencyId);
  const next = { price_fc: price_fc ?? cur.price_fc, discount_pct: discount_pct ?? cur.discount_pct };
  db.prepare(`INSERT INTO agency_prices (agency_id, product_id, price_fc, discount_pct, updated_by) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(agency_id, product_id) DO UPDATE SET price_fc = excluded.price_fc, discount_pct = excluded.discount_pct,
    updated_at = CURRENT_TIMESTAMP, updated_by = excluded.updated_by`).run(agencyId, p.id, next.price_fc, next.discount_pct, userId ?? null);
  return { before: cur, after: next };
}

// ----- Messages (chat propriétaire ↔ manager) -----
export function postMessage(managerId, from, body, auto = false) {
  return db.prepare('INSERT INTO messages (manager_id, from_user_id, from_role, from_name, body, auto) VALUES (?, ?, ?, ?, ?, ?)')
    .run(managerId, from?.id ?? null, from ? from.role : 'system', from ? from.name : 'Message automatique', String(body).slice(0, 2000), auto ? 1 : 0).lastInsertRowid;
}

/**
 * Vérifie, au moment d'un changement de prix, si le produit a le même prix et la même remise partout.
 * Prix de référence = celui de la majorité des agences (à égalité : le prix de base du produit).
 * Chaque agence différente : une alerte pour le propriétaire (page Notifications, avec le nom du manager) et un message automatique
 * à son manager (chat + alerte dans son back office). Plus d'écart → les alertes sont closes.
 */
export function checkPriceGap(productId) {
  const p = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  if (!p) return [];
  const list = pricesOf(p);
  const key = (x) => `${x.price_fc}|${Number(x.discount_pct) || 0}`;
  const counts = new Map();
  for (const x of list) counts.set(key(x), (counts.get(key(x)) || 0) + 1);
  const baseKey = key({ price_fc: p.price_fc, discount_pct: p.discount_pct });
  const max = Math.max(0, ...counts.values());
  const ref = counts.get(baseKey) === max ? baseKey : [...counts.entries()].find(([, n]) => n === max)?.[0];
  const differ = counts.size > 1 ? list.filter((x) => key(x) !== ref) : [];
  const open = db.prepare('SELECT * FROM price_alerts WHERE product_id = ? AND resolved_at IS NULL').all(p.id);
  const close = db.prepare('UPDATE price_alerts SET resolved_at = CURRENT_TIMESTAMP WHERE id = ?');
  for (const a of open) if (!differ.some((d) => d.agency_id === a.agency_id)) close.run(a.id);
  const created = [];
  const refVal = differ.length ? list.find((x) => key(x) === ref) : null;
  for (const d of differ) {
    // Nom du manager de l'agence, directement dans la notification : « agence (Jean) 1 100 FC au lieu de 1 200 FC ».
    const managers = db.prepare("SELECT name FROM users WHERE role = 'manager' AND agency_id = ? AND active = 1 ORDER BY name").all(d.agency_id).map((m) => m.name);
    const ag = db.prepare('SELECT address, email, phone FROM agencies WHERE id = ?').get(d.agency_id) || {};
    const contact = contactLine(ag);
    const message = `Prix différent : ${p.name} — ${d.agency_name}${managers.length ? ` (${managers.join(', ')})` : ''} ${combo(d)} au lieu de ${combo(refVal)}${contact ? ` · Agence : ${contact}` : ''}`;
    const cur = open.find((a) => a.agency_id === d.agency_id && !a.resolved_at);
    if (cur && cur.message === message) continue; // déjà signalé, rien de nouveau
    if (cur) close.run(cur.id);
    db.prepare('INSERT INTO price_alerts (product_id, agency_id, message) VALUES (?, ?, ?)').run(p.id, d.agency_id, message);
    for (const m of db.prepare("SELECT id FROM users WHERE role = 'manager' AND agency_id = ? AND active = 1").all(d.agency_id)) {
      postMessage(m.id, null, `${message}. Le prix de votre agence n'est pas le même que dans les autres agences : vérifiez avec le propriétaire.`, true);
    }
    created.push(message);
  }
  return created;
}
export const openAlerts = (agencyId = null) => db.prepare(`SELECT a.*, g.name agency_name, p.name product_name FROM price_alerts a
  JOIN agencies g ON g.id = a.agency_id JOIN products p ON p.id = a.product_id
  WHERE a.resolved_at IS NULL ${agencyId ? 'AND a.agency_id = ?' : ''} ORDER BY a.id DESC`).all(...(agencyId ? [agencyId] : []));
export { fcTxt, pctTxt };
