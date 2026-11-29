import { $, $$, api, esc, fc, when, toast, run, pills, fillCommunes, mapPicker, requireLogin, logout, PAY, quoteLines, POS_PAY, receiptNo, scanCode, SELLER_KEY, usd } from '/assets/app.js';

const cfg = await api('/api/config');
$$('[data-company]').forEach((e) => (e.textContent = cfg.company));
const agencyParam = new URLSearchParams(location.search).get('agency_id');
const q = (url) => (agencyParam ? `${url}${url.includes('?') ? '&' : '?'}agency_id=${agencyParam}` : url);
const A = (url, opts) => api(q('/api/agency' + url), opts);
const MONEY = ['cash', 'mpesa', 'orange', 'airtel'].map((m) => [m, PAY[m]]);

let info, cart = new Map(), salePay = 'cash', picker;
const seller = (() => { try { return localStorage.getItem(SELLER_KEY) === '1'; } catch { return false; } })();
const ship = { size: 'petit', pay_method: 'cash', mode: 'domicile', to_lat: null, to_lng: null };

const load = async () => { info = await A('/info'); $('#agencyName').textContent = info.agency.name; };

// ---------------- Vente : scan → panier → encaissement → reçu ----------------
const product = (id) => info.products.find((x) => x.id === id);
const thumb = (p, cls = '') => (p.photo_url ? `<img class="thumb ${cls}" src="/product-photos/${encodeURIComponent(p.photo_url)}" alt="" loading="lazy">` : `<span class="thumb ${cls}" aria-hidden="true">▦</span>`);
function renderCatalog() {
  const term = $('#search').value.toLowerCase();
  const cats = {};
  for (const p of info.products) if (!term || p.name.toLowerCase().includes(term) || (p.barcode || '').includes(term)) (cats[p.category] ||= []).push(p);
  $('#catalog').innerHTML = Object.entries(cats).map(([c, ps]) => `<div class="stack" style="gap:8px"><div class="label">${esc(c)}</div>
    <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(170px,1fr))">${ps.map((p) => `<button class="prod" data-add="${p.id}" ${!p.is_service && !p.qty ? 'disabled' : ''}>
      ${p.photo_url ? thumb(p, 'sm') : ''}<span>${esc(p.name)}</span><strong>${fc(p.price_fc)}</strong><small>${p.is_service ? 'Service' : `Stock : ${p.qty ?? 0}`}</small></button>`).join('')}</div></div>`).join('')
    || '<p class="muted">Aucun article</p>';
  // Ajout rapide : les articles les plus vendus ici.
  $('#quick').innerHTML = (info.frequent || []).map(product).filter(Boolean)
    .map((p) => `<button type="button" class="pill" data-add="${p.id}">+ ${esc(p.name)} (${fc(p.price_fc)})</button>`).join('');
}
const cartTotal = () => [...cart].reduce((t, [id, n]) => t + product(id).price_fc * n, 0);
function renderCart() {
  $('#cart').innerHTML = [...cart.entries()].map(([id, n]) => {
    const p = product(id);
    return `<div class="cartline"><span style="flex:1;min-width:0">${esc(p.name)}<div class="tiny muted">${fc(p.price_fc)}</div></span>
      <span class="row qty" style="gap:4px;flex-wrap:nowrap"><button data-dec="${id}" aria-label="Moins">−</button>${n}<button data-inc="${id}" aria-label="Plus">+</button></span>
      <span>${fc(p.price_fc * n)}</span><button class="ghost" data-del="${id}" aria-label="Retirer ${esc(p.name)}" title="Retirer" style="height:32px;width:32px;padding:0">🗑</button></div>`;
  }).join('') || '<p class="muted">Scannez un article ou touchez-le pour l’ajouter.</p>';
  $('#cartTotal').textContent = fc(cartTotal());
  if (!cart.size) { payOpenForCart = false; saleKey = null; }
}
function addToCart(p, { from = 'touch' } = {}) {
  const n = cart.get(p.id) || 0;
  if (!p.is_service && n + 1 > (p.qty || 0)) { banner(`Stock insuffisant : « ${p.name} » (${p.qty || 0} en stock)`, 'warn'); return false; }
  cart.set(p.id, n + 1); renderCart();
  if (from === 'scan') banner(`Ajouté : « ${p.name} » (+1)`);
  return true;
}
let bannerTimer;
function banner(text, kind = '') {
  const el = $('#scanMsg');
  el.textContent = text; el.className = `pos-banner ${kind}`;
  clearTimeout(bannerTimer); bannerTimer = setTimeout(() => el.classList.add('hidden'), 6000);
}
// Un code-barres scanné ou saisi : l'article est cherché dans le stock de CETTE agence.
async function addByCode(raw) {
  const code = String(raw || '').trim().replace(/\s+/g, '');
  if (!code) return;
  try {
    const p = await A(`/products/barcode/${encodeURIComponent(code)}`);
    const known = product(p.id);
    if (known) known.qty = p.qty; else info.products.push(p);
    // Paiement direct : l'article est ajouté et l'écran de paiement s'ouvre tout de suite.
    if (addToCart(known || p, { from: 'scan' })) openPay();
  } catch (e) { banner(e.status === 404 ? 'Produit introuvable — vérifiez le code ou ajoutez le produit' : e.message, 'err'); }
}
$('#scanBtn').onclick = async () => { const code = await scanCode(); if (code) await addByCode(code); };
$('#codeForm').onsubmit = async (e) => { e.preventDefault(); const v = $('#codeIn').value; $('#codeIn').value = ''; await addByCode(v); $('#codeIn').focus(); };
$('#search').oninput = renderCatalog;
$('#clearCart').onclick = () => { if (cart.size && confirm('Vider tout le panier ?')) { cart.clear(); payOpenForCart = false; renderCart(); } };
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-add],[data-inc],[data-dec],[data-del]');
  if (!el || !$('[data-panel=vente]').contains(el)) return;
  const id = Number(el.dataset.add || el.dataset.inc || el.dataset.dec || el.dataset.del);
  const p = product(id); if (!p) return;
  const n = cart.get(id) || 0;
  if ('add' in el.dataset || 'inc' in el.dataset) return addToCart(p);
  if ('dec' in el.dataset) n <= 1 ? cart.delete(id) : cart.set(id, n - 1);
  if ('del' in el.dataset) cart.delete(id);
  renderCart();
});

