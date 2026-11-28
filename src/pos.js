// Caisse au comptoir (POS) : calculs purs, testables sans base de données.
import fs from 'node:fs';
import { fail, MOBILE } from './logic.js';

export const POS_METHODS = ['cash', ...MOBILE, 'carte']; // Espèces, M-Pesa, Orange, Airtel, Carte bancaire (terminal externe)
const int = (v) => Math.round(Number(v) || 0);

/**
 * Encaissement : total = somme des lignes − remise ; monnaie = montant reçu − total.
 * Espèces : le montant reçu doit couvrir le total. Mobile Money / carte : le montant payé par le client
 * (vérifié sur le téléphone de l'entreprise ou le terminal) ; s'il n'est pas saisi, c'est le total.
 */
export function checkout({ subtotal, discount = 0, method, received }) {
  subtotal = int(subtotal); discount = int(discount);
  if (!POS_METHODS.includes(method)) fail(400, 'Mode de paiement invalide');
  if (subtotal <= 0) fail(400, 'Panier vide');
  if (discount < 0) fail(400, 'Remise invalide');
  if (discount > subtotal) fail(400, 'La remise dépasse le montant du panier');
  const total = subtotal - discount;
  const got = received === undefined || received === null || received === '' ? total : int(received);
  if (got < total) fail(400, `Montant reçu insuffisant : il manque ${(total - got).toLocaleString('fr-FR')} FC`);
  return { subtotal, discount, total, received: got, change: got - total };
}

/** Numéro de reçu affiché : #000001, +1 à chaque vente. */
export const receiptNo = (id) => `#${String(id).padStart(6, '0')}`;

/** Recherche dans l'historique : « #000012 », « 12 », « 2026-11-28 » ou « 28/11/2026 ». */
export function parseSaleQuery(q) {
  const s = String(q || '').trim();
  if (!s) return {};
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return { day: s };
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return { day: `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` };
  m = s.match(/^#?0*(\d+)$/);
  if (m) return { id: Number(m[1]) };
  return { none: true };
}

/** Stock bas : quantité au seuil d'alerte ou en dessous. */
export const isLowStock = (qty, min) => Number(qty) <= Number(min ?? 5);

/** Bénéfice brut = chiffre d'affaires − coût d'achat des articles vendus. */
export const grossProfit = (revenue, cogs) => int(revenue) - int(cogs);

/** Code-barres normalisé (chiffres et lettres, sans espaces). */
export function cleanBarcode(v) {
  const s = String(v ?? '').trim().replace(/\s+/g, '');
  if (!s) return null;
  if (!/^[A-Za-z0-9\-.]{3,40}$/.test(s)) fail(400, 'Code-barres invalide');
  return s;
}

// ----- Code-barres Code 128 (jeu B) en SVG, pour le reçu (lisible par les scanners) -----
const C128 = ['212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', '221312', '231212', '112232', '122132',
  '122231', '113222', '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112',
  '322211', '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', '231113', '231311', '112133', '112331',
  '132131', '113123', '113321', '133121', '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311',
  '332111', '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114', '122411', '142112',
  '142211', '241211', '221114', '413111', '241112', '134111', '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211',
  '212141', '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141', '114131', '311141', '411131', '211412',
  '211214', '211232', '2331112'];
export function code128Svg(text, { height = 48, module = 2 } = {}) {
  const codes = [104, ...[...String(text)].map((c) => {
    const v = c.charCodeAt(0) - 32;
    if (v < 0 || v > 94) fail(400, 'Caractère non imprimable dans le code-barres');
    return v;
  })];
  const check = codes.reduce((s, c, i) => s + c * (i || 1), 0) % 103;
  const pattern = [...codes, check, 106].map((c) => C128[c]).join('');
  let x = 10 * module, bars = '';
  [...pattern].forEach((w, i) => { const width = Number(w) * module; if (i % 2 === 0) bars += `<rect x="${x}" y="0" width="${width}" height="${height}"/>`; x += width; });
  const W = x + 10 * module;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${height}" width="100%" height="${height}" preserveAspectRatio="none" role="img" aria-label="Code-barres ${String(text).replace(/[<>&"]/g, '')}"><rect width="${W}" height="${height}" fill="#fff"/><g fill="#000">${bars}</g></svg>`;
}

/** Type réel d'une photo envoyée (pas seulement son type annoncé) : 'jpg' | 'png' | 'webp' | 'heic', ou null. */
export function imageType(file) {
  const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(12);
  try { fs.readSync(fd, b, 0, 12, 0); } finally { fs.closeSync(fd); }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (b.toString('latin1', 4, 8) === 'ftyp' && /^(heic|heix|mif1|msf1|hevc)$/.test(b.toString('latin1', 8, 12))) return 'heic';
  return null;
}
