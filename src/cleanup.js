// Nettoyage automatique : l'historique des notifications (SMS et e-mails) s'efface après 30 jours.
// Seulement les tables notifications et sms_log : jamais les colis, ventes, caisse, clients, vendeurs ou chauffeurs.
import { db } from './db.js';

export const NOTIF_KEEP_DAYS = 30;
const DAY_MS = 24 * 3600e3;

export function purgeNotifications(days = NOTIF_KEEP_DAYS, log = console.log) {
  const limit = `-${Math.max(1, Math.round(Number(days) || NOTIF_KEEP_DAYS))} days`;
  const run = db.transaction(() => ({
    notifications: db.prepare("DELETE FROM notifications WHERE created_at < datetime('now', ?)").run(limit).changes,
    sms_log: db.prepare("DELETE FROM sms_log WHERE created_at < datetime('now', ?)").run(limit).changes
  }));
  const n = run();
  log(`Nettoyage des notifications (plus de ${days} jours) : ${n.notifications} notification(s) et ${n.sms_log} ligne(s) SMS effacée(s).`);
  return n;
}

/** Une fois au démarrage, puis une fois par jour. */
export function startNotificationCleanup() {
  const safe = () => { try { purgeNotifications(); } catch (e) { console.error('Nettoyage des notifications impossible :', e.message); } };
  safe();
  const t = setInterval(safe, DAY_MS);
  t.unref?.();
  return t;
}