// Écran d'encaissement : remise en % réglée sur chaque produit (le vendeur ne la change pas), total, moyen de paiement, montant reçu, monnaie.
const dlg = $('#payDlg');
const num = (v) => Math.max(0, Math.round(Number(v) || 0));
let receivedTouched = false;
const MOBILE = ['mpesa', 'orange', 'airtel'];
let proofBlob = null; // photo de la notification Mobile Money (règle de l'entreprise : obligatoire)
// Photo réduite avant l'envoi (comme une photo de produit) : JPEG, 1600 px maximum, environ 5 Mo au plus.
async function compressImage(file) {
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const out = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.8));
    if (out) return out;
  } catch { /* format non lisible ici (ex. HEIC) : on envoie l'original */ }
  if (file.size > 5 * 1024 * 1024) throw new Error('Photo trop lourde (5 Mo maximum) : reprenez la photo');
  return file;
}
function showProof() {
  $('#proofPrev').innerHTML = proofBlob ? `<img src="${URL.createObjectURL(proofBlob)}" alt="Photo de la notification">` : '<span style="font-size:26px" aria-hidden="true">📷</span>';
  $('#proofT').textContent = proofBlob ? 'Changer la photo' : 'Photo de la notification';
  $('#proofS').textContent = proofBlob ? 'Preuve jointe ✓' : 'Obligatoire : photographiez le SMS de paiement sur le téléphone de l’entreprise, ou choisissez l’image';
  $('#proofX').classList.toggle('hidden', !proofBlob);
}
$('#proofFile').onchange = run(async () => {
  const f = $('#proofFile').files[0]; $('#proofFile').value = '';
  if (!f) return;
  if (!/^image\//.test(f.type)) throw new Error('Choisissez une image (photo de la notification)');
  proofBlob = await compressImage(f); showProof(); renderPay();
});
$('#proofX').onclick = (e) => { e.preventDefault(); e.stopPropagation(); proofBlob = null; showProof(); renderPay(); };
// Même calcul que le serveur : remise (FC) = quantité × prix × % ÷ 100, arrondie au franc.
function lineCalc(id) {
  const p = product(id), qty = cart.get(id) || 0, gross = qty * p.price_fc;
  const pct = Number(p.discount_pct) || 0; // remise du produit (back office)
  const discount = Math.round((gross * pct) / 100);
  return { p, qty, gross, pct, discount, net: gross - discount, err: '' };
}
function payState() {
  const lines = [...cart.keys()].map(lineCalc);
  const sub = lines.reduce((t, l) => t + l.gross, 0), discount = lines.reduce((t, l) => t + l.discount, 0), total = sub - discount;
  // Dollars : le client apporte des $, au taux du jour tapé à la caisse ; la monnaie est rendue en FC.
  const isUsd = salePay === 'usd', isMix = salePay === 'mix';
  const rate = Math.round(Number($('#usdRate').value) || 0);
  const totalUsd = rate > 0 ? Math.ceil((total / rate) * 100) / 100 : NaN;
  const raw = $('#payReceived').value;
  // Mixte : dollars × taux + francs (même calcul que le serveur).
  const mixUsd = Math.round((Number($('#mixUsd').value) || 0) * 100) / 100, mixFc = Math.round(Number($('#mixFc').value) || 0);
  const mixEmpty = $('#mixUsd').value === '' && $('#mixFc').value === '';
  const receivedUsd = isMix ? mixUsd : isUsd && raw !== '' ? Math.round(Number(raw) * 100) / 100 : NaN;
  const received = isMix ? (rate > 0 && !mixEmpty ? Math.round(mixUsd * rate) + mixFc : NaN)
    : isUsd ? (Number.isFinite(receivedUsd) && rate > 0 ? Math.round(receivedUsd * rate) : NaN) : raw === '' ? NaN : num(raw);
  let err = lines.find((l) => l.err)?.err || '';
  if (err) { /* remise refusée */ }
  else if ((isUsd || isMix) && !(rate >= 100)) err = 'Tapez le taux du jour (1 $ = … FC) avant de continuer';
  else if (isMix && (mixUsd < 0 || mixFc < 0)) err = 'Les montants apportés ne peuvent pas être négatifs';
  else if (isMix && mixEmpty) err = 'Saisissez les dollars et / ou les francs apportés';
  else if (isMix && received < total) err = `Il manque ${fc(total - received)}`;
  else if (!Number.isFinite(received)) err = isUsd ? 'Saisissez les dollars apportés par le client' : 'Saisissez le montant reçu';
  else if (received < total) err = isUsd ? `Montant apporté insuffisant : il manque ${usd(Math.ceil(((total - received) / rate) * 100) / 100)} (${fc(total - received)})`
    : `Montant reçu insuffisant : il manque ${fc(total - received)}`;
  return { lines, sub, discount, total, received, change: Number.isFinite(received) ? received - total : 0, err, isUsd, isMix, rate, totalUsd, receivedUsd, mixUsd, mixFc };
}
function renderPay() {
  const st = payState();
  $('#paySub').textContent = fc(st.sub); $('#payTotal').textContent = fc(Math.max(0, st.total));
  $('#usdBox').classList.toggle('hidden', !st.isUsd && !st.isMix);
  $('#mixBox').classList.toggle('hidden', !st.isMix); $('#payRecWrap').classList.toggle('hidden', st.isMix);
  $('#mixSum').textContent = st.isMix && Number.isFinite(st.received) ? `${usd(st.mixUsd)} (${fc(Math.round(st.mixUsd * st.rate))}) + ${fc(st.mixFc)} = ${fc(st.received)}` : '—';
  $('#usdTotal').textContent = Number.isFinite(st.totalUsd) ? `${usd(st.totalUsd)} · ${fc(st.total)}` : '—';
  $('#payRecLabel').textContent = st.isUsd ? 'Montant apporté par le client ($)' : 'Montant reçu (FC)';
  $('#payReceived').step = st.isUsd ? '0.01' : '1';
  $('#payChangeLabel').textContent = st.isUsd || st.isMix ? 'Monnaie à rendre (en FC)' : 'Monnaie à rendre';
  $('#payDiscTotal').textContent = st.discount ? `− ${fc(st.discount)}` : fc(0);
  for (const l of st.lines) {
    const row = $(`[data-line="${l.p.id}"]`); if (!row) continue;
    $('[data-disc]', row).textContent = l.discount ? `Remise ${String(l.pct).replace('.', ',')} % : − ${fc(l.discount)}` : 'Pas de remise';
    $('[data-net]', row).textContent = fc(l.net);
  }
  $('#payChange').textContent = fc(Math.max(0, st.change));
  $('#payChange').classList.toggle('bad', !!st.err && st.received < st.total);
  const pctErr = st.lines.some((l) => l.err);
  $('#payErr').textContent = st.err; $('#payErr').classList.toggle('hidden', !st.err || (!pctErr && !st.isMix && $('#payReceived').value === '' && !receivedTouched));
  const mobile = MOBILE.includes(salePay);
  const phoneOk = $('#payPhone').value.replace(/\D/g, '').length >= 9;
  const proofMissing = mobile && (!proofBlob || !phoneOk);
  $('#proofMsg').textContent = !proofBlob && !phoneOk ? 'Joignez la photo de la notification Mobile Money et tapez le téléphone du client qui a payé pour confirmer.'
    : !proofBlob ? 'Joignez la photo de la notification Mobile Money pour confirmer.' : 'Tapez le téléphone du client qui a payé (lu sur la notification) pour confirmer.';
  $('#momoBox').classList.toggle('hidden', !mobile);
  if (mobile) {
    const n = cfg.momo?.[salePay];
    $('#momoNum').innerHTML = `Numéro ${esc(PAY[salePay])} de l’entreprise : <b>${n ? esc(n) : 'non réglé (Tarifs et réglages)'}</b>`;
  }
  $('#proofMsg').classList.toggle('hidden', !proofMissing);
  $('#payGo').disabled = !!st.err || proofMissing;
  $('#payHint').textContent = salePay === 'cash' ? 'Comptez l’argent donné par le client.'
    : salePay === 'usd' ? 'Comptez les dollars donnés par le client. Vérifiez le taux du jour ; la monnaie se rend en FC.'
    : salePay === 'mix' ? 'Le client paie une partie en dollars et le reste en francs. Vérifiez le taux du jour ; la monnaie se rend en FC.'
    : salePay === 'carte' ? 'Paiement sur le terminal de carte : saisissez le montant payé.'
      : 'Vérifiez le paiement sur le téléphone de l’entreprise : saisissez le montant reçu.';
}
function setPay(v) {
  if ((v === 'usd') !== (salePay === 'usd')) { $('#payReceived').value = ''; receivedTouched = false; } // FC ↔ $ : autre unité
  salePay = v;
  if (['usd', 'mix'].includes(v) && !$('#usdRate').value && info.usd_rate_fc) $('#usdRate').value = info.usd_rate_fc; // dernier taux, à changer s'il a bougé
  if (v === 'mix') { renderPay(); (!$('#usdRate').value ? $('#usdRate') : $('#mixUsd')).focus(); return; }
  if (v === 'usd') { renderPay(); if (!$('#usdRate').value) $('#usdRate').focus(); else $('#payReceived').focus(); return; }
  // Mobile Money / carte : le client paie le montant exact (modifiable en cas de trop-perçu).
  if (!['cash', 'usd', 'mix'].includes(v) && !receivedTouched) $('#payReceived').value = payState().total;
  renderPay();
}
// Ouvre l'écran de paiement (après un scan, ou avec « Encaisser »). Remise et moyen de paiement sont gardés
// si l'on revient scanner un autre article ; le montant reçu est remis à zéro car le total a changé.
let payOpenForCart = false, paying = false, saleKey = null;
const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
function openPay() {
  if (!cart.size) return toast('Panier vide : scannez un article', true);
  if (!saleKey) saleKey = newKey(); // une clé par encaissement : un 2e envoi ne crée pas une 2e vente
  if (!payOpenForCart) { $('#mixUsd').value = ''; $('#mixFc').value = ''; }
  if (!payOpenForCart) { salePay = 'cash'; $('#usdRate').value = info.usd_rate_fc || ''; proofBlob = null; $('#payRef').value = ''; $('#payPhone').value = ''; showProof(); payOpenForCart = true; }
  $('#payLines').innerHTML = [...cart].map(([id, n]) => { const p = product(id);
    return `<div class="cartline" data-line="${id}">${thumb(p, 'sm')}<span style="flex:1;min-width:0">${esc(p.name)}<div class="tiny muted">${n} × ${fc(p.price_fc)} = ${fc(n * p.price_fc)}</div>
      <div class="tiny" data-disc></div></span>
      <strong data-net style="min-width:84px;text-align:right"></strong></div>`; }).join('');
  $('#payReceived').value = ''; receivedTouched = false;
  pills($('#payMethod'), POS_PAY, salePay, setPay);
  if (salePay !== 'cash') $('#payReceived').value = Math.max(0, payState().total);
  renderPay();
  if (!dlg.open) dlg.showModal();
  $('#payReceived').focus();
}
$('#checkout').onclick = openPay;
// « Scanner un autre article » : retour à la vente, panier gardé ; le prochain scan rouvre le paiement.
$('#payMore').onclick = () => { dlg.close(); $('#codeIn').focus(); };
$('#payReceived').oninput = () => { receivedTouched = true; renderPay(); };
$('#payPhone').oninput = () => renderPay();
$('#usdRate').oninput = () => renderPay();
$('#mixUsd').oninput = () => renderPay(); $('#mixFc').oninput = () => renderPay();
dlg.addEventListener('click', (e) => { if (e.target.closest('[data-cancel]') || e.target === dlg) dlg.close(); });
$('#payForm').onsubmit = run(async (e) => {
  e.preventDefault();
  const st = payState(); if (st.err) { receivedTouched = true; return renderPay(); }
  const mobile = MOBILE.includes(salePay);
  if (mobile && (!proofBlob || $('#payPhone').value.replace(/\D/g, '').length < 9)) return renderPay(); // règle de l'entreprise : preuve + téléphone
  if (paying) return; // double toucher : un seul envoi
  paying = true; $('#payGo').disabled = true;
  try {
    const body = { pay_method: salePay, amount_received_fc: st.received, client_key: saleKey,
      ...(st.isUsd ? { usd_rate_fc: st.rate, received_usd: st.receivedUsd } : {}),
      ...(st.isMix ? { usd_rate_fc: st.rate, received_usd: st.mixUsd, received_fc: st.mixFc } : {}), payment_ref: mobile ? $('#payRef').value.trim() : undefined, payer_phone: mobile ? $('#payPhone').value.trim() : undefined,
      items: [...cart].map(([product_id, qty]) => ({ product_id, qty })) }; // la remise vient du produit, côté serveur
    let s;
    if (mobile) {
      const fd = new FormData(); fd.append('data', JSON.stringify(body)); fd.append('proof', proofBlob, 'notification.jpg');
      s = await A('/sales', { method: 'POST', form: fd });
    } else s = await A('/sales', { method: 'POST', body });
    dlg.close();
    cart.clear(); proofBlob = null; payOpenForCart = false; saleKey = null;
    showReceipt(s); // le reçu remplace tout de suite l'écran de paiement
    renderCart();
    load().then(() => { renderCatalog(); renderCart(); }).catch(() => {});
  } finally { paying = false; $('#payGo').disabled = false; }
});

// Reçu dans la même page : n° et total d'abord (jamais d'écran vide), puis le reçu complet en dessous.
function showReceipt(s) {
  const url = q(`/api/agency/sales/${s.id}/recu`);
  $('#recuNo').textContent = `Reçu ${s.receipt_no}`;
  $('#recuSum').textContent = `Total ${fc(s.total_fc)}${s.currency === 'USD' ? ` · payé ${usd(s.received_usd)} au taux ${fc(s.rate_fc)}` : ''}${s.currency === 'MIX' ? ` · payé ${usd(s.received_usd)} + ${fc(s.received_fc)} au taux ${fc(s.rate_fc)}` : ''}${s.change_fc ? ` · monnaie à rendre ${fc(s.change_fc)}` : ''}`;
  $('#recuOpen').href = url;
  $('#recuFrame').src = url + (url.includes('?') ? '&' : '?') + 'embed=1';
  $('#recuDlg').showModal();
}
function newSale() {
  if ($('#recuDlg').open) $('#recuDlg').close();
  $('#recuFrame').src = 'about:blank';
  if (location.hash !== '#vente') location.hash = '#vente';
  renderCart(); $('#codeIn')?.focus();
}
$('#recuNew').onclick = newSale;
// « Nouvelle vente » dans le reçu lui-même
addEventListener('message', (e) => { if (e.origin === location.origin && e.data?.type === 'fenix-new-sale') newSale(); });

// ---------------- Nouvel envoi ----------------
const form = $('#ship');
fillCommunes($('#toCommune'), cfg.communes);
$('#pickupAgency').innerHTML = cfg.agencies.map((a) => `<option value="${a.id}" data-commune="${esc(a.commune || '')}">${esc(a.name)}</option>`).join('');
const quote = run(async () => {
  const f = new FormData(form);
  if (!f.get('to_commune')) return;
  const r = await api('/api/quote?detail=1', { method: 'POST', body: { from_commune: info.agency.commune, from_lat: info.agency.lat, from_lng: info.agency.lng, to_commune: f.get('to_commune'), size: ship.size,
    ...(ship.mode === 'domicile' ? { to_lat: ship.to_lat, to_lng: ship.to_lng } : { pickup_agency_id: f.get('pickup_agency_id') }),
    express: !!f.get('express'), insured: !!f.get('insured'), declared_value_fc: f.get('declared_value_fc') } });
  $('#quoteLines').innerHTML = quoteLines(r);
  $('#price').textContent = fc(r.price_fc);
});
form.oninput = quote;
$('#insured').onchange = () => $('#valueField').classList.toggle('hidden', !$('#insured').checked);
$('#pickupAgency').onchange = () => { $('#toCommune').value = $('#pickupAgency').selectedOptions[0]?.dataset.commune || ''; quote(); };
const setMode = (v) => {
  ship.mode = v;
  $('#homeFields').classList.toggle('hidden', v !== 'domicile');
  $('#agencyField').classList.toggle('hidden', v !== 'agence');
  if (v === 'agence') $('#pickupAgency').onchange();
  if (v === 'domicile' && picker) setTimeout(() => picker.map.invalidateSize(), 50);
};
pills($('#mode'), [['domicile', 'Livraison à domicile'], ['agence', 'Retrait en agence']], ship.mode, setMode);
setMode('domicile');
pills($('#size'), [['petit', 'Petit'], ['moyen', 'Moyen'], ['grand', 'Grand']], ship.size, (v) => { ship.size = v; quote(); });
pills($('#shipPay'), MONEY, ship.pay_method, (v) => { ship.pay_method = v; $('#shipRefField').classList.toggle('hidden', v === 'cash'); });
form.onsubmit = run(async (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(form));
  const body = { ...f, size: ship.size, pay_method: ship.pay_method, express: !!f.express, insured: !!f.insured };
  if (ship.pay_method === 'cash') delete body.payment_ref;
  if (ship.mode === 'domicile') { body.to_lat = ship.to_lat; body.to_lng = ship.to_lng; delete body.pickup_agency_id; } else delete body.to_landmark;
  const s = await A('/shipments', { method: 'POST', body });
  window.open('/etiquette/' + s.tracking, '_blank', 'noopener');
  toast(`Envoi ${s.tracking} enregistré · ${fc(s.price_fc)}`);
  form.reset(); $('#price').textContent = '—'; $('#quoteLines').innerHTML = '';
});

