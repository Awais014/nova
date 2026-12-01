const CATEGORIES = ['all', 'men', 'women', 'kids'];
const requestedCategory = new URLSearchParams(location.search).get('cat')?.toLowerCase();
let all = [], filt = { cat: CATEGORIES.includes(requestedCategory) ? requestedCategory : 'all', q: '', sort: 'new' };
const grid = $('#grid'), NS = 'http://www.w3.org/2000/svg';
const setCount = () => { $('#count').textContent = cart.count(); };
const hasOld = p => p.old_price_cents > p.price_cents;
const uniqColors = p => [...new Map(p.variants.map(v => [v.color, v.hex]))];

function shoe(hex) {                 // built-in artwork used until a product has uploaded photos
  const s = document.createElementNS(NS, 'svg'); s.setAttribute('viewBox', '0 0 210 110'); s.setAttribute('role', 'img'); s.setAttribute('aria-label', 'Shoe');
  const mk = a => { const e = document.createElementNS(NS, 'path'); for (const k in a) e.setAttribute(k, a[k]); s.append(e); };
  mk({ d: 'M8 84 L8 50 Q8 42 18 40 L58 31 Q72 28 82 38 L98 56 Q108 63 124 64 L178 68 Q204 70 206 84 L206 90 L8 90 Z', fill: hex });
  mk({ d: 'M6 86 L208 86 L208 92 Q208 103 194 103 L20 103 Q6 103 6 92 Z', fill: '#f4f5f7', stroke: 'rgba(0,0,0,.15)' });
  mk({ d: 'M20 47 L56 39 Q62 38 66 42', fill: 'none', stroke: 'rgba(255,255,255,.75)', 'stroke-width': 3, 'stroke-linecap': 'round' });
  for (let i = 0; i < 4; i++) mk({ d: `M${72 + i * 13} ${41 + i * 6} l10 -6`, fill: 'none', stroke: 'rgba(255,255,255,.85)', 'stroke-width': 3, 'stroke-linecap': 'round' });
  return s;
}
function pickArt(p, color) {
  const img = p.images.find(i => i.color === color) || p.images.find(i => !i.color) || p.images[0];
  if (img) return h('img', { src: img.url, alt: p.name, loading: 'lazy' });
  const c = uniqColors(p).find(([n]) => n === color);
  return shoe(c ? c[1] : p.color);
}
function addToCart(v, qty, name) {
  const c = cart.get(), have = c[v.id] || 0, add = Math.min(qty, 10 - have, v.stock - have);
  if (add < 1) return toast('You already have the maximum in your cart', true);
  c[v.id] = have + add; cart.set(c); setCount(); toast(name + ' (size ' + v.size + ') added to cart');
}

function details(p) {
  const colors = uniqColors(p);
  let color = (colors.find(([n]) => p.variants.some(v => v.color === n && v.stock > 0)) || colors[0] || [])[0], size = null, qty = 1, gi = 0;
  const big = h('div', { class: 'big' }), thumbs = h('div', { class: 'thumbs' }), sw = h('div', { class: 'row2' }), sz = h('div', { class: 'sizes' }), info = h('p', { class: 'muted' }), act = h('div', { class: 'row2' });
  const close = () => { m.remove(); document.removeEventListener('keydown', esc); };
  const esc = e => e.key === 'Escape' && close();
  const draw = () => {
    const mine = p.images.filter(i => !i.color || i.color === color), imgs = mine.length ? mine : p.images, cur = imgs[gi] || imgs[0];
    big.replaceChildren(cur ? h('img', { src: cur.url, alt: p.name + ' ' + color }) : shoe((colors.find(([n]) => n === color) || [0, p.color])[1]));
    thumbs.replaceChildren(...(imgs.length > 1 ? imgs.map((i, k) => h('button', { class: k === gi ? 'on' : '', 'aria-label': 'Photo ' + (k + 1), onclick: () => { gi = k; draw(); } }, h('img', { src: i.url, alt: '' }))) : []));
    sw.replaceChildren(h('span', { class: 'muted' }, 'Colour: ' + (color || '—')), ...colors.map(([n, hx]) => h('button', { class: 'dot' + (n === color ? ' on' : ''), title: n, 'aria-label': n, 'aria-pressed': String(n === color), style: 'background:' + hx, onclick: () => { color = n; size = null; gi = 0; draw(); } })));
    const vs = p.variants.filter(v => v.color === color);
    sz.replaceChildren(...vs.map(v => h('button', { class: 'sz' + (v.size === size ? ' on' : ''), disabled: v.stock < 1, onclick: () => { size = v.size; qty = 1; draw(); } }, v.size)));
    const v = vs.find(x => x.size === size);
    info.textContent = !vs.length ? 'Out of stock' : !v ? 'Select a size' : v.stock <= 3 ? 'Only ' + v.stock + ' left' : 'In stock';
    act.replaceChildren(h('button', { class: 'tab', 'aria-label': 'Less', disabled: !v, onclick: () => { qty = Math.max(1, qty - 1); draw(); } }, '−'), h('b', null, String(qty)),
      h('button', { class: 'tab', 'aria-label': 'More', disabled: !v, onclick: () => { qty = Math.min(10, v.stock, qty + 1); draw(); } }, '+'),
      h('button', { class: 'btn sm', disabled: !v, onclick: () => { addToCart(v, qty, p.name); close(); } }, 'Add to cart'));
  };
  const m = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': p.name, onclick: e => e.target === m && close() },
    h('div', { class: 'panel wide' }, h('div', null, big, thumbs),
      h('div', null, p.badge && h('span', { class: 'pill' }, p.badge), h('p', { class: 'muted', style: 'margin-top:8px' }, p.brand), h('h2', null, p.name), h('p', { class: 'muted' }, p.tagline),
        h('div', { style: 'font-size:24px;font-weight:600;margin:10px 0' }, money(p.price_cents), hasOld(p) && h('s', { class: 'muted', style: 'margin-left:8px;font-size:15px' }, money(p.old_price_cents))),
        sw, h('label', null, 'Size'), sz, info, act,
        h('div', { class: 'spec' }, h('span', { class: 'chip' }, p.category), h('span', { class: 'chip' }, p.type), p.material && h('span', { class: 'chip' }, p.material)),
        h('p', { class: 'desc' }, p.description || ''), h('p', { class: 'muted' }, 'Free shipping over $50 · 30-day returns'),
        h('button', { class: 'ghost', style: 'margin-top:12px', onclick: close }, 'Close'))));
  document.addEventListener('keydown', esc); document.body.append(m); draw();
}

