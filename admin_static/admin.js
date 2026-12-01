let token = sessionStorage.getItem('nova_admin'), me = null, tab = 'overview', sel = null, supportRefresh = null;
const root = $('#app'), call = (p, o = {}) => api(p, { ...o, token });
const isAdmin = () => me.role === 'admin';
const FLOW = { pending_payment: ['cancelled'], processing: ['shipped', 'cancelled'], shipped: ['delivered'], delivered: ['refunded'], cancelled: [], refunded: [] };
const out = () => { token = null; me = null; sessionStorage.removeItem('nova_admin'); render(); };
const guard = fn => async (...a) => { try { return await fn(...a); } catch (x) { if (x.status === 401) { toast('Session expired', true); out(); } else toast(x.message, true); } };

async function boot() {
  if (token) { try { const s = await call('/api/admin/stats'); me = JSON.parse(sessionStorage.getItem('nova_admin_user')); } catch { token = null; } }
  render();
}
function render() {
  if (supportRefresh) { clearInterval(supportRefresh); supportRefresh = null; }
  $('#who').textContent = me ? me.name + ' · ' + me.role : '';
  root.replaceChildren(me ? shell() : login());
}

function login() {
  const err = h('div', { class: 'err', role: 'alert' });
  return h('div', { class: 'panel narrow' }, h('h2', { class: 't' }, 'Staff sign in'), h('p', { class: 'muted' }, 'Authorised NØVA staff only. Activity is logged.'),
    h('form', { onsubmit: async e => {
      e.preventDefault(); err.textContent = '';
      try { const r = await api('/api/admin/login', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
        token = r.token; me = r.user; sessionStorage.setItem('nova_admin', token); sessionStorage.setItem('nova_admin_user', JSON.stringify(me)); tab = 'overview'; render();
      } catch (x) { err.textContent = x.message; } } },
      h('label', { for: 'e' }, 'Email'), h('input', { id: 'e', name: 'email', type: 'email', required: true, autocomplete: 'username' }),
      h('label', { for: 'p' }, 'Password'), h('input', { id: 'p', name: 'password', type: 'password', required: true, autocomplete: 'current-password' }),
      err, h('button', { class: 'btn full', type: 'submit' }, 'Sign in')));
}

function shell() {
  const tabs = [['overview', 'Overview'], ['orders', 'Orders'], ['support', 'Customer support'], ['products', 'Products'], ...(isAdmin() ? [['customers', 'Customers'], ['audit', 'Audit log']] : [])];
  const body = h('div', null, h('p', { class: 'muted' }, 'Loading…'));
  const views = { overview: vOverview, orders: vOrders, support: vSupport, products: vProducts, customers: vCustomers, audit: vAudit };
  guard(views[tab])(body);
  return h('div', { class: 'admin-grid' }, h('div', { class: 'panel side' },
    tabs.map(([k, l]) => h('button', { class: 'tab' + (k === tab ? ' on' : ''), onclick: () => { tab = k; sel = null; render(); } }, l)),
    h('button', { class: 'ghost', style: 'margin-top:10px', onclick: async () => { out(); } }, 'Sign out')), body);
}

const table = (head, rows) => h('div', { class: 'scroll' }, h('table', null, h('thead', null, h('tr', null, head.map(t => h('th', null, t)))), h('tbody', null, rows)));
const td = (...c) => h('td', null, ...c);

async function vOverview(el) {
  const s = await call('/api/admin/stats'), o = s.orders;
  el.replaceChildren(h('h2', { class: 't' }, 'Overview'), h('div', { class: 'stats', style: 'margin-top:14px' },
    h('div', { class: 'stat g' }, h('b', null, money(s.revenue_cents)), h('span', null, 'Revenue (active orders)')),
    h('div', { class: 'stat b' }, h('b', null, String(o.processing || 0)), h('span', null, 'Orders to ship')),
    h('div', { class: 'stat o' }, h('b', null, String(s.open_tickets)), h('span', null, 'Open support tickets')),
    h('div', { class: 'stat r' }, h('b', null, String(s.customers)), h('span', null, 'Customers'))),
    h('div', { class: 'panel' }, h('h3', { class: 't' }, 'Low stock'), s.low_stock.length ? s.low_stock.map(p => h('p', null, p.name + ' — ' + p.stock + ' left')) : h('p', { class: 'muted' }, 'All products are well stocked.')));
}

async function vOrders(el) {
  const status = h('select', { 'aria-label': 'Status' }, h('option', { value: '' }, 'All statuses'), Object.keys(FLOW).map(s => h('option', { value: s }, s)));
  const q = h('input', { placeholder: 'Order # or customer email' }), box = h('div');
  const load = guard(async () => {
    const rows = await call('/api/admin/orders?limit=100' + (status.value ? '&status=' + status.value : '') + (q.value ? '&q=' + encodeURIComponent(q.value) : ''));
    box.replaceChildren(rows.length ? table(['#', 'Customer', 'Items', 'Total', 'Status / payment', 'Placed', 'Action'], rows.map(o => {
      const next = FLOW[o.status].filter(n => n !== 'refunded' || o.payment_method !== 'cod'), pick = h('select', null, next.map(n => h('option', { value: n }, n)));
      const actions = [];
      if (isAdmin() && next.length) actions.push(pick, h('button', { class: 'btn sm', onclick: guard(async () => {
        if (pick.value === 'cancelled' || pick.value === 'refunded') if (!confirm('Mark order #' + o.id + ' as ' + pick.value + '?')) return;
        await call('/api/admin/orders/' + o.id, { method: 'PATCH', body: { status: pick.value } }); toast('Order updated'); load(); }) }, 'Apply'));
      if (isAdmin() && o.payment_method === 'cod' && o.payment_status === 'pending' && o.status === 'delivered')
        actions.push(h('button', { class: 'btn sm', onclick: guard(async () => {
          if (!confirm('Confirm cash was collected for order #' + o.id + '?')) return;
          await call('/api/admin/orders/' + o.id + '/cod-paid', { method: 'POST' }); toast('COD payment recorded'); load();
        }) }, 'Mark COD paid'));
      return h('tr', null, td('#' + o.id), td(h('div', null, o.name), h('div', { class: 'muted' }, o.email), h('div', { class: 'muted' }, o.address)),
        td(o.items.map(i => i.qty + '× ' + i.name + (i.size ? ' (' + i.color + ', size ' + i.size + ')' : '')).join(', ')), td(money(o.total_cents)),
        td(chip(o.status), h('div', { class: 'muted' }, (o.payment_method || 'legacy').toUpperCase() + ' · ' + (o.payment_status || 'unknown'))),
        td(when(o.created)), td(actions.length ? h('div', { class: 'row2' }, actions) : h('span', { class: 'muted' }, isAdmin() ? '—' : 'View only')));
    })) : h('p', { class: 'muted' }, 'No orders match.'));
  });
  status.addEventListener('change', load); q.addEventListener('keydown', e => e.key === 'Enter' && load());
  el.replaceChildren(h('h2', { class: 't' }, 'Orders'), h('div', { class: 'row2', style: 'margin:14px 0' }, status, q, h('button', { class: 'btn sm', onclick: load }, 'Search')), h('div', { class: 'panel' }, box));
  load();
}

async function vSupport(el) {
  const filter = h('select', { 'aria-label': 'Status' }, ['open', 'answered', 'closed', ''].map(s => h('option', { value: s }, s || 'all')));
  const list = h('div'), pane = h('div', { class: 'panel' }, h('p', { class: 'muted' }, 'Select a ticket.'));
  const load = guard(async () => {
    const ts = await call('/api/admin/tickets' + (filter.value ? '?status=' + filter.value : ''));
    list.replaceChildren(...(ts.length ? ts.map(t => h('button', { class: 'li' + (t.id === sel ? ' on' : ''), onclick: () => { sel = t.id; load(); open(t.id); } },
      h('b', null, '#' + t.id + ' ' + t.subject), h('span', { class: 'muted' }, t.name + ' · '), chip(t.status), ' ', chip(t.priority))) : [h('p', { class: 'muted' }, 'Nothing here 🎉')]));
  });
  const open = guard(async id => {
    const t = await call('/api/admin/tickets/' + id), box = h('textarea', { placeholder: 'Reply to customer…', maxlength: 2000 }), close = h('input', { type: 'checkbox', id: 'cl', style: 'width:auto' });
    const prio = h('select', null, ['low', 'normal', 'high'].map(p => h('option', { value: p, selected: p === t.priority }, p)));
    prio.addEventListener('change', guard(async () => { await call('/api/admin/tickets/' + id, { method: 'PATCH', body: { priority: prio.value } }); load(); }));
    pane.replaceChildren(h('div', { class: 'row2', style: 'justify-content:space-between' }, h('h3', { class: 't' }, '#' + t.id + ' ' + t.subject), prio),
      h('p', { class: 'muted' }, t.name + ' · ' + t.email + (t.order_id ? ' · Order #' + t.order_id : '')),
      h('div', { class: 'msg', style: 'background:rgba(74,168,255,.14)' }, h('div', { class: 'muted' }, 'Summary'), t.summary),
      ...t.messages.map(m => h('div', { class: 'msg ' + m.author_role }, h('div', { class: 'muted' }, m.author_role + ' · ' + when(m.created)), m.body)),
      box, h('div', { class: 'row2', style: 'margin-top:10px' }, h('label', { for: 'cl', style: 'margin:0' }, close, ' Close after sending'),
        h('button', { class: 'btn sm', onclick: guard(async () => { await call('/api/admin/tickets/' + id + '/reply', { method: 'POST', body: { body: box.value, close: close.checked } }); toast('Reply sent'); load(); open(id); }) }, 'Send reply')));
  });
  filter.addEventListener('change', load);
  el.replaceChildren(h('h2', { class: 't' }, 'Customer support'), h('div', { style: 'margin:14px 0' }, filter), h('div', { class: 'split' }, h('div', { class: 'panel' }, list), pane));
  load(); if (sel) open(sel);
  supportRefresh = setInterval(load, 15000);
}

const CATS = ['men', 'women', 'kids', 'unisex'], TYPES = ['sneakers', 'running', 'boots', 'sandals', 'formal', 'casual', 'sports'];
let editId = null;
const parseSizes = v => v.split(',').flatMap(x => { x = x.trim(); const m = x.match(/^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/); if (!m) return x ? [x] : []; const o = []; for (let n = +m[1]; n <= +m[2] && o.length < 30; n++) o.push(String(n)); return o; });
const fld = (l, el) => h('div', null, h('label', null, l), el);
const dotEl = hx => h('span', { style: 'display:inline-block;width:16px;height:16px;border-radius:50%;border:1px solid rgba(0,0,0,.2);vertical-align:middle;background:' + hx });

async function vProducts(el) {
  const rows = await call('/api/admin/products');
  const list = h('div', { class: 'panel' }, table(['Product', 'Category', 'Price', 'Stock', 'Status', ''], rows.map(p => {
    const actions = isAdmin() && h('div', { class: 'row2' },
      h('button', { class: 'btn sm', onclick: () => { editId = p.id; render(); } }, 'Edit'),
      h('button', { class: 'btn sm danger', onclick: guard(async () => {
        if (!confirm('Permanently delete "' + p.name + '" and its photos and sizes? Products with order history must be hidden instead.')) return;
        await call('/api/admin/products/' + p.id, { method: 'DELETE' });
        if (editId === p.id) editId = null;
        toast('Listing deleted'); render();
      }) }, 'Delete'));
    return h('tr', null, td(h('b', null, p.name), h('div', { class: 'muted' }, p.brand)), td(p.category + ' · ' + p.type),
      td(money(p.price_cents)), td(String(p.total_stock)),
      td(h('span', { class: 'chip ' + (p.active ? 'delivered' : 'cancelled') }, p.active ? 'listed' : 'hidden')), td(actions));
  })));
  el.replaceChildren(h('div', { class: 'row2', style: 'justify-content:space-between;margin-bottom:14px' }, h('h2', { class: 't' }, 'Products'),
    isAdmin() && h('button', { class: 'btn sm', onclick: () => { editId = 0; render(); } }, '+ Add shoe')),
    editId !== null && isAdmin() && editorView(rows.find(p => p.id === editId)), list);
}

function editorView(p0) {
  const isNew = !p0, p = p0 || { name: '', brand: '', tagline: '', description: '', category: 'men', type: 'sneakers', material: '', price_cents: 0, old_price_cents: 0, badge: '', color: '#4aa8ff', active: 1, images: [], variants: [] };
  const t = (k, label, max) => h('input', { 'aria-label': label, placeholder: label, maxlength: max, value: p[k] || '' });
  const sel = (label, arr, cur) => h('select', { 'aria-label': label }, arr.map(c => h('option', { value: c, selected: c === cur }, c)));
  const f = { name: t('name', 'Name', 80), brand: t('brand', 'Brand', 40), tagline: t('tagline', 'Short tagline', 120), material: t('material', 'Material', 60), badge: t('badge', 'New, Hot, Sale…', 12),
    description: h('textarea', { 'aria-label': 'Description', placeholder: 'Description, fit notes, care', maxlength: 1500 }, p.description),
    category: sel('Category', CATS, p.category), type: sel('Type', TYPES, p.type),
    price: h('input', { type: 'number', step: '0.01', min: '0', 'aria-label': 'Price', value: (p.price_cents / 100).toFixed(2) }),
    old: h('input', { type: 'number', step: '0.01', min: '0', 'aria-label': 'Old price', placeholder: 'optional', value: p.old_price_cents ? (p.old_price_cents / 100).toFixed(2) : '' }),
    color: h('input', { type: 'color', 'aria-label': 'Card glow colour', value: p.color, style: 'padding:2px;height:42px' }),
    active: h('input', { type: 'checkbox', checked: !!p.active, style: 'width:auto' }) };
  const save = guard(async () => {
    const body = { name: f.name.value, brand: f.brand.value, tagline: f.tagline.value, description: f.description.value, category: f.category.value, type: f.type.value, material: f.material.value,
      price_cents: Math.round(+f.price.value * 100), old_price_cents: Math.round(+f.old.value * 100) || 0, badge: f.badge.value, color: f.color.value, active: f.active.checked };
    if (isNew) { const r = await call('/api/admin/products', { method: 'POST', body }); editId = r.id; toast('Created. Now add colours, sizes and photos.'); }
    else { await call('/api/admin/products/' + p.id, { method: 'PATCH', body }); toast('Saved'); }
    render();
  });
  const details = h('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:0 14px' },
    fld('Name', f.name), fld('Brand', f.brand), fld('Category', f.category), fld('Type', f.type), fld('Price ($)', f.price), fld('Old price ($)', f.old), fld('Material', f.material), fld('Badge', f.badge), fld('Card glow colour', f.color), fld('Tagline', f.tagline));
  const head = h('div', null, h('h3', { class: 't' }, isNew ? 'New shoe' : 'Edit: ' + p.name), details, fld('Description', f.description),
    h('div', { class: 'row2', style: 'margin-top:14px' }, h('label', { style: 'margin:0' }, f.active, ' Listed in store'), h('button', { class: 'btn sm', onclick: save }, isNew ? 'Create' : 'Save details'),
      h('button', { class: 'ghost', onclick: () => { editId = null; render(); } }, 'Close')));
  if (isNew) return h('div', { class: 'panel', style: 'margin-bottom:16px' }, head);

  // ---- photos (resized in the browser, then verified again by the server)
  const colors = [...new Set(p.variants.map(v => v.color))];
  const fi = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', 'aria-label': 'Photo file' });
  const cs = h('select', { 'aria-label': 'Photo colour' }, h('option', { value: '' }, 'Shows for all colours'), colors.map(c => h('option', { value: c }, 'Only ' + c)));
  const upload = guard(async () => {
    const file = fi.files[0]; if (!file) return toast('Choose a photo first', true);
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return toast('Use a JPG, PNG or WebP photo', true);
    const url = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(file); });
    const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = url; });
    const sc = Math.min(1, 1200 / Math.max(img.width, img.height)), cv = document.createElement('canvas'); cv.width = Math.round(img.width * sc); cv.height = Math.round(img.height * sc);
    const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height); cx.drawImage(img, 0, 0, cv.width, cv.height);
    await call('/api/admin/products/' + p.id + '/images', { method: 'POST', body: { data: cv.toDataURL('image/jpeg', 0.85).split(',')[1], color_name: cs.value || null } });
    toast('Photo added'); render();
  });
  const photos = h('div', null, h('h3', { class: 't', style: 'margin-top:22px' }, 'Photos'),
    h('div', { class: 'row2' }, p.images.length ? p.images.map(i => h('div', { style: 'text-align:center' }, h('img', { src: i.url, alt: '', style: 'width:84px;height:84px;object-fit:cover;border-radius:12px;display:block' }),
      h('div', { class: 'muted' }, i.color || 'all colours'), h('button', { class: 'ghost', style: 'padding:4px 10px;font-size:12px', onclick: guard(async () => { await call('/api/admin/images/' + i.id, { method: 'DELETE' }); render(); }) }, 'Remove'))) : h('p', { class: 'muted' }, 'No photos yet. A drawn shoe is shown until you add one.')),
    h('div', { class: 'row2', style: 'margin-top:10px' }, fi, cs, h('button', { class: 'btn sm', onclick: upload }, 'Upload photo')), h('p', { class: 'muted' }, 'JPG, PNG or WebP. Up to 8 photos. Large photos are shrunk automatically.'));

  // ---- colours & sizes
  const vrows = p.variants.map(v => { const st = h('input', { type: 'number', min: '0', value: v.stock, 'aria-label': 'Stock', style: 'width:84px' });
    return h('tr', null, td(dotEl(v.hex), ' ' + v.color), td(v.size), td(st), td(h('div', { class: 'row2' },
      h('button', { class: 'btn sm', onclick: guard(async () => { await call('/api/admin/variants/' + v.id, { method: 'PATCH', body: { stock: +st.value } }); toast('Stock saved'); }) }, 'Save'),
      h('button', { class: 'ghost', style: 'padding:7px 12px;font-size:12px', onclick: guard(async () => { if (!confirm('Delete this size?')) return; await call('/api/admin/variants/' + v.id, { method: 'DELETE' }); render(); }) }, 'Delete')))); });
  const cn = h('input', { placeholder: 'Colour name', maxlength: 30, 'aria-label': 'Colour name' }), ch = h('input', { type: 'color', value: '#1d1d1f', 'aria-label': 'Colour', style: 'padding:2px;height:42px;width:60px;flex:none' });
  const sz = h('input', { placeholder: 'Sizes: 7,8,9 or 7-11', 'aria-label': 'Sizes' }), sk = h('input', { type: 'number', min: '0', value: '10', 'aria-label': 'Stock per size', style: 'max-width:110px' });
  const addC = guard(async () => { await call('/api/admin/products/' + p.id + '/variants', { method: 'POST', body: { color_name: cn.value, color_hex: ch.value, sizes: parseSizes(sz.value), stock: +sk.value || 0 } }); toast('Colour and sizes saved'); render(); });
  const variants = h('div', null, h('h3', { class: 't', style: 'margin-top:22px' }, 'Colours & sizes'),
    p.variants.length ? table(['Colour', 'Size', 'Stock', ''], vrows) : h('p', { class: 'muted' }, 'Add at least one colour with sizes so customers can buy this shoe.'),
    h('div', { class: 'row2', style: 'margin-top:12px' }, cn, ch, sz, sk, h('button', { class: 'btn sm', onclick: addC }, 'Add colour')),
    h('p', { class: 'muted' }, 'Adding an existing colour and size updates its stock.'));
  return h('div', { class: 'panel', style: 'margin-bottom:16px' }, head, photos, variants);
}