// ---------------- Paiements à confirmer ----------------
async function renderPending() {
  const rows = await A('/payments');
  $('#payCount').textContent = rows.length; $('#payCount').classList.toggle('hidden', !rows.length);
  $('#pending').innerHTML = rows.map((s) => `<tr><td>${esc(s.tracking)}<div class="tiny muted">${when(s.created_at)}</div></td>
    <td>${esc(s.sender_name)}<div class="tiny muted">${esc(s.sender_phone)}</div></td><td class="small">${esc(s.from_commune)} → ${esc(s.to_commune)}</td>
    <td><strong>${fc(s.total_fc)}</strong>${s.cod_amount_fc ? `<div class="tiny muted">livraison ${fc(s.price_fc)} + marchandise ${fc(s.cod_amount_fc)}</div>` : ''}</td><td class="small">${esc(PAY[s.pay_method] || s.pay_method)}${s.payment_ref ? `<div class="tiny">${esc(s.payment_ref)}</div>` : '<div class="tiny muted">référence pas encore reçue</div>'}</td>
    <td><button class="primary" data-confirm="${esc(s.tracking)}" data-method="${esc(s.pay_method)}">${s.pay_method === 'cash' ? 'Espèces reçues + colis déposé' : 'Paiement vérifié'}</button></td></tr>`).join('')
    || '<tr><td colspan="6" class="muted">Aucun paiement en attente.</td></tr>';
}
$('#pending').onclick = run(async (e) => {
  const b = e.target.closest('[data-confirm]'); if (!b) return;
  if (!confirm(`Confirmer le paiement de ${b.dataset.confirm} ?`)) return;
  await A(`/shipments/${encodeURIComponent(b.dataset.confirm)}/confirm-payment`, { method: 'POST', body: { method: b.dataset.method, deposit: b.dataset.method === 'cash' } });
  toast('Paiement confirmé. Le colis peut partir.'); await renderPending();
});