function card(p) {
  const out = p.total_stock < 1, colors = uniqColors(p), open = () => details(p);
  const heart = h('button', { class: 'heart', 'aria-label': 'Save', onclick: e => { const b = e.currentTarget; b.classList.toggle('on'); b.textContent = b.classList.contains('on') ? '♥' : '♡'; } }, '♡');
  const art = h('div', { class: 'art', onclick: open }, pickArt(p, colors[0] && colors[0][0]));
  const el = h('article', { class: 'card' }, !out && p.badge && h('span', { class: 'badge' }, p.badge), out && h('span', { class: 'badge' }, 'Sold out'), heart, art,
    h('div', { class: 'meta' }, h('h3', { tabindex: '0', role: 'button', onclick: open, onkeydown: e => e.key === 'Enter' && open() }, p.name), h('p', null, p.brand + ' · ' + p.tagline),
      h('div', { class: 'sw' }, colors.slice(0, 6).map(([n, hx]) => h('i', { title: n, style: 'background:' + hx }))),
      h('div', { class: 'row' }, h('span', null, money(p.price_cents), hasOld(p) && h('s', null, money(p.old_price_cents))), h('button', { class: 'add', 'aria-label': 'Choose size for ' + p.name, disabled: out, onclick: open }, '+'))));
  el.style.setProperty('--c', p.color);
  return el;
}

function renderGrid() {
  let list = all.filter(p => (filt.cat === 'all' || p.category === filt.cat || (p.category === 'unisex' && filt.cat !== 'kids'))
    && (!filt.q || (p.name + ' ' + p.brand + ' ' + p.type + ' ' + p.tagline).toLowerCase().includes(filt.q)));
  if (filt.sort === 'low') list.sort((a, b) => a.price_cents - b.price_cents); else if (filt.sort === 'high') list.sort((a, b) => b.price_cents - a.price_cents); else list.sort((a, b) => b.id - a.id);
  grid.replaceChildren(...(list.length ? list.map(card) : [h('p', { class: 'empty' }, 'No shoes match your search.')]));
}
function selectCategory(category) {
  if (!CATEGORIES.includes(category)) category = 'all';
  filt.cat = category;
  $('#filters').querySelectorAll('[data-category]').forEach(button => {
    button.classList.toggle('on', button.dataset.category === category);
  });
  renderGrid();
  const url = new URL(location.href);
  if (category === 'all') url.searchParams.delete('cat');
  else url.searchParams.set('cat', category);
  history.replaceState(null, '', url.pathname + url.search + url.hash);
}
function renderFilters() {
  const bar = $('#filters'), q = h('input', { type: 'search', placeholder: 'Search shoes', 'aria-label': 'Search', oninput: e => { filt.q = e.target.value.trim().toLowerCase(); renderGrid(); } });
  const sort = h('select', { 'aria-label': 'Sort', onchange: e => { filt.sort = e.target.value; renderGrid(); } }, [['new', 'Newest'], ['low', 'Price: low to high'], ['high', 'Price: high to low']].map(([v, l]) => h('option', { value: v }, l)));
  const pills = [['all', 'All'], ['men', 'Men'], ['women', 'Women'], ['kids', 'Kids']].map(([k, l]) => h('button', { class: 'tab' + (k === filt.cat ? ' on' : ''), 'data-category': k, onclick: () => selectCategory(k) }, l));
  bar.replaceChildren(...pills, q, sort);
}
const showAllProducts = () => {
  selectCategory('all');
  $('#shop').scrollIntoView({ behavior: 'smooth' });
};
$('#shopbtn').addEventListener('click', showAllProducts);
$('#view-all-btn').addEventListener('click', showAllProducts);
setCount(); renderFilters();
api('/api/products').then(list => {
  all = list; renderGrid();
  const f = all.find(p => p.total_stock > 0) || all[0];
  $('#heroart').replaceChildren(f ? pickArt(f, (uniqColors(f)[0] || [])[0]) : shoe('#4aa8ff'));
}).catch(() => grid.replaceChildren(h('p', { class: 'empty' }, 'Products are unavailable right now.')));
