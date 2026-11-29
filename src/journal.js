// Journal d'activité : qui a fait quoi, quand, avec les anciennes et nouvelles valeurs.
// Ajout seulement : la base refuse toute modification ou suppression (déclencheurs SQL).
import { db } from './db.js';
import { receiptNo } from './pos.js';

export const ACTIONS = {
  vente: 'Vente', stock_reception: 'Stock : réception', stock_correction: 'Stock : correction', stock_vente: 'Stock : vente',
  produit_creation: 'Produit : création', produit_modification: 'Produit : modification', prix: 'Changement de prix', remise: 'Changement de remise',
  compte_creation: 'Compte : création', compte_blocage: 'Compte : blocage', compte_deblocage: 'Compte : déblocage', compte_mot_de_passe: 'Compte : mot de passe',
  connexion: 'Connexion', connexion_proprietaire: 'Retour au mode administrateur', cloture_caisse: 'Clôture de caisse',
  commercant_statut: 'Commerçant : statut', candidature_livreur: 'Candidature livreur', agence_coordonnees: 'Agence : coordonnées'
};
const fcTxt = (n) => `${Number(n || 0).toLocaleString('fr-FR')} FC`;
export { fcTxt, receiptNo };

/** Écrit une entrée. Ne fait jamais échouer l'action elle-même… sauf dans une transaction (alors tout ou rien). */
export function log(user, action, { product = null, entity = null, entity_id = null, agency_id = null, detail = '' } = {}) {
  db.prepare(`INSERT INTO journal (user_id, user_name, user_role, agency_id, action, product_id, product_name, entity, entity_id, detail)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(user?.id ?? null, user?.name ?? null, user?.role ?? null, agency_id ?? user?.agency_id ?? null,
    action, product?.id ?? null, product?.name ?? null, entity, entity_id, String(detail || '').slice(0, 2000));
}

export function search({ from, to, user, action, product, q, page = 1 } = {}) {
  const where = [], p = {};
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null);
  if (day(from)) { where.push('date(j.at) >= @from'); p.from = from; }
  if (day(to)) { where.push('date(j.at) <= @to'); p.to = to; }
  if (user) { where.push('j.user_id = @user'); p.user = Number(user); }
  if (action && ACTIONS[action]) { where.push('j.action = @action'); p.action = action; }
  if (product) {
    if (/^\d+$/.test(String(product))) { where.push('j.product_id = @pid'); p.pid = Number(product); }
    else { where.push('j.product_name LIKE @pname'); p.pname = `%${String(product).slice(0, 60)}%`; }
  }
  if (q) { where.push('(j.detail LIKE @q OR j.user_name LIKE @q OR j.product_name LIKE @q)'); p.q = `%${String(q).slice(0, 80)}%`; }
  const W = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const total = db.prepare(`SELECT COUNT(*) n FROM journal j ${W}`).get(p).n;
  const per = 100, pages = Math.max(1, Math.ceil(total / per)), pg = Math.min(pages, Math.max(1, Math.round(Number(page) || 1)));
  const rows = db.prepare(`SELECT j.*, a.name agency_name FROM journal j LEFT JOIN agencies a ON a.id = j.agency_id ${W}
    ORDER BY j.id DESC LIMIT ${per} OFFSET ${(pg - 1) * per}`).all(p).map((x) => ({ ...x, action_label: ACTIONS[x.action] || x.action }));
  return { rows, total, page: pg, pages };
}