// ---------------- Retrait ----------------
let hPay = 'cash', hTrk = null;
function renderWaiting() {
  $('#waiting').innerHTML = info.waiting.map((s) => `<tr><td>${esc(s.tracking)}<div class="tiny muted">${when(s.created_at)}</div></td>
    <td>${esc(s.recipient_name)}<div class="tiny muted">${esc(s.recipient_phone)}</div></td><td>${s.due ? fc(s.due) : 'Rien'}</td>
    <td><button class="blue" data-hand="${esc(s.tracking)}">Remettre</button></td></tr>`).join('') || '<tr><td colspan="4" class="muted">Aucun colis en attente.</td></tr>';
}
$('#waiting').onclick = (e) => {
  const b = e.target.closest('[data-hand]'); if (!b) return;
  const s = info.waiting.find((x) => x.tracking === b.dataset.hand);
  hTrk = s.tracking; hPay = 'cash';
  $('#handover').reset(); $('#handover').classList.remove('hidden');
  $('#hTitle').textContent = s.tracking;
  $('#hInfo').innerHTML = `${esc(s.recipient_name)} · ${s.due ? `<strong>Ancien colis, à encaisser : ${fc(s.due)}</strong>` : 'Payé d’avance : rien à demander'}`;
  $('#hPayBox').classList.toggle('hidden', !s.due);
  pills($('#hPay'), MONEY, hPay, (v) => (hPay = v));
  $('[name=otp]', $('#handover')).focus();
};
$('#handover').onsubmit = run(async (e) => {
  e.preventDefault();
  await A('/handover', { method: 'POST', body: { tracking: hTrk, otp: new FormData(e.target).get('otp'), method: hPay } });
  toast('Colis remis ✓'); $('#handover').classList.add('hidden'); await load(); renderWaiting();
});

