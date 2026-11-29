// Messages entre le propriétaire et les managers (une conversation par manager) + alertes « prix différent ».
// Propriétaire : toutes les conversations. Manager : la sienne seulement. Vendeur : refusé (403, voir server.js).
import express from 'express';
import { db } from '../db.js';
import { fail } from '../logic.js';
import { postMessage, openAlerts } from '../prices.js';

const r = express.Router();
const isOwner = (req) => req.user.role === 'admin';
// Le manager n'a accès qu'à SA conversation.
const threadOf = (req, id) => {
  const mid = Number(id);
  if (!isOwner(req) && mid !== req.user.id) fail(403, 'Accès refusé : vous écrivez seulement au propriétaire');
  const m = db.prepare("SELECT id, name, phone, agency_id, active FROM users WHERE id = ? AND role = 'manager'").get(mid) || fail(404, 'Manager introuvable');
  return m;
};
// Non lus : pour le propriétaire, ce que les managers ont écrit ; pour le manager, ce que le propriétaire (ou le système) a écrit.
const unreadSql = (owner) => (owner ? "from_role = 'manager'" : "from_role IN ('admin','system')");

r.get('/threads', (req, res) => {
  const owner = isOwner(req);
  const managers = owner
    ? db.prepare(`SELECT u.id, u.name, u.phone, u.active, a.name agency_name FROM users u LEFT JOIN agencies a ON a.id = u.agency_id WHERE u.role = 'manager' ORDER BY u.name`).all()
    : db.prepare('SELECT u.id, u.name, u.phone, u.active, a.name agency_name FROM users u LEFT JOIN agencies a ON a.id = u.agency_id WHERE u.id = ?').all(req.user.id);
  res.json(managers.map((m) => ({
    ...m,
    unread: db.prepare(`SELECT COUNT(*) n FROM messages WHERE manager_id = ? AND read_at IS NULL AND ${unreadSql(owner)}`).get(m.id).n,
    last: db.prepare('SELECT body, created_at, from_role FROM messages WHERE manager_id = ? ORDER BY id DESC LIMIT 1').get(m.id) || null
  })));
});
r.get('/unread', (req, res) => {
  const owner = isOwner(req);
  const n = db.prepare(`SELECT COUNT(*) n FROM messages WHERE read_at IS NULL AND ${unreadSql(owner)} ${owner ? '' : 'AND manager_id = ?'}`).get(...(owner ? [] : [req.user.id])).n;
  res.json({ unread: n, alerts: openAlerts(owner ? null : req.user.agency_id).length });
});
r.get('/alerts', (req, res) => res.json(openAlerts(isOwner(req) ? null : req.user.agency_id)));
r.get('/:managerId', (req, res) => {
  const m = threadOf(req, req.params.managerId);
  const rows = db.prepare('SELECT id, from_role, from_name, body, auto, created_at, read_at FROM messages WHERE manager_id = ? ORDER BY id').all(m.id);
  // Ouvrir la conversation = les messages reçus sont lus.
  db.prepare(`UPDATE messages SET read_at = CURRENT_TIMESTAMP WHERE manager_id = ? AND read_at IS NULL AND ${unreadSql(isOwner(req))}`).run(m.id);
  res.json({ manager: m, messages: rows });
});
r.post('/:managerId', (req, res) => {
  const m = threadOf(req, req.params.managerId);
  const body = String(req.body?.body ?? '').trim();
  if (!body) fail(400, 'Message vide');
  if (body.length > 2000) fail(400, 'Message trop long (2 000 caractères au plus)');
  const id = postMessage(m.id, req.user, body);
  res.status(201).json({ id });
});
export default r;
