// Caisse au comptoir (POS) : calculs purs, testables sans base de données.
import fs from 'node:fs';
import { fail, MOBILE } from './logic.js';

export const POS_METHODS = ['cash', 'usd', 'mix', ...MOBILE, 'carte']; // Espèces FC, Dollars ($), M-Pesa, Orange, Airtel, Carte bancaire (terminal externe)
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

/**
 * Remise en % décidée par le vendeur, ligne par ligne : remise (FC) = quantité × prix × % ÷ 100, arrondie au franc.
 * 0 % = pas de remise, 100 % = ligne gratuite ; au-dessus de 100 % (ou négatif) : refusé.
 */
export function discountPct(v, name = 'cet article') {
  if (v === undefined || v === null || v === '') return 0;
  const n = Number(v);
  if (!Number.isFinite(n)) fail(400, `Remise invalide pour ${name}`);
  if (n < 0) fail(400, `Remise invalide pour ${name} : le % ne peut pas être négatif`);
  if (n > 100) fail(400, `Remise de ${n} % impossible pour ${name} : maximum 100 %`);
  return Math.round(n * 100) / 100;
}
export function priceLine({ qty, price, pct = 0, name }) {
  const p = discountPct(pct, name ? `« ${name} »` : undefined);
  const gross = Math.round(Number(qty)) * Math.round(Number(price));
  const discount = Math.round((gross * p) / 100);
  return { gross, pct: p, discount, net: gross - discount };
}

/**
 * Paiement en dollars : le client apporte des $, la monnaie est rendue en FC.
 * Ex. total 140 000 FC, taux 2 800 → 50,00 $ ; apporté 100 $ = 280 000 FC → monnaie 140 000 FC.
 */
export function usdRate(v) {
  const n = Math.round(Number(v));
  if (v === undefined || v === null || v === '' || !Number.isFinite(n) || n <= 0) fail(400, 'Taux du jour obligatoire pour un paiement en $ : 1 $ = … FC');
  if (n < 100 || n > 100000) fail(400, `Taux du jour invalide : 1 $ = ${n} FC ?`);
  return n;
}
export function usdCheckout({ total, rate, receivedUsd }) {
  const r = usdRate(rate);
  const usd = Math.round(Number(receivedUsd) * 100) / 100;
  if (!Number.isFinite(usd) || usd <= 0) fail(400, 'Montant apporté en $ obligatoire');
  const receivedFc = Math.round(usd * r);
  const totalUsd = Math.ceil((total / r) * 100) / 100; // arrondi au cent supérieur
  if (receivedFc < total) fail(400, `Montant apporté insuffisant : ${usd} $ = ${receivedFc.toLocaleString('fr-FR')} FC pour un total de ${total.toLocaleString('fr-FR')} FC (${totalUsd} $)`);
  return { rate: r, receivedUsd: usd, receivedFc, totalUsd, changeFc: receivedFc - total };
}

/**
 * Paiement mixte (espèces en deux parties) : des dollars + des francs, au taux du jour ; monnaie rendue en FC.
 * Ex. taux 2 800, total 140 000 FC : 20 $ (56 000 FC) + 84 000 FC → monnaie 0 ; 20 $ + 90 000 FC → monnaie 6 000 FC.
 */