// ---------------- Réception ----------------
$('#rec').onsubmit = run(async (e) => {
  e.preventDefault();
  const t = $('#recTrk').value.trim().toUpperCase(); $('#recTrk').value = '';
  const s = await A('/shipments/' + encodeURIComponent(t));
  let r, msg;
  if (s.pickup_agency_id === info.agency.id && s.status !== 'disponible_agence') { r = await A('/receive', { method: 'POST', body: { tracking: t } }); msg = 'Disponible pour le client (SMS envoyé)'; }
  else if (info.agency.kind === 'agence') { r = await A('/depot-scan', { method: 'POST', body: { tracking: t } }); msg = `Étagère : ${r.shelf}`; }
  else throw new Error('Ce colis n’est pas pour cette agence');
  $('#recOut').innerHTML = `<div class="card" style="background:var(--orange-soft);color:var(--ink);border:1px solid var(--orange)"><div class="small">${esc(r.tracking)}</div><div style="font-size:26px;font-weight:800">${esc(msg)}</div></div>`;
  await load(); renderDeposited(); $('#recTrk').focus();
});
const renderDeposited = () => {
  $('#recHelp').textContent = info.agency.kind === 'agence'
    ? 'Dépôt central : scannez chaque colis qui arrive. Les colis à retirer ici deviennent disponibles, les autres reçoivent leur étagère.'
    : 'Point relais : scannez les colis que le livreur vous apporte pour vos clients.';
  $('#deposited').innerHTML = info.deposited.map((s) => `<li>${esc(s.tracking)} · ${esc(s.recipient_name)} → ${esc(s.to_commune)}</li>`).join('') || '<li class="muted">Aucun</li>';
};

