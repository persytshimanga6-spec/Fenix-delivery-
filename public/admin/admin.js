import { $, $$, api, esc, fc, when, toast, run, badge, requireLogin, logout, PAY, PAY_STATE, KIN, fillCommunes, heatMap, heatLegend, quoteLines, addTiles, scanCode, SELLER_KEY, pills, usd } from '/assets/app.js';

// Mode vendeur : le back-office n'affiche plus que la vente au comptoir ; retour avec le code PIN.
const SELLER_AGENCY = 'fx_seller_agency';
try {
  if (localStorage.getItem(SELLER_KEY) === '1') location.replace(`/agence/?agency_id=${encodeURIComponent(localStorage.getItem(SELLER_AGENCY) || '')}#vente`);
} catch { /* stockage indisponible */ }

const cfg = await api('/api/config');
$$('[data-company]').forEach((e) => (e.textContent = cfg.company));
const view = $('#view');
const dlg = $('#dlg');
let drivers = [];
const open = (html) => { $('#dlgBody').innerHTML = html + '<button type="button" data-close>Fermer</button>'; dlg.showModal(); };
dlg.addEventListener('click', (e) => { if (e.target.closest('[data-close]') || e.target === dlg) dlg.close(); });
const driverOptions = (sel) => `<option value="">Choisir un livreur</option>` + drivers.map((d) => `<option value="${d.id}" ${d.id === sel ? 'selected' : ''}>${esc(d.name)}${d.zone ? ' · ' + esc(d.zone) : ''}</option>`).join('');
const AGENCY_KIND = { agence: 'Agence', relais: 'Point relais', franchise: 'Franchise' };

const KIND = { salarie: 'Salarié', independant: 'Indépendant' };
// Qui est connecté : le propriétaire (admin) voit tout ; le manager (gérant d'agence) voit seulement son côté.
let ME = { role: 'admin' };
const isMgr = () => ME.role === 'manager';
const MANAGER_PAGES = ['monagence', 'articles', 'equipe', 'commercants', 'messages', 'administrative'];
const ROLE_FR = { admin: 'Propriétaire', manager: 'Manager', agent: 'Vendeur (agent)', livreur: 'Livreur', commercant: 'Commerçant' };
const pctFr = (n) => `${String(Number(n || 0)).replace('.', ',')} %`;

// ---------------- Caisse au comptoir : tableau de bord et fiche produit ----------------
let openNewProduct = false;
function posDashboard(d) {
  const low = d.low_stock || [];
  return `<div class="card stack"><div class="spread"><h2 style="margin:0">Caisse au comptoir</h2><span class="small muted">Ventes en agence, stock et argent</span></div>
    <div class="row"><a class="btn primary" href="/agence/#vente">Nouvelle vente</a><button type="button" data-newprod>Ajouter un produit</button>
      <button type="button" data-go="articles">Voir les produits</button><button type="button" data-go="ventes">Historique des ventes</button></div>
    <div class="grid">${[['Produits', d.total_products], ['Stock total', d.total_stock], ['Valeur du stock', fc(d.stock_value_fc)], ['Transactions aujourd’hui', d.transactions_today]]
      .map(([l, v]) => `<div class="kpi"><div class="label">${l}</div><div class="v" style="font-size:22px">${v}</div></div>`).join('')}</div>
    <div class="stack" style="gap:6px"><h3 style="margin:0">Aujourd’hui, par moyen de paiement</h3>
      <div class="pills" id="dashMethods">${(d.by_method_today || []).map((x) => `<span class="pill" style="cursor:default">${esc(x.label)} · ${x.count} · ${fc(x.total_fc)}</span>`).join('')}</div></div>
    <div class="grid2" style="align-items:start">
      <div class="stack" style="gap:8px"><h3 style="margin:0">Stock bas (${low.length})</h3>
        ${low.length ? `<table><tbody>${low.slice(0, 12).map((x) => `<tr><td>${esc(x.name)}<div class="tiny muted">${esc(x.agency_name)}</div></td>
          <td style="text-align:right"><span class="badge ${x.qty ? 'b-warn' : 'b-bad'}">${x.qty} / seuil ${x.min_stock}</span></td></tr>`).join('')}</tbody></table>
          ${low.length > 12 ? `<p class="tiny muted" style="margin:0">… et ${low.length - 12} autres (voir Articles et stock).</p>` : ''}`
          : '<div class="pos-banner">Tous les stocks sont à un bon niveau !</div>'}</div>
      <div class="stack" style="gap:8px"><h3 style="margin:0">Ventes récentes</h3>
        <table><tbody>${(d.recent_sales || []).map((x) => `<tr><td class="mono"><a href="/api/agency/sales/${x.id}/recu?agency_id=${x.agency_id}" target="_blank" rel="noopener">${esc(x.receipt_no)}</a></td>
          <td class="small">${esc(x.agency_name)}</td><td><strong>${fc(x.total_fc)}</strong></td><td class="tiny muted">${when(x.created_at)}</td></tr>`).join('')
          || '<tr><td class="muted">Aucune vente pour le moment.</td></tr>'}</tbody></table></div>
    </div></div>`;
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-newprod]')) { openNewProduct = true; go('articles'); }
});

// Fiche produit, dans l'ordre de la caisse : photo, code-barres, nom, catégorie, prix, stock, description, enregistrer.
// La photo sert à reconnaître l'article dans le stock : elle n'est JAMAIS publiée en ligne.
const CATS = ['Emballage', 'Documents', 'Photos', 'Ordinateurs', 'Fournitures', 'Autres services'];
function productForm({ product = null, ags = [], barcode = '', products = [] }) {
  const p = product || {};
  const cats = [...new Set([...CATS, ...products.map((x) => x.category)])];
  let photoFile = null, removePhoto = false;
  const priceOnly = isMgr() && product && !p.agency_id; // article commun : le manager change seulement le prix et la remise de SON agence
  open(`<form id="pf" class="stack" ${priceOnly ? 'data-price-only' : ''}>
    ${priceOnly ? '<p class="pos-banner" style="margin:0">Article commun à toutes les agences : vous changez seulement le prix et la remise de votre agence.</p>' : ''}
    <h2 style="margin:0">${product ? 'Modifier le produit' : 'Ajouter un produit'}</h2>
    <label class="photo-pick" id="pfPick">
      <span id="pfPrev">${p.photo_url ? `<img src="/product-photos/${encodeURIComponent(p.photo_url)}" alt="Photo du produit">` : '<span style="font-size:30px" aria-hidden="true">📷</span>'}</span>
      <strong id="pfPickT">${p.photo_url ? 'Changer la photo' : 'Ajouter une photo du produit'}</strong>
      <span class="tiny muted" id="pfPickS">${p.photo_url ? '' : 'Touchez pour prendre une photo ou choisir dans la galerie'}</span>
      <input type="file" accept="image/*" id="pfFile" class="hidden">
      <button type="button" class="x ${p.photo_url ? '' : 'hidden'}" id="pfX" aria-label="Retirer la photo">×</button>
    </label>
    <p class="tiny muted" style="margin:-6px 0 0">La photo sert seulement à reconnaître l'article dans le stock. Elle n'est jamais publiée en ligne.</p>
    <div class="stack" style="gap:6px"><span class="label">Code-barres</span>
      <div class="row" style="flex-wrap:nowrap"><input name="barcode" id="pfCode" placeholder="Scanner ou saisir le code-barres" value="${esc(p.barcode || barcode)}" autocomplete="off" style="flex:1">
      <button type="button" class="blue" id="pfScan">Scanner</button></div>
      <div id="pfBan" class="pos-banner hidden" role="status"></div></div>
    <label class="f">Nom du produit<input name="name" id="pfName" required value="${esc(p.name || '')}">
      <span id="pfNameNote" class="tiny muted hidden" role="status"></span></label>
    <label class="f">Catégorie<input name="category" list="pfCats" required value="${esc(p.category || '')}" placeholder="Choisir une catégorie">
      <datalist id="pfCats">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></label>
    <div class="two"><label class="f">Prix d'achat (FC)<input name="purchase_price_fc" type="number" min="0" inputmode="numeric" value="${esc(p.purchase_price_fc ?? '')}"></label>
      <label class="f">Prix de vente (FC)<input name="price_fc" type="number" min="1" inputmode="numeric" required value="${esc(p.price_fc ?? '')}"></label></div>
    <div class="two">${product ? `<div class="f small muted" style="align-self:end">Stock : géré dans « Stock par agence ».</div>`
      : `<label class="f">Stock initial<input name="initial_qty" type="number" min="0" inputmode="numeric" value="0"></label>`}
      <label class="f">Seuil d'alerte<input name="min_stock" type="number" min="0" inputmode="numeric" value="${esc(p.min_stock ?? 5)}"></label></div>
    <label class="f">Remise %<input name="discount_pct" id="pfPct" type="text" inputmode="decimal" pattern="[0-9]{1,3}([.,][0-9]{1,2})?" value="${esc(String(p.discount_pct ?? 0).replace('.', ','))}" placeholder="0">
      <span class="tiny muted">Appliquée automatiquement à la caisse (ex. 0,5). 0 = pas de remise. Le vendeur ne peut pas la changer.</span></label>
    ${product || ags.length < 2 || isMgr() ? '' : `<label class="f">Agence du stock initial<select name="agency_id">${ags.map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select></label>`}
    <label class="f">Description<textarea name="description" rows="3">${esc(p.description || '')}</textarea></label>
    <label class="row small"><input type="checkbox" name="is_service" ${p.is_service ? 'checked' : ''} ${product ? 'disabled' : ''}> C'est un service (pas de stock)</label>
    <button class="primary big">Enregistrer le produit</button>
  </form>`);
  const ban = (text, kind = '') => { $('#pfBan').textContent = text; $('#pfBan').className = `pos-banner ${kind}`; };
  const preview = (src) => {
    $('#pfPrev').innerHTML = src ? `<img src="${src}" alt="Photo du produit">` : '<span style="font-size:30px" aria-hidden="true">📷</span>';
    $('#pfPickT').textContent = src ? 'Changer la photo' : 'Ajouter une photo du produit';
    $('#pfPickS').textContent = src ? '' : 'Touchez pour prendre une photo ou choisir dans la galerie';
    $('#pfX').classList.toggle('hidden', !src);
  };
  $('#pfFile').onchange = () => {
    const f = $('#pfFile').files[0]; if (!f) return;
    photoFile = f; removePhoto = false; preview(URL.createObjectURL(f));
  };
  $('#pfX').onclick = (e) => { e.preventDefault(); e.stopPropagation(); photoFile = null; removePhoto = !!p.photo_url; $('#pfFile').value = ''; preview(null); };
  // Nom trouvé en ligne (Open Food Facts, gratuit) pour un produit qu'on AJOUTE. Le nom et la catégorie restent modifiables ;
  // on ne remplace jamais ce que la personne a tapé elle-même. Pas de photo ni de prix récupérés.
  let autoName = null, autoCat = null, lastCode = null, lookupId = 0;
  const note = (t) => { $('#pfNameNote').textContent = t || ''; $('#pfNameNote').classList.toggle('hidden', !t); };
  const setAuto = (field, value, prev) => { const el = $(field); if (!el.value || el.value === prev) { el.value = value; return value; } return prev; };
  const captured = async (code) => {
    code = String(code || '').trim().replace(/\s+/g, '');
    if (!code || code === lastCode) return;
    lastCode = code;
    $('#pfCode').value = code;
    const other = products.find((x) => x.barcode === code && x.id !== p.id);
    if (other) return ban(`Ce code-barres est déjà enregistré : « ${other.name} ». Ouvrez ce produit pour le modifier.`, 'warn');
    ban(`Code-barres : ${code} — Remplissez le nom et le prix de vente ci-dessous, puis touchez « Enregistrer le produit ».`);
    toast(`Code-barres capturé : ${code}`);
    if (product) return; // modification : on ne touche pas au nom
    autoName = setAuto('#pfName', `Article ${code.slice(-4)}`, autoName); // repli, modifiable
    note('Recherche du nom en ligne…');
    const id = ++lookupId;
    let r = { found: false };
    try { r = await api(`/api/admin/products/lookup/${encodeURIComponent(code)}`); } catch { /* jamais bloquant */ }
    if (id !== lookupId || !$('#pf')) return; // un autre code a été scanné entre-temps, ou fiche fermée
    if (!r.found) return note('');
    autoName = setAuto('#pfName', r.name, autoName);
    if (r.category) {
      if (![...$('#pfCats').options].some((o) => o.value === r.category)) $('#pfCats').insertAdjacentHTML('afterbegin', `<option value="${esc(r.category)}">`);
      autoCat = setAuto('[name=category]', r.category, autoCat);
    }
    note($('#pfName').value === r.name ? 'Nom trouvé en ligne — tu peux le modifier' : `Nom trouvé en ligne : « ${r.name} » (le tien est gardé)`);
    ban(`Code-barres : ${code} — ${r.name}. Complétez le prix de vente ci-dessous, puis touchez « Enregistrer le produit ».`);
  };
  $('#pfScan').onclick = async () => captured(await scanCode());
  $('#pfCode').onchange = () => captured($('#pfCode').value);
  $('#pfCode').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); captured($('#pfCode').value); } };
  $('#pfName').oninput = () => note('');
  if (barcode) captured(barcode);
  if (priceOnly) {
    $$('#pf input, #pf textarea, #pf button').forEach((el) => { if (!['price_fc', 'discount_pct'].includes(el.name) && !el.classList.contains('primary')) el.disabled = true; });
    $('#pfPick').style.pointerEvents = 'none';
  }
  $('#pf').onsubmit = run(async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const body = { name: f.name, category: f.category, price_fc: Number(f.price_fc), purchase_price_fc: Number(f.purchase_price_fc || 0),
      min_stock: Number(f.min_stock || 0), description: f.description, barcode: f.barcode || null,
      discount_pct: Number(String(f.discount_pct || '0').replace(',', '.')) };
    let id = p.id;
    if (priceOnly) {
      const r = await api(`/api/admin/products/${id}`, { method: 'PATCH', body: { price_fc: body.price_fc, discount_pct: body.discount_pct } });
      dlg.close(); toast(r.price_gaps?.length ? 'Prix enregistré pour votre agence — il n’est pas le même que dans les autres agences' : 'Prix enregistré pour votre agence');
      refreshBadges(); return pages.articles();
    }
    if (product) await api(`/api/admin/products/${id}`, { method: 'PATCH', body });
    else id = (await api('/api/admin/products', { method: 'POST', body: { ...body, is_service: !!f.is_service, initial_qty: Number(f.initial_qty || 0), agency_id: f.agency_id ? Number(f.agency_id) : undefined } })).id;
    if (photoFile) { const fd = new FormData(); fd.append('photo', photoFile); await api(`/api/admin/products/${id}/photo`, { method: 'POST', form: fd }); }
    else if (removePhoto) await api(`/api/admin/products/${id}/photo`, { method: 'DELETE' });
    dlg.close(); toast(product ? 'Produit mis à jour' : 'Produit enregistré'); pages.articles();
  });
}