export function mixCheckout({ total, rate, receivedUsd, receivedFc }) {
  const r = usdRate(rate);
  const num = (v) => (v === undefined || v === null || v === '' ? 0 : Number(v));
  const usd = Math.round(num(receivedUsd) * 100) / 100, fcPart = Math.round(num(receivedFc));
  if (!Number.isFinite(usd) || !Number.isFinite(fcPart)) fail(400, 'Montants apportés invalides');
  if (usd < 0 || fcPart < 0) fail(400, 'Les montants apportés ne peuvent pas être négatifs');
  if (usd === 0 && fcPart === 0) fail(400, 'Saisissez les dollars et / ou les francs apportés');
  const usdFc = Math.round(usd * r), sumFc = usdFc + fcPart;
  if (sumFc < total) fail(400, `Il manque ${(total - sumFc).toLocaleString('fr-FR')} FC`);
  return { rate: r, receivedUsd: usd, usdFc, fcPart, sumFc, totalUsd: Math.ceil((total / r) * 100) / 100, changeFc: sumFc - total };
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

// ----- Nom d'un produit trouvé en ligne (Open Food Facts : base gratuite, sans clé ni compte) -----
// Seulement pour AJOUTER un produit au back-office. Jamais de prix ni de photo : ils restent saisis par Fenix.
const OFF_CATEGORIES = [ // première correspondance gagne (tags Open Food Facts → catégorie proposée, modifiable)
  [/^en:(fruit-juices|juices|fruit-based-beverages|nectars|.*-juices)$/, 'Boissons'], [/^en:(beverages|drinks|waters|sodas|carbonated-drinks|energy-drinks|teas|coffees)$/, 'Boissons'],
  [/^en:(biscuits|crackers|cookies|biscuits-and-cakes|snacks|sweet-snacks|salty-snacks|chips-and-fries|crisps)$/, 'Biscuits et snacks'],
  [/^en:(chocolates|confectioneries|candies|sweets)$/, 'Confiserie'], [/^en:(dairies|milks|cheeses|yogurts)$/, 'Produits laitiers'],
  [/^en:(breakfast-cereals|cereals-and-potatoes|cereals-and-their-products|pastas|rices|flours)$/, 'Épicerie'], [/^en:(canned-foods|condiments|sauces|spreads|oils|groceries)$/, 'Épicerie'],
  [/^en:(baby-foods|baby-milks)$/, 'Bébé'], [/^en:(cleaning-products|household|laundry|detergents|starches)$/, 'Entretien'],
  [/^en:(cosmetics|hygiene|soaps|shampoos|toothpastes|body-care)$/, 'Hygiène et beauté']
];
export function offProduct(json) {
  const p = json && (json.status === 1 || json.status === '1') ? json.product : null;
  if (!p || typeof p !== 'object') return { found: false };
  const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
  const name = clean(p.product_name_fr || p.product_name || p.generic_name_fr || p.generic_name);
  const brand = clean(String(p.brands || '').split(',')[0]);
  if (!name && !brand) return { found: false };
  // Marque + nom, sans répéter la marque si le nom la contient déjà.
  const full = !brand ? name : !name ? brand : name.toLowerCase().includes(brand.toLowerCase()) ? name : `${brand} ${name}`;
  const tags = Array.isArray(p.categories_tags) ? p.categories_tags.map(String) : [];
  const category = (tags.map((t) => OFF_CATEGORIES.find(([re]) => re.test(t))?.[1]).find(Boolean)) || null;
  const categories = clean(p.categories_fr || p.categories).split(',').map(clean).filter(Boolean).slice(0, 5);
  return { found: true, name: full.slice(0, 120), brand: brand || null, categories, category };
}
const offCache = new Map();
export async function lookupBarcode(code) {
  if (!/^\d{6,14}$/.test(String(code))) return { found: false }; // seuls les codes-barres produits (EAN, UPC) existent là-bas
  const hit = offCache.get(code);
  if (hit && Date.now() - hit.at < 24 * 3600e3) return hit.data;
  let data = { found: false }, answered = false;
  try {
    const base = (process.env.OFF_URL || 'https://world.openfoodfacts.org').replace(/\/+$/, '');
    const r = await fetch(`${base}/api/v0/product/${code}.json`, {
      headers: { 'user-agent': 'FenixDelivery/1.0', accept: 'application/json' },
      signal: AbortSignal.timeout(Number(process.env.OFF_TIMEOUT_MS) || 5000)
    });
    if (r.ok) { data = offProduct(await r.json()); answered = true; }
  } catch { data = { found: false }; } // pas d'internet, délai dépassé, réponse bizarre : on n'empêche jamais l'ajout
  if (answered) offCache.set(code, { at: Date.now(), data }); // une panne n'est pas gardée en mémoire
  if (offCache.size > 1000) offCache.delete(offCache.keys().next().value);
  return data;
}