// ---------------- Boîtes postales ----------------
const renderBoxes = () => ($('#boxes').innerHTML = info.mailboxes.map((b) => `<tr><td>${esc(b.number)}</td><td>${esc(b.holder_name)}</td><td>${esc(b.holder_phone)}</td><td>${esc(b.expires_on)}</td></tr>`).join('')
  || '<tr><td colspan="4" class="muted">Aucune boîte attribuée</td></tr>');
$('#box').onsubmit = run(async (e) => {
  e.preventDefault();
  await A('/mailboxes', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
  toast('Boîte attribuée'); e.target.reset(); await load(); renderBoxes();
});

// ---------------- Caisse ----------------
function renderCash() {
  const by = (m) => info.cash.filter((c) => (m === 'cash' ? c.method === 'cash' : !['cash', 'usd'].includes(c.method))).reduce((s, c) => s + c.total, 0);
  const dollars = info.cash.filter((c) => c.method === 'usd').reduce((s, c) => s + (c.usd || 0), 0);
  const KIND = { port: 'Envois', vente: 'Ventes', marchandise: 'Marchandise (pour commerçants)', monnaie: 'Monnaie rendue en FC (ventes en $)' };
  $('#cashSummary').innerHTML = `<div class="grid">
    <div class="kpi"><div class="label">Cash FC attendu dans la caisse</div><div class="v">${fc(by('cash'))}</div><div class="tiny muted">Espèces FC reçues − monnaie FC rendue (y compris pour les ventes en $)</div></div>
    <div class="kpi"><div class="label">Dollars dans la caisse</div><div class="v">${usd(dollars)}</div></div>
    <div class="kpi"><div class="label">Reçu en Mobile Money</div><div class="v">${fc(by('mobile'))}</div></div></div>
    <table style="margin-top:12px"><tbody>${info.cash.map((c) => `<tr><td>${esc(KIND[c.kind] || c.kind)}</td><td>${esc(PAY[c.method])}</td><td>${c.method === 'usd' ? `${usd(c.usd)} <span class="tiny muted">(${fc(c.total)})</span>` : fc(c.total)}</td></tr>`).join('')}</tbody></table>`;
  $('#sales').innerHTML = info.sales_today.map((s) => `<li><a href="${q(`/api/agency/sales/${s.id}/recu`)}" target="_blank" rel="noopener">Reçu ${receiptNo(s.id)}</a> · ${fc(s.total_fc)} · ${esc(PAY[s.pay_method])} · ${when(s.created_at)}</li>`).join('') || '<li class="muted">Aucune vente</li>';
}
$('#saleSearch').onsubmit = run(async (e) => {
  e.preventDefault();
  const r = await A('/sales?q=' + encodeURIComponent(new FormData(e.target).get('q') || ''));
  $('#saleRows').innerHTML = r.rows.map((s) => `<tr><td><a href="${q(`/api/agency/sales/${s.id}/recu`)}" target="_blank" rel="noopener">${esc(s.receipt_no)}</a></td>
    <td class="small">${when(s.created_at)}</td><td>${fc(s.total_fc)}</td><td class="small">${esc(PAY[s.pay_method] || s.pay_method)}</td></tr>`).join('')
    || '<tr><td colspan="4" class="muted">Aucune vente trouvée.</td></tr>';
});
$('#close').onsubmit = run(async (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  const r = await A('/close', { method: 'POST', body: f });
  toast(r.gap_fc ? `Caisse clôturée avec un écart de ${fc(r.gap_fc)}` : 'Caisse clôturée, aucun écart');
  e.target.reset(); await load(); renderCash();
});

// ---------------- Navigation ----------------
async function tab() {
  let t = (location.hash || '#vente').slice(1);
  if (seller && t !== 'vente') { history.replaceState(null, '', '#vente'); t = 'vente'; } // mode vendeur : la vente seulement
  $$('[data-panel]').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== t));
  await load();
  if (t === 'vente') { renderCatalog(); renderCart(); }
  if (t === 'envoi') {
    if (!picker) picker = mapPicker($('#map'), (la, ln) => { ship.to_lat = la; ship.to_lng = ln; }, info.agency.lat ? null : null);
    setTimeout(() => picker.map.invalidateSize(), 50);
  }
  if (t === 'paiements') await renderPending();
  if (t === 'retrait') renderWaiting();
  if (t === 'reception') renderDeposited();
  if (t === 'boites') renderBoxes();
  if (t === 'caisse') renderCash();
}
$('#out').onclick = (e) => { e.preventDefault(); logout(); };