const pages = {
  // ---------------- Tableau de bord ----------------
  async dashboard() {
    const d = await api('/api/admin/dashboard');
    drivers = d.drivers;
    view.innerHTML = `<div class="stack" style="gap:20px">
      <div class="spread"><h1>Aujourd'hui</h1><button data-go="colis" class="primary">Voir les colis</button></div>
      <div class="grid">
        ${[['Envois créés', d.today], ['En livraison', d.in_delivery], ['Livrés', d.delivered_today], ['À assigner', d.to_assign],
           ['Échecs à replanifier', d.failed], ['Commerçants à valider', d.pending_merchants]]
          .map(([l, v]) => `<div class="card kpi"><div class="label">${l}</div><div class="v">${v}</div></div>`).join('')}
      </div>
      <div class="grid">
        ${[['Livraisons facturées', fc(d.revenue_today_fc)], ['Ventes en agence', fc(d.sales_today_fc)], ['Cash chez livreurs et agences', fc(d.cash_out_fc)], ['À reverser aux commerçants', fc(d.payouts_due_fc)]]
          .map(([l, v]) => `<div class="card kpi"><div class="label">${l}</div><div class="v" style="font-size:20px">${v}</div></div>`).join('')}
      </div>
      ${posDashboard(d)}
      <div class="grid2" style="align-items:start">
        <div class="card stack"><h2>Carte des livreurs</h2><div id="map" class="map tall"></div></div>
        <div class="card stack"><h2>Livreurs</h2>
          <table><thead><tr><th>Nom</th><th>Secteur</th><th>En cours</th><th>Livrés</th><th>Vu</th></tr></thead><tbody>
          ${d.drivers.map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.zone || '—')}</td><td>${x.open}</td><td>${x.done}</td><td class="tiny muted">${when(x.last_seen) || '—'}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Aucun livreur</td></tr>'}
          </tbody></table></div>
      </div>
        <div class="card stack"><div class="spread"><h2>Où sont les colis</h2><span class="small muted">Pour envoyer les livreurs au bon endroit</span></div>
          <div class="grid2" style="align-items:start"><div id="heat" class="map tall"></div><div id="heatInfo" class="stack"></div></div></div></div>`;
    const map = L.map('map').setView(KIN, 12);
    addTiles(map);
    d.drivers.filter((x) => x.last_lat).forEach((x) => L.circleMarker([x.last_lat, x.last_lng], { radius: 9, color: '#110B06', fillOpacity: 1 }).addTo(map).bindTooltip(x.name));
    if (window.__heat) window.__heat.stop();
    window.__heat = heatMap($('#heat'), { onData: (h) => {
      const rows = [...h.communes].sort((a, b) => b.level - a.level || b.demand - a.demand).slice(0, 8);
      $('#heatInfo').innerHTML = heatLegend(h) + `<table><thead><tr><th>Commune</th><th>Colis en attente</th><th>Livreurs présents</th></tr></thead><tbody>
        ${rows.map((c) => `<tr><td>${esc(c.name)}</td><td>${c.demand}</td><td>${c.drivers}</td></tr>`).join('')}</tbody></table>`;
    } });
    const live = await api('/api/admin/shipments?status=en_livraison');
    live.filter((s) => s.to_lat).forEach((s) => L.circleMarker([s.to_lat, s.to_lng], { radius: 7, color: '#F0905A', fillOpacity: 1 }).addTo(map).bindTooltip(`${s.tracking} · ${s.recipient_name}`));
  },

  // ---------------- Colis ----------------
  async colis() {
    view.innerHTML = `<div class="stack"><h1>Colis</h1>
      <form id="filter" class="row card">
        <input name="q" placeholder="N° de suivi, nom ou téléphone" style="flex:1;min-width:200px">
        <select name="status" style="width:auto"><option value="">Tous les statuts</option>${Object.entries(cfg.statuses).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select>
        <label class="row small"><input type="checkbox" name="unassigned"> Sans livreur</label>
        <button class="blue">Filtrer</button>
      </form>
      <div class="card scroll"><table><thead><tr><th>N° de suivi</th><th>De</th><th>Vers</th><th>Prix</th><th>Livreur</th><th>Statut</th><th>Assigner</th></tr></thead><tbody id="rows"></tbody></table></div></div>`;
    if (!drivers.length) drivers = (await api('/api/admin/dashboard')).drivers;
    const load = run(async () => {
      const f = new FormData($('#filter'));
      const qs = new URLSearchParams({ q: f.get('q') || '', status: f.get('status') || '', ...(f.get('unassigned') ? { unassigned: 1 } : {}) });
      const rows = await api('/api/admin/shipments?' + qs);
      $('#rows').innerHTML = rows.map((s) => `<tr>
        <td><a href="#" data-detail="${esc(s.tracking)}">${esc(s.tracking)}</a>${s.express ? ' <span class="badge b-en_livraison">Express</span>' : ''}<div class="tiny muted">${when(s.created_at)}</div></td>
        <td>${esc(s.sender_name)}<div class="tiny muted">${esc(s.from_commune)}</div></td>
        <td>${esc(s.recipient_name)}<div class="tiny muted">${esc(s.to_commune)}${s.pickup_agency_id ? ' · retrait agence' : ''}</div></td>
        <td>${fc(s.price_fc)}<div class="tiny muted">${esc(PAY[s.pay_method] || '')}${s.payment_status === 'en_attente' ? ' · <span style="color:#F4B683">non payé</span>' : ''}</div></td>
        <td>${esc(s.driver_name || '—')}</td><td>${badge(s.status, s.label)}${s.shelf ? `<div class="tiny muted">${esc(s.shelf)}</div>` : ''}</td>
        <td>${['cree', 'en_agence', 'ramasse', 'au_depot', 'echec'].includes(s.status) ? `<select data-assign="${esc(s.tracking)}" style="min-width:150px">${driverOptions(s.driver_id)}</select>` : ''}</td></tr>`).join('')
        || '<tr><td colspan="7" class="muted">Aucun colis</td></tr>';
    });
    $('#filter').onsubmit = (e) => { e.preventDefault(); load(); };
    view.onchange = run(async (e) => {
      const sel = e.target.closest('[data-assign]'); if (!sel || !sel.value) return;
      await api(`/api/admin/shipments/${sel.dataset.assign}/assign`, { method: 'POST', body: { driver_id: Number(sel.value) } });
      toast('Livreur assigné');
    });
    load();
  },

  // ---------------- Dépôt ----------------
  async depot() {
    view.innerHTML = `<div class="stack" style="max-width:640px"><h1>Dépôt et tri</h1>
      <p class="muted">Scannez (lecteur de codes-barres) ou tapez le numéro de chaque colis qui arrive au dépôt. L'étagère s'affiche.</p>
      <form id="scan" class="row card"><input id="trk" placeholder="N° de suivi" autofocus style="flex:1"><button class="primary">Scanner</button></form>
      <div id="result"></div><div class="card"><h2>Derniers scans</h2><ul id="last" class="small"></ul></div></div>`;
    $('#scan').onsubmit = run(async (e) => {
      e.preventDefault();
      const t = $('#trk').value.trim().toUpperCase(); $('#trk').value = '';
      const s = await api('/api/admin/depot/scan', { method: 'POST', body: { tracking: t } });
      $('#result').innerHTML = `<div class="card stack" style="background:var(--orange-soft);color:var(--ink);border:1px solid var(--orange)"><div class="small">${esc(s.tracking)}${s.already ? ' · déjà scanné' : ''}</div>
        <div style="font-size:34px;font-weight:800">${esc(s.shelf)}</div><div>${s.pickup_agency_id ? 'À envoyer à l’agence de retrait' : 'À livrer à domicile'}</div></div>`;
      $('#last').insertAdjacentHTML('afterbegin', `<li>${esc(s.tracking)} → ${esc(s.shelf)}</li>`);
      $('#trk').focus();
    });
  },

  // ---------------- Équipe ----------------
  async equipe() {
    const [users, agencies, apps] = await Promise.all([api('/api/admin/users'), api('/api/admin/agencies'), api('/api/admin/applications')]);
    const secteurs = [...new Set(cfg.communes.map((c) => c.secteur))];
    const zoneSel = (name, extra = '') => `<select name="${name}" ${extra}><option value="">—</option>${secteurs.map((s) => `<option>${esc(s)}</option>`).join('')}</select>`;
    const yn = (v) => (v ? 'Oui' : 'Non');
    view.innerHTML = `<div class="stack"><h1>Livreurs et équipe</h1>
      <div class="card scroll"><h2>Candidatures de livreurs en attente (${apps.length})</h2>
        <p class="muted small" style="margin:0 0 8px">Reçues par « Devenir livreur — Postuler ». Un livreur ne peut se connecter qu'une fois validé.</p>
        <table><thead><tr><th>Nom complet</th><th>Contact</th><th>Adresse</th><th>Naissance</th><th>Permis</th><th>Expérience</th><th>Type</th><th>Handicap</th><th>Crime déclaré</th><th>Secteur</th><th></th></tr></thead><tbody>
        ${apps.map((p) => `<tr><td><strong>${esc(p.full_name)}</strong><div class="tiny muted">Nom ${esc(p.last_name)} · Post-nom ${esc(p.post_name)} · Prénom ${esc(p.first_name)}</div><div class="tiny muted">${when(p.created_at)}</div></td>
          <td>${esc(p.phone)}<div class="tiny muted">${esc(p.email)}</div></td><td class="small">${esc(p.address)}</td>
          <td>${p.birth_year}<div class="tiny muted">${new Date().getFullYear() - p.birth_year} ans</div></td><td>${esc(p.license_no)}</td>
          <td>${p.experience_years >= 5 ? '5 ans ou plus' : `${p.experience_years} ans`}</td>
          <td>${KIND[p.driver_kind] || ''}</td>
          <td>${yn(p.disability)}${p.disability_note ? `<div class="tiny muted">${esc(p.disability_note)}</div>` : ''}</td><td>${yn(p.criminal_record)}</td>
          <td>${zoneSel('zone', `data-zone-for="${p.user_id}"`)}</td>
          <td class="row" style="gap:6px"><button class="primary" data-decide="${p.user_id}" data-d="valide">Valider</button><button data-decide="${p.user_id}" data-d="refuse">Refuser</button></td></tr>`).join('')
          || '<tr><td colspan="11" class="muted">Aucune candidature en attente.</td></tr>'}
        </tbody></table></div>

      <form id="add" class="card stack">
        <h2 style="margin:0">Ajouter un membre</h2>
        <div class="grid" style="align-items:end">
          <label class="f">Rôle<select name="role" id="addRole"><option value="livreur">Livreur</option><option value="agent">Vendeur (agent d'agence)</option>${isMgr() ? '' : '<option value="manager">Manager (gérant d’agence)</option><option value="admin">Administrateur</option>'}</select></label>
          <label class="f">Téléphone<input name="phone" type="tel" required></label>
          <label class="f">Mot de passe<input name="password" minlength="8" maxlength="72" required></label>
          <label class="f staff">Nom<input name="name"></label>
          <label class="f staff">Agence (vendeur ou manager)<select name="agency_id" ${isMgr() ? 'disabled' : ''}>${isMgr() ? '' : '<option value="">—</option>'}${agencies.map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select></label>
        </div>
        <div class="grid driver" style="align-items:end">
          <label class="f">Nom<input name="last_name"></label><label class="f">Post-nom<input name="post_name"></label><label class="f">Prénom<input name="first_name"></label>
          <label class="f">Adresse<input name="address"></label><label class="f">Année de naissance<input name="birth_year" type="number" min="1930"></label>
          <label class="f">E-mail<input name="email" type="email"></label><label class="f">Numéro du permis<input name="license_no"></label>
          <label class="f">Années d'expérience<select name="experience_years"><option value="">—</option><option value="2">2 ans</option><option value="3">3 ans</option><option value="4">4 ans</option><option value="5">5 ans ou plus</option></select></label>
          <label class="f">Handicap<select name="disability"><option value="">—</option><option value="non">Non</option><option value="oui">Oui</option></select></label>
          <label class="f">Précision (si handicap)<input name="disability_note"></label>
          <label class="f">Crime déclaré<select name="criminal_record"><option value="">—</option><option value="non">Non</option><option value="oui">Oui</option></select></label>
          <label class="f">Type de chauffeur<select name="driver_kind"><option value="salarie">Salarié (payé au salaire)</option><option value="independant">Indépendant (sa moto, son essence)</option></select></label>
          <label class="f">Secteur${zoneSel('zone')}</label>
        </div>
        <button class="primary">Ajouter</button>
      </form>

      <div class="card scroll"><table><thead><tr><th>Nom</th><th>Rôle</th><th>Téléphone</th><th>Secteur / agence</th><th>Permis</th><th>Expérience</th><th>État</th><th></th></tr></thead><tbody>
      ${users.map((u) => `<tr><td>${esc(u.name)}${u.role === 'livreur' && !isMgr() ? `<div><select data-kind="${u.id}" class="small" style="padding:2px 6px;margin-top:4px">
          <option value="salarie" ${u.driver_kind !== 'independant' ? 'selected' : ''}>Salarié</option><option value="independant" ${u.driver_kind === 'independant' ? 'selected' : ''}>Indépendant</option></select></div>` : ''}</td><td>${esc(ROLE_FR[u.role] || u.role)}</td><td>${esc(u.phone)}</td><td>${esc(u.zone || u.agency_name || '—')}</td>
        <td>${esc(u.license_no || '—')}</td><td>${u.experience_years == null ? '—' : u.experience_years >= 5 ? '5 ans ou plus' : `${u.experience_years} ans`}</td>
        <td>${u.application_status === 'refuse' ? badge('suspendu', 'Refusé') : u.active ? badge('actif', 'Actif') : badge('suspendu', 'Désactivé')}</td>
        <td class="row" style="gap:6px">${u.application_status === 'refuse' || (isMgr() && u.role !== 'agent') ? '' : `<button data-toggle="${u.id}" data-active="${u.active}">${u.active ? (isMgr() ? 'Bloquer' : 'Désactiver') : (isMgr() ? 'Débloquer' : 'Réactiver')}</button>`}${isMgr() ? '' : `<button data-pass="${u.id}">Nouveau mot de passe</button>`}</td></tr>`).join('')}
      </tbody></table></div></div>`;
    const role = () => $('#addRole').value;
    const sync = () => {
      $$('#add .driver').forEach((x) => x.classList.toggle('hidden', role() !== 'livreur'));
      $$('#add .staff').forEach((x) => x.classList.toggle('hidden', role() === 'livreur'));
    };
    $('#addRole').onchange = sync; sync();
    view.onchange = run(async (e) => {
      const k = e.target.closest('[data-kind]'); if (!k) return;
      await api(`/api/admin/users/${k.dataset.kind}`, { method: 'PATCH', body: { driver_kind: k.value } });
      toast(`Type changé : ${KIND[k.value]}`);
    });
    $('#add').onsubmit = run(async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      await api('/api/admin/users', { method: 'POST', body: { ...f, agency_id: isMgr() ? ME.agency_id : f.agency_id ? Number(f.agency_id) : null } });
      toast('Compte créé'); pages.equipe();
    });
    view.onclick = run(async (e) => {
      const d = e.target.closest('[data-decide]');
      if (d) {
        if (d.dataset.d === 'refuse' && !confirm('Refuser cette candidature ?')) return;
        const zone = $(`[data-zone-for="${d.dataset.decide}"]`)?.value || null;
        await api(`/api/admin/applications/${d.dataset.decide}`, { method: 'POST', body: { decision: d.dataset.d, zone } });
        toast(d.dataset.d === 'valide' ? 'Livreur validé : il peut se connecter' : 'Candidature refusée'); return pages.equipe();
      }
      const t = e.target.closest('[data-toggle]');
      if (t) { await api(`/api/admin/users/${t.dataset.toggle}`, { method: 'PATCH', body: { active: t.dataset.active !== '1' } }); return pages.equipe(); }
      const p = e.target.closest('[data-pass]');
      if (p) {
        const pw = prompt('Nouveau mot de passe (8 caractères minimum)'); if (!pw) return;
        await api(`/api/admin/users/${p.dataset.pass}`, { method: 'PATCH', body: { password: pw } }); toast('Mot de passe changé');
      }
    });
  },

  // ---------------- Mon agence (manager) : coordonnées de SON agence ----------------
  async monagence() {
    const [a] = await api('/api/admin/agencies');
    view.innerHTML = `<div class="stack"><h1>Mon agence</h1><div class="card stack" id="myAgency">
      <h2 style="margin:0">${esc(a.name)}</h2><div class="small muted">${AGENCY_KIND[a.kind] || ''}${a.commune ? ` · ${esc(a.commune)}` : ''}</div>
      <div id="myContact">${agencyContactHtml(a)}</div>
      <button type="button" class="primary" data-agedit="${a.id}" style="align-self:flex-start">Modifier l’adresse, l’e-mail et le téléphone</button></div></div>`;
    view.onclick = run(async (e) => { if (e.target.closest('[data-agedit]')) agencyForm(a, () => pages.monagence()); });
  },

  // ---------------- Messages : propriétaire ↔ manager ----------------
  async messages(managerId) {
    const threads = await api('/api/messages/threads');
    const id = Number(managerId) || (isMgr() ? ME.id : threads[0]?.id);
    const t = id ? await api(`/api/messages/${id}`) : null;
    const ts = (s) => new Date(s.replace(' ', 'T') + 'Z').toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    view.innerHTML = `<div class="stack"><h1>Messages</h1><div class="grid2" style="align-items:start;grid-template-columns:${isMgr() ? '1fr' : 'minmax(200px,280px) 1fr'}">
      ${isMgr() ? '' : `<div class="card stack" style="gap:4px" id="threads"><h2 style="margin:0 0 6px">Managers</h2>${threads.map((m) => `<button type="button" data-thread="${m.id}" ${m.id === id ? 'aria-current="page"' : ''} style="justify-content:space-between;width:100%">
        <span style="text-align:left">${esc(m.name)}<div class="tiny muted">${esc(m.agency_name || '')}</div></span>${m.unread ? `<span class="badge b-warn">${m.unread}</span>` : ''}</button>`).join('') || '<p class="muted small">Aucun manager. Ajoutez-en un dans « Livreurs et équipe ».</p>'}</div>`}
      ${t ? `<div class="card stack"><h2 style="margin:0">${isMgr() ? 'Conversation avec le propriétaire' : `Conversation avec ${esc(t.manager.name)}`}</h2>
        <div id="msgList" class="stack" style="gap:8px;max-height:60vh;overflow:auto">${t.messages.map((m) => {
          const mine = isMgr() ? m.from_role === 'manager' : m.from_role === 'admin';
          return `<div class="msg ${mine ? 'mine' : ''}" data-msg style="align-self:${mine ? 'flex-end' : 'flex-start'};max-width:80%;padding:10px 12px;border-radius:12px;background:${mine ? 'var(--orange-soft)' : '#241A10'};border:1px solid ${m.auto ? 'var(--orange)' : '#3A2C1E'}">
            <div class="tiny muted">${esc(m.auto ? 'Message automatique' : m.from_name || '')} · ${ts(m.created_at)}</div><div style="white-space:pre-wrap">${esc(m.body)}</div></div>`;
        }).join('') || '<p class="muted small">Pas encore de message.</p>'}</div>
        <form id="msgF" class="row" style="flex-wrap:nowrap"><input name="body" id="msgIn" maxlength="2000" placeholder="${isMgr() ? 'Écrire au propriétaire…' : 'Écrire au manager…'}" autocomplete="off" style="flex:1" required><button class="primary">Envoyer</button></form></div>`
        : '<div class="card muted">Choisissez une conversation.</div>'}
    </div></div>`;
    const list = $('#msgList'); if (list) list.scrollTop = list.scrollHeight;
    if (t) $('#msgF').onsubmit = run(async (e) => {
      e.preventDefault();
      await api(`/api/messages/${id}`, { method: 'POST', body: { body: $('#msgIn').value } });
      await pages.messages(id);
    });
    view.onclick = run(async (e) => { const b = e.target.closest('[data-thread]'); if (b) await pages.messages(b.dataset.thread); });
    refreshBadges();
  },

  // ---------------- Administrative (manager : refusé par le serveur) ----------------
  async administrative() {
    let msg = '';
    try { await api('/api/admin/rates'); return go('tarifs'); } catch (e) { msg = e.message; }
    view.innerHTML = `<div class="stack"><h1>Administrative</h1><div class="card stack" role="alert" id="adm403" style="border:1px solid var(--orange)">
      <h2 style="margin:0">Accès refusé (403)</h2><p style="margin:0">${esc(msg || 'Accès refusé')}</p>
      <p class="small muted" style="margin:0">Tarifs, numéros Mobile Money, taux du dollar, code PIN, reversements, caisse du soir, rapports de toutes les agences, notifications et journal : réservés au propriétaire.</p></div></div>`;
  },

  // ---------------- Journal d'activité (propriétaire seulement) ----------------
  async journal(state = {}) {
    const qs = new URLSearchParams(Object.entries(state).filter(([, v]) => v !== '' && v != null)).toString();
    const j = await api(`/api/admin/journal${qs ? '?' + qs : ''}`);
    const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${esc(l)}</option>`;
    view.innerHTML = `<div class="stack"><div class="spread"><h1>Journal d'activité</h1><button type="button" class="primary noprint" id="jPrint">Imprimer</button></div>
      <p class="small muted" style="margin:0">Tout ce qui se passe : ventes, stock, prix, remises, comptes, connexions, clôtures de caisse. Rien ne peut être modifié ni effacé.</p>
      <form id="jF" class="card grid noprint" style="align-items:end">
        <label class="f">Du<input type="date" name="from" value="${esc(state.from || '')}"></label>
        <label class="f">Au<input type="date" name="to" value="${esc(state.to || '')}"></label>
        <label class="f">Personne<select name="user">${opt('', 'Tout le monde', state.user)}${j.people.map((p) => opt(p.id, `${p.name} (${ROLE_FR[p.role] || p.role})`, state.user)).join('')}</select></label>
        <label class="f">Action<select name="action">${opt('', 'Toutes', state.action)}${Object.entries(j.actions).map(([k, l]) => opt(k, l, state.action)).join('')}</select></label>
        <label class="f">Produit<input name="product" value="${esc(state.product || '')}" placeholder="Nom du produit"></label>
        <label class="f">Recherche<input name="q" value="${esc(state.q || '')}" placeholder="N° de reçu, nom…"></label>
        <button class="blue">Chercher</button><button type="button" id="jReset">Effacer les filtres</button>
      </form>
      <div class="card scroll"><p class="small muted" style="margin:0 0 8px" id="jCount">${j.total} entrée${j.total > 1 ? 's' : ''}${j.pages > 1 ? ` · page ${j.page} / ${j.pages}` : ''}</p>
      <table id="jTable"><thead><tr><th>Date et heure</th><th>Qui</th><th>Action</th><th>Produit</th><th>Détail</th><th>Agence</th></tr></thead><tbody>
      ${j.rows.map((x) => `<tr><td class="mono small">${esc(new Date(x.at.replace(' ', 'T') + 'Z').toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }))}</td><td>${esc(x.user_name || '—')}<div class="tiny muted">${esc(ROLE_FR[x.user_role] || x.user_role || '')}</div></td>
        <td><strong>${esc(x.action_label)}</strong></td><td>${esc(x.product_name || '—')}</td><td class="small">${esc(x.detail || '')}</td><td class="small">${esc(x.agency_name || '—')}</td></tr>`).join('')
        || '<tr><td colspan="6" class="muted">Aucune entrée.</td></tr>'}
      </tbody></table>
      ${j.pages > 1 ? `<div class="row noprint" style="margin-top:10px">${j.page > 1 ? '<button type="button" data-jp="-1">← Plus récent</button>' : ''}${j.page < j.pages ? '<button type="button" data-jp="1">Plus ancien →</button>' : ''}</div>` : ''}</div></div>`;
    $('#jPrint').onclick = () => window.print();
    $('#jF').onsubmit = run(async (e) => { e.preventDefault(); await pages.journal(Object.fromEntries(new FormData(e.target))); });
    $('#jReset').onclick = () => pages.journal();
    view.onclick = run(async (e) => { const b = e.target.closest('[data-jp]'); if (b) await pages.journal({ ...state, page: j.page + Number(b.dataset.jp) }); });
  },

  // ---------------- Commerçants ----------------
  async commercants() {
    const ms = await api('/api/admin/merchants');
    view.innerHTML = `<div class="stack"><h1>Commerçants</h1><div class="card scroll"><table><thead><tr><th>Commerce</th><th>Contact</th><th>Ramassage</th><th>Volume</th><th>Envois</th><th>Livraisons à facturer</th><th>Statut</th><th></th></tr></thead><tbody>
      ${ms.map((m) => `<tr><td><strong>${esc(m.name)}</strong><div class="tiny muted">${esc(m.kind || '')}</div></td><td>${esc(m.contact_name)}<div class="tiny muted">${esc(m.phone)}</div></td>
        <td>${esc(m.commune)}<div class="tiny muted">${esc(m.landmark || '')}</div></td><td>${esc(m.volume || '—')}/jour</td><td>${m.shipments}</td>
        <td>${isMgr() ? '<span class="tiny muted">propriétaire</span>' : `${fc(m.unpaid_fc)}${m.unpaid_fc ? ` <button data-settle="${m.id}">Payé</button>` : ''}`}</td>
        <td>${badge(m.status, m.status.replace('_', ' '))}</td>
        <td class="row" style="gap:6px">${m.status !== 'actif' ? `<button class="primary" data-st="${m.id}" data-v="actif">Valider</button>` : isMgr() ? '' : `<button class="danger" data-st="${m.id}" data-v="suspendu">Suspendre</button>`}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">Aucun commerçant</td></tr>'}
      </tbody></table></div></div>`;
    view.onclick = run(async (e) => {
      const b = e.target.closest('[data-st]');
      if (b) { await api(`/api/admin/merchants/${b.dataset.st}/status`, { method: 'POST', body: { status: b.dataset.v } }); toast('Statut mis à jour'); return pages.commercants(); }
      const s = e.target.closest('[data-settle]');
      if (s && confirm('Le commerçant a payé toutes ses livraisons « sur compte » ?')) { await api(`/api/admin/merchants/${s.dataset.settle}/settle-shipping`, { method: 'POST' }); pages.commercants(); }
    });
  },

  // ---------------- Caisse du soir ----------------
  async caisse() {
    const [c, po] = await Promise.all([api('/api/admin/cash'), api('/api/admin/payouts')]);
    view.innerHTML = `<div class="stack" style="gap:20px"><h1>Caisse du soir</h1>
      <div class="card scroll"><div class="spread"><h2>À reverser aux commerçants</h2><a href="#" data-go="reversements" class="small">Faire les virements</a></div>
        <p class="muted small" style="margin:0 0 8px">Marchandise payée d'avance par les clients. Ce n'est pas l'argent de Fenix : elle passe en entier sur le compte du commerçant, sous 48 h.</p>
        <table><thead><tr><th>Commerçant</th><th>Compte</th><th>Colis livrés</th><th>Montant</th><th>Depuis</th></tr></thead><tbody>
        ${po.due.map((d) => `<tr><td>${esc(d.name)}</td><td class="small">${esc(PAY[d.payout_operator] || d.payout_operator || '')} · ${esc(d.payout_number || '')}</td>
          <td>${d.shipments}</td><td><strong>${fc(d.amount_fc)}</strong></td><td class="small">${when(d.oldest)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Rien à reverser.</td></tr>'}
        </tbody></table></div>
      <div class="card scroll"><h2>Argent à récupérer</h2><table><thead><tr><th>Qui</th><th>Cash FC attendu</th><th>Dollars</th><th>Mobile Money</th><th>Colis</th><th>Cash rendu</th><th></th></tr></thead><tbody>
      ${c.open.map((o) => `<tr><td><strong>${esc(o.name)}</strong><div class="tiny muted">${o.holder_type}</div></td><td>${fc(o.cash_fc)}</td><td>${o.usd ? usd(o.usd) : '—'}</td><td>${fc(o.mobile_fc)}</td><td>${o.shipments}</td>
        <td><input type="number" min="0" step="100" value="${o.cash_fc}" id="g-${o.holder_type}-${o.holder_id}" style="width:140px"></td>
        <td><button class="blue" data-close-cash="${o.holder_type}:${o.holder_id}">Valider la remise</button></td></tr>`).join('') || '<tr><td colspan="7" class="muted">Tout est remis.</td></tr>'}
      </tbody></table></div>
      <div class="card scroll"><h2>Part des livreurs aujourd'hui</h2><table><thead><tr><th>Livreur</th><th>Type</th><th>Livrés</th><th>Prix des livraisons</th><th>Part du livreur</th></tr></thead><tbody>
      ${c.drivers.map((d) => `<tr><td>${esc(d.name)}</td><td>${KIND[d.driver_kind] || ''} · ${d.share_pct} %</td><td>${d.delivered}</td><td>${fc(d.port_fc)}</td><td><strong>${fc(d.share_fc)}</strong></td></tr>`).join('')}
      </tbody></table></div>
      <div class="card scroll"><h2>Remises validées aujourd'hui</h2><table><thead><tr><th>Qui</th><th>Attendu</th><th>Rendu</th><th>Écart</th><th>Dollars</th><th>Mobile Money</th><th>Note</th></tr></thead><tbody>
      ${c.closings.map((x) => `<tr><td>${esc(x.name)}</td><td>${fc(x.expected_cash_fc)}</td><td>${fc(x.given_cash_fc)}</td>
        <td>${x.gap_fc ? badge('echec', fc(x.gap_fc)) : badge('livre', 'OK')}</td><td>${x.usd_received ? usd(x.usd_received) : '—'}</td><td>${fc(x.mobile_fc)}</td><td class="small">${esc(x.note || '')}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">Aucune</td></tr>'}
      </tbody></table></div></div>`;
    view.onclick = run(async (e) => {
      const b = e.target.closest('[data-close-cash]'); if (!b) return;
      const [type, id] = b.dataset.closeCash.split(':');
      const given = Number($(`#g-${type}-${id}`).value);
      const note = prompt('Note (facultatif, ex. raison de l’écart)') || '';
      const r = await api('/api/admin/cash/close', { method: 'POST', body: { holder_type: type, holder_id: Number(id), given_cash_fc: given, note } });
      toast(r.gap_fc ? `Remise validée avec un écart de ${fc(r.gap_fc)}` : 'Remise validée'); pages.caisse();
    });
  },

  // ---------------- Reversements ----------------
  async reversements() {
    const p = await api('/api/admin/payouts');
    view.innerHTML = `<div class="stack" style="gap:20px"><h1>Reversements aux commerçants</h1>
      <p class="muted" style="margin:0">Envoyez l'argent par Mobile Money, puis notez la référence de la transaction. Le commerçant est prévenu par SMS et e-mail.</p>
      <div class="card scroll"><table><thead><tr><th>Commerçant</th><th>Colis payés</th><th>À reverser</th><th>Compte</th><th>Depuis</th><th></th></tr></thead><tbody>
      ${p.due.map((d) => `<tr><td><strong>${esc(d.name)}</strong></td><td>${d.shipments}</td><td><strong>${fc(d.amount_fc)}</strong></td>
        <td>${esc(PAY[d.payout_operator] || d.payout_operator || '')} · ${esc(d.payout_number || '')}</td><td class="small">${when(d.oldest)}</td>
        <td><button class="primary" data-pay="${d.merchant_id}">Marquer reversé</button></td></tr>`).join('') || '<tr><td colspan="6" class="muted">Rien à reverser.</td></tr>'}
      </tbody></table></div>
      <div class="card scroll"><h2>Derniers reversements</h2><table><thead><tr><th>Commerçant</th><th>Montant</th><th>Référence</th><th>Date</th></tr></thead><tbody>
      ${p.recent.map((r) => `<tr><td>${esc(r.name)}</td><td>${fc(r.amount_fc)}</td><td>${esc(r.reference)}</td><td>${when(r.paid_at)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Aucun</td></tr>'}
      </tbody></table></div></div>`;
    view.onclick = run(async (e) => {
      const b = e.target.closest('[data-pay]'); if (!b) return;
      const ref = prompt('Référence de la transaction Mobile Money'); if (!ref) return;
      const r = await api('/api/admin/payouts/pay', { method: 'POST', body: { merchant_id: Number(b.dataset.pay), reference: ref } });
      toast(`${fc(r.paid_fc)} reversés`); pages.reversements();
    });
  },

  // ---------------- Agences ----------------
  async agences() {
    const ags = await api('/api/admin/agencies');
    view.innerHTML = `<div class="stack" style="gap:20px"><h1>Agences, points relais et franchises</h1>
      <form id="add" class="card grid" style="align-items:end">
        <label class="f">Nom<input name="name" required></label>
        <label class="f">Type<select name="kind"><option value="agence">Agence</option><option value="relais">Point relais</option><option value="franchise">Franchise</option></select></label>
        <label class="f">Commune<select name="commune" id="agCommune"></select></label>
        <label class="f">Adresse complète<input name="address" maxlength="200" placeholder="N°, avenue, quartier, commune"></label>
        <label class="f">E-mail<input name="email" type="email" maxlength="120"></label>
        <label class="f">Téléphone<input name="phone" type="tel" maxlength="20"></label>
        <label class="f">Commission (%)<input name="commission_pct" type="number" min="0" max="100" step="0.5" value="0"></label>
        <label class="f">Latitude<input name="lat" type="number" step="any"></label><label class="f">Longitude<input name="lng" type="number" step="any"></label>
        <button class="primary">Ajouter</button>
      </form>
      <div class="card scroll"><table id="agTable"><thead><tr><th>Nom</th><th>Coordonnées</th><th>Type</th><th>Commune</th><th>Commission</th><th>Colis à retirer</th><th>Ventes du jour</th><th></th></tr></thead><tbody>
      ${ags.map((a) => `<tr data-ag="${a.id}"><td><strong>${esc(a.name)}</strong></td><td class="small">${agencyContactHtml(a)}</td><td>${AGENCY_KIND[a.kind]}</td><td>${esc(a.commune || '')}</td>
        <td>${a.commission_pct} %</td><td>${a.waiting}</td><td>${fc(a.sales_today_fc)}</td>
        <td class="row" style="gap:6px"><a class="btn" href="/agence/?agency_id=${a.id}">Caisse</a><button data-agedit="${a.id}">Modifier</button><button data-active="${a.id}" data-v="${a.active ? 0 : 1}">${a.active ? 'Fermer' : 'Rouvrir'}</button></td></tr>`).join('')}
      </tbody></table></div></div>`;
    fillCommunes($('#agCommune'), cfg.communes);
    $('#add').onsubmit = run(async (e) => {
      e.preventDefault();
      await api('/api/admin/agencies', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
      toast('Agence ajoutée'); pages.agences();
    });
    view.onclick = run(async (e) => {
      const ed = e.target.closest('[data-agedit]');
      if (ed) return agencyForm(ags.find((a) => a.id === Number(ed.dataset.agedit)), () => pages.agences());
      const b = e.target.closest('[data-active]'); if (!b) return;
      await api(`/api/admin/agencies/${b.dataset.active}`, { method: 'PATCH', body: { active: b.dataset.v === '1' } }); pages.agences();
    });
  },

  // ---------------- Articles et stock (comme la caisse ShopScan, design Fenix) ----------------
  async articles() {
    const [{ products, stock }, ags] = await Promise.all([api('/api/admin/products'), api('/api/admin/agencies')]);
    const active = ags.filter((a) => a.active);
    const qty = (a, p) => stock.find((s) => s.agency_id === a && s.product_id === p)?.qty ?? 0;
    const total = (p) => active.reduce((t, a) => t + qty(a.id, p.id), 0);
    const state = (p) => (p.is_service ? 'service' : total(p) === 0 ? 'rupture' : active.some((a) => qty(a.id, p.id) <= p.min_stock) ? 'bas' : 'ok');
    const list = products.filter((p) => p.active);
    const counts = { all: list.length, ok: list.filter((p) => ['ok', 'bas'].includes(state(p)) && total(p) > 0).length, bas: list.filter((p) => ['bas', 'rupture'].includes(state(p))).length };
    let filter = 'all';
    view.innerHTML = `<div class="stack" style="gap:20px">
      <div class="spread"><h1>Articles et stock</h1><button class="primary" id="newProd" aria-label="Ajouter un produit">+ Ajouter un produit</button></div>
      <div class="card stack">
        <div class="row" style="flex-wrap:nowrap"><input id="pSearch" placeholder="Chercher un produit ou scanner un code-barres…" style="flex:1"><button type="button" id="pScan" class="blue">Scanner</button></div>
        <div class="pills" id="pFilter"></div>
        <div id="pList" class="stack" style="gap:0"></div>
      </div>
      <div class="card scroll"><h2>Stock et prix par agence</h2><p class="small muted" style="margin:0 0 8px">${isMgr()
        ? 'Prix et remise de VOTRE agence. Réception de marchandise (+) ou correction (−).'
        : 'Chaque agence a son prix. « Prix toutes agences » change le prix partout ; le champ d’une agence change seulement cette agence. Un prix différent des autres agences est surligné.'}</p>
      <table id="stockTable"><thead><tr><th>Article</th><th>Catégorie</th><th>${isMgr() ? 'Prix (mon agence)' : 'Prix toutes agences'}</th><th>Remise</th>${ags.map((a) => `<th>${esc(a.name)}</th>`).join('')}<th></th></tr></thead><tbody>
      ${products.map((p) => {
        // Prix de référence = celui de la majorité des agences ; les autres sont surlignés.
        const pr = p.prices || [];
        const k = (x) => `${x.price_fc}|${x.discount_pct}`;
        const n = new Map(); pr.forEach((x) => n.set(k(x), (n.get(k(x)) || 0) + 1));
        const max = Math.max(0, ...n.values()), base = `${p.price_fc}|${p.discount_pct}`;
        const ref = n.get(base) === max ? base : [...n].find(([, c]) => c === max)?.[0];
        const cell = (a) => pr.find((x) => x.agency_id === a.id);
        return `<tr class="${p.active ? '' : 'muted'}" data-row="${p.id}"><td>${esc(p.name)}${p.gap ? ' <span class="badge b-warn" data-gap>Prix différent</span>' : ''}${p.agency_id && !isMgr() ? '<div class="tiny muted">article d’une seule agence</div>' : ''}</td><td>${esc(p.category)}</td>
        <td><input type="number" value="${p.price_fc}" data-price="${p.id}" style="width:110px" aria-label="Prix de ${esc(p.name)}"></td>
        <td class="mono small">${p.discount_pct ? pctFr(p.discount_pct) : '—'}</td>
        ${ags.map((a) => {
          const c = !isMgr() && cell(a);
          const off = c && k(c) !== ref;
          return `<td${off ? ' class="price-off" style="background:rgba(240,144,90,.16);outline:1px solid var(--orange)"' : ''}>${p.is_service ? '<span class="tiny muted">service</span>' : `${qty(a.id, p.id)} <button data-stock="${a.id}:${p.id}" style="height:32px;padding:0 10px">+/−</button>`}
            ${c ? `<div class="row" style="gap:4px;margin-top:4px;flex-wrap:nowrap"><input type="number" value="${c.price_fc}" data-aprice="${a.id}:${p.id}" style="width:96px;height:32px" aria-label="Prix de ${esc(p.name)} à ${esc(a.name)}">${c.discount_pct ? `<span class="tiny mono">−${pctFr(c.discount_pct)}</span>` : ''}</div>` : ''}</td>`;
        }).join('')}
        <td>${isMgr() && !p.agency_id ? '<span class="tiny muted">commun</span>' : `<button data-prod="${p.id}" data-v="${p.active ? 0 : 1}">${p.active ? 'Retirer' : 'Remettre'}</button>`}</td></tr>`; }).join('')}
      </tbody></table></div></div>`;
    const BADGE = { ok: '<span class="badge b-ok">En stock</span>', bas: '<span class="badge b-warn">Stock bas</span>', rupture: '<span class="badge b-bad">Rupture</span>', service: '<span class="badge">Service</span>' };
    const renderList = () => {
      const term = $('#pSearch').value.trim().toLowerCase();
      const rows = list.filter((p) => (!term || p.name.toLowerCase().includes(term) || (p.barcode || '').toLowerCase().includes(term))
        && (filter === 'all' || (filter === 'ok' ? total(p) > 0 && !p.is_service : ['bas', 'rupture'].includes(state(p)))));
      $('#pList').innerHTML = rows.map((p) => `<button type="button" class="cartline" data-edit="${p.id}" style="height:auto;width:100%;background:transparent;border:0;border-bottom:1px solid #241A10;border-radius:0;padding:10px 4px;text-align:left;justify-content:flex-start">
        ${p.photo_url ? `<img class="thumb" src="/product-photos/${encodeURIComponent(p.photo_url)}" alt="" loading="lazy">` : '<span class="thumb" aria-hidden="true">▦</span>'}
        <span style="flex:1;min-width:0"><strong>${esc(p.name)}</strong><div class="tiny muted mono">${esc(p.barcode || 'sans code-barres')} · ${esc(p.category)}</div></span>
        <span style="text-align:right"><strong>${fc(p.price_fc)}</strong><div class="tiny">${p.is_service ? '' : `Qté ${total(p)} `}${BADGE[state(p)]}</div></span></button>`).join('')
        || '<p class="muted">Aucun produit.</p>';
    };
    pills($('#pFilter'), [['all', `Tous les produits (${counts.all})`], ['ok', `En stock (${counts.ok})`], ['bas', `Stock bas (${counts.bas})`]], filter, (v) => { filter = v; renderList(); });
    $('#pSearch').oninput = renderList;
    $('#pScan').onclick = async () => {
      const code = await scanCode(); if (!code) return;
      const p = products.find((x) => x.barcode === code);
      if (p) productForm({ product: p, ags: active });
      else { toast(`Code-barres capturé : ${code}`); productForm({ ags: active, barcode: code, products }); }
    };
    $('#newProd').onclick = () => productForm({ ags: active, products });
    renderList();
    if (openNewProduct) { openNewProduct = false; productForm({ ags: active, products }); }
    view.onchange = run(async (e) => {
      const ap = e.target.closest('[data-aprice]');
      if (ap) {
        const [a, p] = ap.dataset.aprice.split(':').map(Number);
        const r = await api(`/api/admin/products/${p}`, { method: 'PATCH', body: { price_fc: Number(ap.value), agency_id: a } });
        toast(r.price_gaps?.length ? 'Prix changé pour cette agence — différent des autres agences' : 'Prix changé pour cette agence');
        refreshBadges(); return pages.articles();
      }
      const i = e.target.closest('[data-price]'); if (!i) return;
      const r = await api(`/api/admin/products/${i.dataset.price}`, { method: 'PATCH', body: { price_fc: Number(i.value) } });
      toast(isMgr() ? (r.price_gaps?.length ? 'Prix changé pour votre agence — différent des autres agences' : 'Prix changé pour votre agence') : 'Prix changé dans toutes les agences');
      refreshBadges(); return pages.articles();
    });
    view.onclick = run(async (e) => {
      const ed = e.target.closest('[data-edit]');
      if (ed) return productForm({ product: products.find((p) => p.id === Number(ed.dataset.edit)), ags: active, products });
      const s = e.target.closest('[data-stock]');
      if (s) {
        const [a, p] = s.dataset.stock.split(':').map(Number);
        const d = prompt('Quantité reçue (ex. 20) ou retirée (ex. -3)'); if (!d) return;
        await api('/api/admin/stock', { method: 'POST', body: { agency_id: a, product_id: p, delta: Number(d) } }); return pages.articles();
      }
      const p = e.target.closest('[data-prod]');
      if (p) { await api(`/api/admin/products/${p.dataset.prod}`, { method: 'PATCH', body: { active: p.dataset.v === '1' } }); pages.articles(); }
    });
  },

  // ---------------- Tarifs ----------------
  async tarifs() {
    const t = await api('/api/admin/rates');
    const S = t.settings;
    const secteurs = [...new Set(t.communes.map((c) => c.secteur))];
    const field = (name, label, attrs = 'type="number" min="0"') => `<label class="f">${label}<input name="${name}" ${attrs} value="${esc(S[name] ?? '')}"></label>`;
    view.innerHTML = `<div class="card stack" style="margin-bottom:20px"><div class="spread"><h2 style="margin:0">Code PIN vendeur</h2>
        <span class="badge ${t.seller_pin_set ? 'b-ok' : 'b-warn'}">${t.seller_pin_set ? 'Défini' : 'Pas encore défini'}</span></div>
        <p class="muted small" style="margin:0">4 chiffres. Il faut ce code pour quitter le « Mode vendeur » et revenir au back-office. Il est enregistré chiffré, personne ne peut le relire.</p>
        <form id="pinF" class="grid" style="align-items:end">
          ${t.seller_pin_set ? '<label class="f">Ancien code PIN<input name="old_pin" type="password" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" required autocomplete="off"></label>' : ''}
          <label class="f">${t.seller_pin_set ? 'Nouveau code PIN' : 'Code PIN (4 chiffres)'}<input name="pin" type="password" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" required autocomplete="off"></label>
          <label class="f">Confirmer<input name="pin2" type="password" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" required autocomplete="off"></label>
          <button class="primary">${t.seller_pin_set ? 'Changer le code PIN' : 'Définir le code PIN'}</button>
        </form></div>
      <form id="f" class="stack" style="gap:20px"><div class="spread"><h1>Tarifs et réglages</h1><button class="primary">Enregistrer</button></div>
      <div class="card stack"><h2>Prix calculé pour chaque trajet</h2>
        <p class="muted small" style="margin:0">Prix = prise en charge + carburant + temps de trajet. Carburant = distance × consommation × prix du litre.
          Temps = distance ÷ vitesse ; à l'heure de pointe la vitesse est plus basse, donc le trajet est plus long. Aucun supplément en %.</p>
        <div class="grid">
          ${field('base_petit_fc', 'Prise en charge · petit (FC)')}
          ${field('base_moyen_fc', 'Prise en charge · moyen (FC)')}
          ${field('base_grand_fc', 'Prise en charge · grand (FC)')}
          ${field('fuel_price_fc', 'Prix du carburant (FC par litre)')}
          ${field('fuel_l_per_km', 'Consommation (litres par km)', 'type="number" min="0" step="0.001"')}
          ${field('minute_fc', 'Tarif à la minute de trajet (FC)')}
          ${field('speed_normal_kmh', 'Vitesse normale (km/h)')}
          ${field('speed_rush_kmh', 'Vitesse à l’heure de pointe (km/h)')}
          ${field('rush_hours', 'Heures de pointe (ex. 6-9,16-19 ; sauf dimanche)', 'type="text"')}
          ${field('road_factor', 'Détour moyen par la route (×)', 'type="number" min="1" step="0.05"')}
        </div>
        <div class="card" style="background:var(--bg)"><div class="label">Essai</div>
          <div class="grid" style="grid-template-columns:1fr 1fr 120px auto;align-items:end"><select id="tFrom"></select><select id="tTo"></select>
          <select id="tSize"><option>petit</option><option>moyen</option><option>grand</option></select><button type="button" id="tGo">Calculer</button></div>
          <div id="tOut" class="small" style="margin-top:8px"></div><p class="tiny muted" style="margin:6px 0 0">Enregistrez d'abord pour essayer les nouveaux réglages.</p></div>
      </div>
      <div class="card stack"><div class="spread"><h2 style="margin:0">E-mail automatique</h2>
          <span class="chip" style="${t.email_configured ? '' : 'background:#3a1d12;color:#F4B683'}">E-mail : ${t.email_configured ? 'configuré' : 'non configuré'}</span></div>
        <p class="muted small" style="margin:0">${t.email_configured ? 'Les e-mails (code de livraison, confirmations) partent automatiquement.'
          : 'Les e-mails sont seulement enregistrés dans Notifications. Le compte d’envoi (SMTP) se règle sur le serveur, dans /opt/fenix/.env.'}</p></div>
      <div class="card stack"><h2>Carte</h2>
        <p class="muted small" style="margin:0">Fond de carte CARTO. Demandez une clé gratuite sur carto.com/basemaps/apikey (usage commercial gratuit jusqu'à 1 million de tuiles par mois), puis collez-la ici.</p>
        <div class="grid">${field('carto_api_key', 'Clé CARTO (fond de carte)', 'type="text" autocomplete="off"')}</div></div>
      <div class="card stack"><h2>Numéros Mobile Money de l'entreprise</h2>
        <p class="muted small" style="margin:0">Affichés aux clients pour payer avant le départ du colis.</p>
        <div class="grid">
          ${field('momo_mpesa', 'M-Pesa', 'type="tel"')}${field('momo_airtel', 'Airtel Money', 'type="tel"')}${field('momo_orange', 'Orange Money', 'type="tel"')}
        </div></div>
      <div class="card grid">
        <label class="f">Nom de la société<input name="company_name" value="${esc(S.company_name)}"></label>
        <label class="f">Adresse (sur les reçus)<input name="company_address" value="${esc(S.company_address ?? '')}"></label>
        <label class="f">Téléphone (sur les reçus)<input name="company_phone" type="tel" value="${esc(S.company_phone ?? '')}"></label>
        <label class="f">Taux du jour : 1 $ = … FC<input name="usd_rate_fc" id="usdRateSetting" type="number" min="100" step="1" inputmode="numeric" value="${esc(S.usd_rate_fc ?? '')}" placeholder="Ex. 2800"></label>
        <label class="f">Supplément express (FC)<input name="express_supplement_fc" type="number" value="${esc(S.express_supplement_fc)}"></label>
        <label class="f">Assurance (% de la valeur)<input name="insurance_pct" type="number" step="0.1" value="${esc(S.insurance_pct)}"></label>
        <label class="f">Deuxième tentative / retour (FC)<input name="retry_fee_fc" type="number" value="${esc(S.retry_fee_fc)}"></label>
        <label class="f">Part du livreur salarié (% du prix)<input name="driver_share_salarie_pct" type="number" min="0" max="100" value="${esc(S.driver_share_salarie_pct ?? 0)}"></label>
        <label class="f">Part du livreur indépendant (% du prix)<input name="driver_share_independant_pct" type="number" min="0" max="100" value="${esc(S.driver_share_independant_pct ?? 0)}"></label>
        <label class="f">Commission point relais (%)<input name="relay_commission_pct" type="number" value="${esc(S.relay_commission_pct)}"></label>
      </div>
      <div class="card stack"><h2>Secteurs des communes</h2><p class="muted small" style="margin:0">Servent au tri des colis au dépôt (étagères), pas au prix.</p>
      <div class="grid">${t.communes.map((c) => `<label class="f">${esc(c.name)}<select data-commune="${esc(c.name)}">${secteurs.map((s) => `<option ${s === c.secteur ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label>`).join('')}</div></div>
      </form>`;
    $('#pinF').onsubmit = run(async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      if (f.pin !== f.pin2) throw new Error('Les deux codes PIN ne sont pas identiques');
      await api('/api/admin/seller-pin', { method: 'PUT', body: { pin: f.pin, old_pin: f.old_pin } });
      toast('Code PIN enregistré'); await refreshSeller(); pages.tarifs();
    });
    $('#f').onsubmit = run(async (e) => {
      e.preventDefault();
      const settings = Object.fromEntries(new FormData(e.target));
      const communes = $$('[data-commune]').map((s) => ({ name: s.dataset.commune, secteur: s.value }));
      await api('/api/admin/rates', { method: 'PUT', body: { settings, communes } }); toast('Réglages enregistrés');
    });
    fillCommunes($('#tFrom'), t.communes); fillCommunes($('#tTo'), t.communes);
    $('#tFrom').value = 'Gombe'; $('#tTo').value = 'Limete';
    $('#tGo').onclick = run(async () => {
      const q = await api('/api/quote?detail=1', { method: 'POST', body: { from_commune: $('#tFrom').value, to_commune: $('#tTo').value, size: $('#tSize').value } });
      $('#tOut').innerHTML = quoteLines(q) + `<div class="spread"><strong>Total</strong><strong>${fc(q.price_fc)}</strong></div>`;
    });
  },

  // ---------------- Historique des ventes (caisse au comptoir) ----------------
  async ventes() {
    view.innerHTML = `<div class="stack"><h1>Historique des ventes</h1>
      <form id="hs" class="card grid" style="align-items:end">
        <label class="f">N° de reçu ou date<input name="q" placeholder="#000012 ou 28/11/2026"></label>
        <label class="f">Du<input name="from" type="date"></label><label class="f">Au<input name="to" type="date"></label>
        <label class="row small"><input type="checkbox" name="proof" value="missing"> Preuves manquantes seulement (photo ou téléphone)</label>
        <button class="blue">Chercher</button></form>
      <p class="small muted" style="margin:0">Règle de l'entreprise : chaque paiement Mobile Money est prouvé par la photo de la notification. La photo reste interne, elle n'est jamais sur le reçu du client.</p>
      <div class="card scroll"><table><thead><tr><th>Reçu</th><th>Date</th><th>Vendeur</th><th>Produits</th><th>Total</th><th>Moyen</th><th>Référence · téléphone</th><th>Preuve</th></tr></thead><tbody id="hRows"></tbody></table>
      <div class="spread" style="margin-top:10px"><span id="hInfo" class="small muted"></span><span class="row"><button id="hPrev" type="button">Précédent</button><button id="hNext" type="button">Suivant</button></span></div></div></div>`;
    let page = 1;
    const load = run(async () => {
      const f = Object.fromEntries(new FormData($('#hs')));
      const r = await api('/api/admin/sales?' + new URLSearchParams({ ...f, page }));
      page = r.page;
      $('#hRows').innerHTML = r.rows.map((s) => `<tr><td><a class="mono" href="/api/agency/sales/${s.id}/recu?agency_id=${s.agency_id}" target="_blank" rel="noopener">${esc(s.receipt_no)}</a><div class="tiny muted">${esc(s.agency_name)}</div></td>
        <td class="small">${when(s.created_at)}</td><td class="small">${esc(s.seller || '—')}</td><td class="small">${esc(s.products || '')}</td>
        <td><strong>${fc(s.total_fc)}</strong>${s.discount_fc ? `<div class="tiny muted">remise ${fc(s.discount_fc)}</div>` : ''}</td><td class="small">${esc(PAY[s.pay_method] || s.pay_method)}${s.currency === 'USD' ? `<div><span class="badge b-warn">$</span> apporté ${usd(s.received_usd)}</div><div class="tiny muted">taux ${fc(s.rate_fc)} · monnaie ${fc(s.change_fc ?? 0)}</div>` : ''}${s.currency === 'MIX' ? `<div><span class="badge b-warn">Mixte</span> apporté ${usd(s.received_usd)} + ${fc(Math.max(0, (s.total_fc + (s.change_fc ?? 0)) - Math.round(s.received_usd * s.rate_fc)))}</div><div class="tiny muted">taux ${fc(s.rate_fc)} · monnaie ${fc(s.change_fc ?? 0)}</div>` : ''}</td>
        <td class="small mono">${esc(s.payment_ref || '—')}${s.payer_phone ? `<div class="tiny">${esc(s.payer_phone)}</div>` : ['mpesa', 'orange', 'airtel'].includes(s.pay_method) ? '<div class="tiny" style="color:var(--bad)">téléphone manquant</div>' : ''}</td>
        <td>${s.has_proof ? `<button type="button" class="ghost" data-proof="${s.id}" data-no="${esc(s.receipt_no)}" style="height:auto;padding:0" aria-label="Voir la preuve ${esc(s.receipt_no)}"><img class="thumb" src="/api/admin/sales/${s.id}/proof" alt="" loading="lazy"></button>`
          : s.proof_missing ? '<span class="badge b-bad">PREUVE MANQUANTE</span>' : '<span class="tiny muted">—</span>'}</td></tr>`).join('')
        || '<tr><td colspan="8" class="muted">Aucune vente trouvée.</td></tr>';
      $('#hInfo').textContent = `${r.total} vente${r.total > 1 ? 's' : ''} · page ${r.page} / ${r.pages}`;
      $('#hPrev').disabled = r.page <= 1; $('#hNext').disabled = r.page >= r.pages;
    });
    $('#hs').onsubmit = (e) => { e.preventDefault(); page = 1; load(); };
    $('#hPrev').onclick = () => { page--; load(); }; $('#hNext').onclick = () => { page++; load(); };
    view.onclick = (e) => {
      const b = e.target.closest('[data-proof]'); if (!b) return;
      open(`<h2>Preuve de paiement ${esc(b.dataset.no)}</h2><p class="tiny muted" style="margin:0">Document interne : ne pas partager (numéro du client, solde de l'entreprise).</p>
        <img src="/api/admin/sales/${Number(b.dataset.proof)}/proof" alt="Photo de la notification Mobile Money" style="max-width:100%;border-radius:10px">`);
    };
    await load();
  },

  // ---------------- Rapports de la caisse ----------------
  async rapports() {
    let period = 'today';
    view.innerHTML = `<div class="stack" style="gap:20px"><div class="spread"><h1>Rapports caisse</h1><div class="pills" id="rp"></div></div>
      <div id="rOut" class="stack" style="gap:20px"></div></div>`;
    const LBL = { today: 'aujourd’hui', week: 'sur 7 jours', month: 'sur 30 jours' };
    const load = run(async () => {
      const r = await api('/api/admin/report-sales?period=' + period);
      const max = Math.max(1, ...r.by_day.map((d) => d.revenue_fc));
      const day = (s) => new Date(s + 'T12:00:00Z').toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
      $('#rOut').innerHTML = `<div class="grid">
        ${[['Ventes totales', fc(r.total_sales_fc)], ['Transactions', r.transactions], ['Articles vendus', r.products_sold], ['Valeur du stock', fc(r.stock_value_fc)]]
          .map(([l, v]) => `<div class="card kpi"><div class="label">${l}</div><div class="v" style="font-size:22px">${v}</div></div>`).join('')}</div>
        <div class="card stack"><h2 style="margin:0">Bilan ${LBL[period]}</h2>
          <table><tbody><tr><td>Chiffre d'affaires (ventes, remises déduites)</td><td style="text-align:right"><strong>${fc(r.revenue_fc)}</strong></td></tr>
          <tr><td class="small muted">dont payé en $</td><td class="small" style="text-align:right">${usd(r.usd_received)} (${fc(r.usd_received_fc)})</td></tr>
          <tr><td>Coût d'achat des articles vendus</td><td style="text-align:right">− ${fc(r.cogs_fc)}</td></tr>
          <tr><td><strong>Bénéfice brut</strong></td><td style="text-align:right"><strong style="color:var(${r.gross_profit_fc < 0 ? '--bad' : '--ok'})">${fc(r.gross_profit_fc)}</strong></td></tr></tbody></table>
          <p class="tiny muted" style="margin:0">Les services et les articles sans prix d'achat comptent avec un coût de 0 FC.</p></div>
        <div class="card stack"><h2 style="margin:0">Par moyen de paiement</h2>
          <table><thead><tr><th>Moyen</th><th style="text-align:right">Ventes</th><th style="text-align:right">Total</th></tr></thead><tbody id="byMethod">
          ${r.by_method.map((x) => `<tr><td>${esc(x.label)}</td><td style="text-align:right">${x.count}</td><td style="text-align:right">${fc(x.total_fc)}</td></tr>`).join('')}</tbody></table></div>
        <div class="card stack"><div class="spread"><h2 style="margin:0">Par produit</h2><span class="small muted">Du plus vendu au moins vendu, ${LBL[period]}</span></div>
          ${r.by_product.length ? `<div class="scroll"><table><thead><tr><th>Produit</th><th style="text-align:right">Vendus</th><th style="text-align:right">Recettes</th>
            <th style="text-align:right">Coût d'achat</th><th style="text-align:right">Bénéfice</th><th style="text-align:right">Stock restant</th></tr></thead><tbody id="byProduct">
            ${r.by_product.map((x) => `<tr><td>${esc(x.name)}</td><td style="text-align:right">${x.sold}</td><td style="text-align:right"><strong>${fc(x.revenue_fc)}</strong></td>
              <td style="text-align:right">${fc(x.cogs_fc)}</td><td style="text-align:right;color:var(${x.profit_fc < 0 ? '--bad' : '--ink'})">${fc(x.profit_fc)}</td>
              <td style="text-align:right">${x.stock_left === null ? '—' : x.stock_left}</td></tr>`).join('')}</tbody>
            <tfoot><tr><th>Total</th><th style="text-align:right">${r.by_product.reduce((t, x) => t + x.sold, 0)}</th>
              <th style="text-align:right">${fc(r.by_product.reduce((t, x) => t + x.revenue_fc, 0))}</th><th style="text-align:right">${fc(r.by_product.reduce((t, x) => t + x.cogs_fc, 0))}</th>
              <th style="text-align:right">${fc(r.by_product.reduce((t, x) => t + x.profit_fc, 0))}</th><th></th></tr></tfoot></table></div>`
            : '<p class="muted" style="margin:0">Aucun produit vendu sur cette période.</p>'}
          <p class="tiny muted" style="margin:0">Recettes après remises. Stock restant : total de toutes les agences (« — » pour les services).</p></div>
        <div class="card stack"><h2 style="margin:0">Ventes par jour (FC)</h2>
          <div class="bars" role="img" aria-label="Ventes par jour, ${LBL[period]}">${r.by_day.map((d) => `<div class="bar" tabindex="0">
            <i style="height:${d.revenue_fc ? Math.max(2, (d.revenue_fc / max) * 100) : 0}%"></i><span class="tip">${day(d.day)} · ${fc(d.revenue_fc)} · ${d.transactions} vente${d.transactions > 1 ? 's' : ''}</span></div>`).join('')}</div>
          <div class="bars-x"><span>${day(r.by_day[0].day)}</span><span>max ${fc(max)}</span><span>${day(r.by_day.at(-1).day)}</span></div>
          <details><summary class="small">Voir les chiffres</summary><table><thead><tr><th>Jour</th><th>Transactions</th><th>Ventes</th></tr></thead><tbody>
            ${r.by_day.map((d) => `<tr><td>${day(d.day)}</td><td>${d.transactions}</td><td>${fc(d.revenue_fc)}</td></tr>`).join('')}</tbody></table></details></div>`;
    });
    pills($('#rp'), [['today', 'Aujourd’hui'], ['week', 'Semaine'], ['month', 'Mois']], period, (v) => { period = v; load(); });
    await load();
  },

  async paiements() {
    const rows = await api('/api/admin/payments');
    view.innerHTML = `<div class="stack"><h1>Paiements à confirmer</h1>
      <p class="muted" style="margin:0">Le client paie avant le départ du colis. Vérifiez la référence Mobile Money sur le téléphone de l'entreprise, puis confirmez.
        Les espèces se confirment au comptoir d'une agence. Tant que ce n'est pas confirmé, aucun livreur ne peut prendre le colis.</p>
      <div class="card scroll"><table><thead><tr><th>N° de suivi</th><th>Expéditeur</th><th>Trajet</th><th>Montant</th><th>Moyen · référence</th><th></th></tr></thead><tbody>
      ${rows.map((s) => `<tr><td>${esc(s.tracking)}<div class="tiny muted">${when(s.created_at)}</div></td>
        <td>${esc(s.sender_name)}<div class="tiny muted">${esc(s.sender_phone)}</div></td><td class="small">${esc(s.from_commune)} → ${esc(s.to_commune)}</td>
        <td><strong>${fc(s.total_fc)}</strong>${s.cod_amount_fc ? `<div class="tiny muted">livraison ${fc(s.price_fc)} + marchandise ${fc(s.cod_amount_fc)} (au commerçant)</div>` : ''}</td><td class="small">${esc(PAY[s.pay_method] || s.pay_method)}${s.payment_ref ? `<div class="tiny">${esc(s.payment_ref)}</div>` : '<div class="tiny muted">référence pas encore reçue</div>'}</td>
        <td>${s.pay_method === 'cash' ? '<span class="small muted">Au comptoir</span>' : s.payment_ref ? `<button class="primary" data-confirm="${esc(s.tracking)}">Paiement vérifié</button>` : '<span class="small muted">En attente du client</span>'}</td></tr>`).join('')
        || '<tr><td colspan="6" class="muted">Aucun paiement en attente.</td></tr>'}
      </tbody></table></div></div>`;
    view.querySelector('tbody').onclick = run(async (e) => {
      const b = e.target.closest('[data-confirm]'); if (!b) return;
      if (!confirm(`Confirmer le paiement de ${b.dataset.confirm} ?`)) return;
      await api(`/api/admin/shipments/${encodeURIComponent(b.dataset.confirm)}/confirm-payment`, { method: 'POST', body: {} });
      toast('Paiement confirmé'); pages.paiements();
    });
  },

  async compte() {
    const { user } = await api('/api/me');
    view.innerHTML = `<div class="stack" style="max-width:560px"><h1>Mon compte</h1>
      <form id="meInfo" class="card stack"><div class="label">Connexion</div>
        <label class="f">Nom<input name="name" value="${esc(user.name || '')}"></label>
        <label class="f">Numéro de téléphone (sert à se connecter)<input name="phone" type="tel" value="${esc(user.phone)}"></label>
        <button class="primary">Enregistrer</button></form>
      <form id="mePass" class="card stack"><div class="label">Changer le mot de passe</div>
        <label class="f">Mot de passe actuel<input name="current" type="password" required autocomplete="current-password"></label>
        <label class="f">Nouveau mot de passe (8 caractères minimum)<input name="password" type="password" minlength="8" maxlength="72" required autocomplete="new-password"></label>
        <label class="f">Répéter le nouveau mot de passe<input name="again" type="password" minlength="8" maxlength="72" required autocomplete="new-password"></label>
        <button class="primary">Changer le mot de passe</button></form></div>`;
    $('#meInfo').onsubmit = run(async (e) => {
      e.preventDefault(); const f = new FormData(e.target);
      await api('/api/me', { method: 'PATCH', body: { name: f.get('name'), phone: f.get('phone') } });
      toast('Enregistré. Utilisez ce numéro à la prochaine connexion.');
    });
    $('#mePass').onsubmit = run(async (e) => {
      e.preventDefault(); const f = new FormData(e.target);
      if (f.get('password') !== f.get('again')) { toast('Les deux nouveaux mots de passe ne sont pas pareils'); return; }
      await api('/api/me/password', { method: 'POST', body: { current: f.get('current'), password: f.get('password') } });
      e.target.reset(); toast('Mot de passe changé');
    });
  },
  async sms() {
    const [rows, alerts] = await Promise.all([api('/api/admin/notifications'), api('/api/messages/alerts')]);
    const st = { envoye: 'Envoyé', enregistre: 'Enregistré', envoi: 'En cours', echec: 'Échec' };
    view.innerHTML = `<div class="stack"><h1>Notifications</h1>
      <div class="card stack" id="priceAlerts"><h2 style="margin:0">Prix différents entre agences (${alerts.length})</h2>
        ${alerts.length ? `<table><tbody>${alerts.map((a) => `<tr><td class="small mono">${when(a.created_at)}</td><td><strong>${esc(a.message)}</strong></td></tr>`).join('')}</tbody></table>`
          : '<p class="muted small" style="margin:0">Aucun écart : chaque produit a le même prix et la même remise dans toutes les agences.</p>'}</div><p class="muted" style="margin:0">SMS et e-mails envoyés automatiquement aux clients et aux vendeurs. « Enregistré » : aucun fournisseur SMS ou e-mail n'est encore branché (voir le guide d'installation).</p>
      <div class="card scroll"><table><thead><tr><th>Date</th><th>Canal</th><th>Pour</th><th>Colis</th><th>Message</th><th>État</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td class="small">${when(r.created_at)}</td><td>${r.channel === 'email' ? 'E-mail' : 'SMS'}</td>
        <td>${r.audience === 'client' ? 'Client' : r.audience === 'vendeur' ? 'Vendeur' : '—'}<div class="tiny muted">${esc(r.to_addr)}</div></td>
        <td class="small">${esc(r.tracking || r.merchant_name || '')}</td>
        <td class="small">${r.subject ? `<strong>${esc(r.subject)}</strong><br>` : ''}${esc(r.message)}</td>
        <td class="small">${esc(st[r.status] || r.status)}${r.error ? `<div class="tiny muted">${esc(r.error)}</div>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">Aucune notification</td></tr>'}
      </tbody></table></div></div>`;
  }
};

// Détail d'un colis (historique, actions)
view.addEventListener('click', run(async (e) => {
  const a = e.target.closest('[data-detail]'); if (!a) return;
  e.preventDefault();
  const s = await api('/api/admin/shipments/' + a.dataset.detail);
  open(`<div class="spread"><h2>${esc(s.tracking)}</h2>${badge(s.status, s.label)}</div>
    <div class="grid2 small">
      <div><div class="label">De</div>${esc(s.sender_name)} · ${esc(s.sender_phone)}<br>${esc(s.from_commune)} · ${esc(s.from_landmark || '')}</div>
      <div><div class="label">À</div>${esc(s.recipient_name)} · ${esc(s.recipient_phone)}<br>${esc(s.to_commune)} · ${esc(s.to_landmark || 'Retrait en agence')}</div>
      <div><div class="label">Colis</div>${esc(s.size)} · ${esc(s.description || '')}<br>Prix ${fc(s.price_fc)} · ${esc(PAY[s.pay_method] || '')} · ${esc(PAY_STATE[s.payment_status] || (s.shipping_paid ? 'Payé' : ''))}${s.payment_ref ? ` · réf. ${esc(s.payment_ref)}` : ''}</div>
      <div><div class="label">Marchandise</div>${s.cod_amount_fc ? `${fc(s.cod_amount_fc)}, payée d'avance, reversée au commerçant` : '—'}${s.due.total ? `<br>Ancien colis, à encaisser : ${fc(s.due.total)}` : ''}</div>
    </div>
    ${s.photo ? `<a href="/photos/${esc(s.photo)}" target="_blank" rel="noopener">Voir la photo de livraison</a>` : ''}
    <ol class="timeline">${s.events.map((ev) => `<li><div><strong>${esc(ev.label)}</strong> <span class="tiny muted">${when(ev.created_at)} · ${esc(ev.user_name || '')}</span>${ev.note ? `<div class="small muted">${esc(ev.note)}</div>` : ''}</div></li>`).join('')}</ol>
    <div class="row">
      <a class="btn" href="/etiquette/${esc(s.tracking)}" target="_blank" rel="noopener">Étiquette</a>
      <button data-resend="${esc(s.tracking)}">Renvoyer un code au client</button>
      ${s.status === 'echec' ? `<button data-move="${esc(s.tracking)}" data-to="retour">Retour à l'expéditeur</button>` : ''}
      ${s.status === 'cree' ? `<button class="danger" data-move="${esc(s.tracking)}" data-to="annule">Annuler l'envoi</button>` : ''}
    </div>`);
}));
$('#dlgBody').addEventListener('click', run(async (e) => {
  const r = e.target.closest('[data-resend]');
  if (r) { await api(`/api/admin/shipments/${r.dataset.resend}/resend-code`, { method: 'POST' }); return toast('Nouveau code envoyé par SMS'); }
  const m = e.target.closest('[data-move]');
  if (m && confirm('Confirmer ?')) { await api(`/api/admin/shipments/${m.dataset.move}/status`, { method: 'POST', body: { status: m.dataset.to } }); dlg.close(); toast('Statut changé'); go('colis'); }
}));

// Coordonnées d'une agence (affichage) et fiche de modification.
function agencyContactHtml(a) {
  const rows = [['Adresse', a.address], ['E-mail', a.email], ['Téléphone', a.phone]];
  return rows.map(([l, v]) => `<div data-contact="${l}"><span class="tiny muted">${l} :</span> ${v ? esc(v) : '<span class="muted">—</span>'}</div>`).join('');
}
function agencyForm(a, done) {
  const owner = !isMgr();
  open(`<form id="agF" class="stack"><h2 style="margin:0">${esc(a.name)} — coordonnées</h2>
    ${owner ? `<label class="f">Nom<input name="name" required value="${esc(a.name)}"></label>
      <label class="f">Commission (%)<input name="commission_pct" type="number" min="0" max="100" step="0.5" value="${esc(a.commission_pct ?? 0)}"></label>` : ''}
    <label class="f">Adresse complète<input name="address" maxlength="200" value="${esc(a.address || '')}" placeholder="N°, avenue, quartier, commune"></label>
    <label class="f">E-mail<input name="email" type="email" maxlength="120" value="${esc(a.email || '')}"></label>
    <label class="f">Téléphone<input name="phone" type="tel" maxlength="20" value="${esc(a.phone || '')}"></label>
    <button class="primary">Enregistrer</button></form>`);
  $('#agF').onsubmit = run(async (e) => {
    e.preventDefault();
    await api(`/api/admin/agencies/${a.id}`, { method: 'PATCH', body: Object.fromEntries(new FormData(e.target)) });
    dlg.close(); toast('Coordonnées de l’agence enregistrées'); done();
  });
}

// Badges (messages non lus, alertes de prix) et alertes du manager en haut de page.
async function refreshBadges() {
  try {
    const u = await api('/api/messages/unread');
    $('#msgBadge').textContent = u.unread; $('#msgBadge').classList.toggle('hidden', !u.unread);
    $('#alertBadge').textContent = u.alerts; $('#alertBadge').classList.toggle('hidden', isMgr() || !u.alerts);
    if (isMgr()) {
      const al = u.alerts ? await api('/api/messages/alerts') : [];
      $('#topAlerts').innerHTML = al.map((a) => `<div class="pos-banner warn" role="alert" data-price-alert>⚠ ${esc(a.message)}</div>`).join('');
    }
  } catch { /* hors ligne : on réessaie plus tard */ }
}
setInterval(() => { if (!document.hidden && !$('#app').classList.contains('hidden')) refreshBadges(); }, 30000);

const go = run(async (name) => {
  if (!pages[name]) name = isMgr() ? 'monagence' : 'dashboard';
  if (isMgr() && !MANAGER_PAGES.includes(name)) name = 'administrative';
  $$('.sidebar [data-go]').forEach((b) => (b.dataset.go === name ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
  view.onclick = null; view.onchange = null;
  history.replaceState(null, '', '#' + name);
  await pages[name]();
});
document.addEventListener('click', (e) => { const b = e.target.closest('[data-go]'); if (b) go(b.dataset.go); });
$('#out').onclick = logout;

// ----- Mode vendeur -----
async function refreshSeller() {
  const set = (await api('/api/admin/rates')).seller_pin_set;
  $('#sellerBtn').disabled = !set; $('#sellerHelp').classList.toggle('hidden', set);
  $('#sellerBtn').title = set ? 'La caisse seulement ; retour avec le code PIN' : 'Définissez d’abord un code PIN';
}
const startSeller = (agencyId) => {
  try { localStorage.setItem(SELLER_KEY, '1'); localStorage.setItem(SELLER_AGENCY, String(agencyId)); } catch { /* rien */ }
  location.href = `/agence/?agency_id=${agencyId}#vente`;
};
$('#sellerBtn').onclick = run(async () => {
  const ags = (await api('/api/admin/agencies')).filter((a) => a.active);
  if (!ags.length) throw new Error('Créez d’abord une agence');
  if (ags.length === 1) return startSeller(ags[0].id);
  open(`<h2>Mode vendeur</h2><p class="small muted" style="margin:0">L'écran ne montrera plus que la vente au comptoir. Pour revenir ici, il faudra le code PIN.</p>
    <label class="f">Agence de la caisse<select id="sellAg">${ags.map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select></label>
    <button class="primary" type="button" id="sellGo">Passer en mode vendeur</button>`);
  $('#sellGo').onclick = () => startSeller(Number($('#sellAg').value));
});
requireLogin(['admin', 'manager'], (u) => {
  ME = u;
  if (isMgr()) {
    // Le manager voit seulement son côté. « Administrative » est visible, mais le serveur refuse l'accès (403).
    $$('.sidebar [data-go]').forEach((b) => b.classList.toggle('hidden', !MANAGER_PAGES.includes(b.dataset.go)));
    $('#sellerBtn').classList.add('hidden'); $('#sellerHelp').classList.add('hidden');
    $('[data-go="equipe"]').textContent = 'Livreurs et vendeurs'; $('[data-go="articles"]').textContent = 'Produits et stock';
    $('#openPos').textContent = 'Caisse d’agence';
    $('#who').textContent = `Manager · ${u.name}`;
    refreshBadges();
    return go(location.hash.slice(1) || 'monagence');
  }
  $('[data-go="administrative"]').classList.add('hidden'); $('[data-go="monagence"]').classList.add('hidden');
  $('#who').textContent = `Propriétaire · ${u.name}`;
  refreshBadges();
  refreshSeller().catch(() => {}); go(location.hash.slice(1) || 'dashboard');
});