async function vCustomers(el) {
  const q = h('input', { placeholder: 'Search name or email' }), box = h('div');
  const load = guard(async () => {
    const us = await call('/api/admin/users?q=' + encodeURIComponent(q.value));
    box.replaceChildren(table(['Name', 'Email', 'Role', 'Joined', 'Status', ''], us.map(u => {
      const role = h('select', null, ['customer', 'support', 'admin'].map(r => h('option', { value: r, selected: r === u.role }, r))), self = u.email === me.email;
      const patch = guard(async b => { await call('/api/admin/users/' + u.id, { method: 'PATCH', body: b }); toast('Updated'); load(); });
      return h('tr', null, td(u.name), td(u.email), td(self ? u.role : role), td(when(u.created)), td(h('span', { class: 'chip ' + (u.active ? 'delivered' : 'cancelled') }, u.active ? 'active' : 'disabled')),
        td(!self && h('div', { class: 'row2' }, h('button', { class: 'btn sm', onclick: () => patch({ role: role.value }) }, 'Set role'),
          h('button', { class: 'btn sm danger', onclick: () => confirm((u.active ? 'Disable ' : 'Enable ') + u.email + '?') && patch({ active: !u.active }) }, u.active ? 'Disable' : 'Enable'))));
    })));
  });
  q.addEventListener('keydown', e => e.key === 'Enter' && load());
  el.replaceChildren(h('h2', { class: 't' }, 'Customers & accounts'), h('div', { class: 'row2', style: 'margin:14px 0' }, q, h('button', { class: 'btn sm', onclick: load }, 'Search')), h('div', { class: 'panel' }, box));
  load();
}

async function vAudit(el) {
  const rows = await call('/api/admin/audit?limit=200');
  el.replaceChildren(h('h2', { class: 't' }, 'Audit log'), h('div', { class: 'panel', style: 'margin-top:14px' },
    table(['When', 'Who', 'Action', 'Detail', 'IP'], rows.map(r => h('tr', null, td(when(r.ts)), td(r.email || '—'), td(r.action), td(r.detail || ''), td(r.ip || ''))))));
}
boot();