// ---------------- Mode vendeur (affichage du back-office) ----------------
if (seller) {
  // Vente + Déconnexion seulement (Déconnexion reste la sortie pour le vendeur).
  $$('header nav a').forEach((a) => a.classList.toggle('hidden', a.getAttribute('href') !== '#vente' && a.id !== 'out'));
  // Le badge « Vendeur » s'affiche seulement après la connexion, selon le rôle (voir requireLogin plus bas).
}
// « Mode administrateur » : caché pour le manager et le vendeur sur la Caisse ; en Mode vendeur, caché pour tout le monde et c'est le badge « Vendeur » qui sert de sortie (PIN pour le propriétaire, identifiants du propriétaire pour le manager, rien pour le vendeur).
let me = null;
const openAdminMode = (e) => {
  e.preventDefault();
  if (!me || me.role === 'agent') return; // le vendeur ne voit jamais « Retour au mode administrateur »
  if (me?.role === 'admin') { $('#pinForm').reset(); $('#pinDlg').showModal(); $('[name=pin]', $('#pinForm')).focus(); return; }
  $('#ownerForm').reset(); $('#ownerErr').textContent = 'Accès réservé au propriétaire'; $('#ownerDlg').showModal();
};
$('#adminMode').onclick = openAdminMode;
// Badge « Mode vendeur » : même action que le bouton (PIN pour le propriétaire, identifiants du propriétaire sinon).
const badge = $('#sellerBadge');
Object.assign(badge, { title: 'Revenir au back-office', tabIndex: 0, onclick: openAdminMode });
badge.setAttribute('role', 'button'); badge.style.cursor = 'pointer';
badge.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') openAdminMode(e); };
$('#pinDlg').addEventListener('click', (e) => { if (e.target.closest('[data-cancel]')) $('#pinDlg').close(); });
$('#ownerDlg').addEventListener('click', (e) => { if (e.target.closest('[data-cancel]')) $('#ownerDlg').close(); });
$('#ownerForm').onsubmit = run(async (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  try { await api('/api/owner-switch', { method: 'POST', body: f }); }
  catch (err) { $('#ownerErr').textContent = err.message; throw err; }
  try { localStorage.removeItem(SELLER_KEY); } catch { /* rien */ }
  location.href = '/admin/';
});
$('#pinForm').onsubmit = run(async (e) => {
  e.preventDefault();
  await api('/api/admin/seller-pin/check', { method: 'POST', body: { pin: new FormData(e.target).get('pin') } });
  try { localStorage.removeItem(SELLER_KEY); } catch { /* rien */ }
  location.href = '/admin/';
});
requireLogin(['agent', 'manager', 'admin'], run(async (u) => {
  me = u;
  // « Mode administrateur » : caché pour le manager et le vendeur sur la Caisse. Seul le propriétaire en Mode vendeur le garde (sortie avec le code PIN).
  if (u.role === 'manager' || u.role === 'agent') $('#adminMode').classList.add('hidden');
  // En Mode vendeur : badge « Vendeur » (la sortie) pour le propriétaire et le manager seulement, jamais pour le vendeur.
  $('#sellerBadge').classList.toggle('hidden', !(seller && ['admin', 'manager'].includes(u.role)));
  if (u.role === 'manager' && !seller) $('#backOffice').classList.remove('hidden');
  if (u.role === 'admin' && !agencyParam) {
    const a = cfg.agencies[0];
    if (!a) throw new Error('Créez d’abord une agence dans le back office');
    location.search = '?agency_id=' + a.id; return;
  }
  window.onhashchange = run(tab); await tab();
}));
