const grid = $('#grid');
const product = $('#product');
const drawer = $('#drawer');
const category = $('#category');
const query = $('#query');
const sort = $('#sort');
const brand = $('#brand');
const styleFilter = $('#style');
const stock = $('#stock');
const pageSize = 12;
let products = [];
let loaded = false;
let limit = pageSize;
let selectedSize = '';
let savedOnly = false;
let saved = new Set();
try {
  const ids = JSON.parse(localStorage.getItem('nova_saved'));
  if (Array.isArray(ids)) saved = new Set(ids);
} catch { /* Use an in-memory list when browser storage is unavailable. */ }

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '#' + name);
  svg.append(use);
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}

function price(p) {
  return h('span', { class: 'price' }, money(p.price_cents),
    onSale(p) && h('s', null, money(p.old_price_cents)));
}

const onSale = p => p.old_price_cents > p.price_cents;
const available = v => v.stock > 0;
const fit = v => available(v) && (!selectedSize || v.size === selectedSize);
const colors = p => [...new Map(p.variants.map(v => [v.color, v.hex]))];
const firstColor = p => (p.variants.find(fit) || p.variants.find(available) || p.variants[0])?.color;

// Only the original demo products have bundled photography. Merchant media
// takes priority and is matched to its variant before untagged photos.
const samples = {
  'Cloud Runner': { 'Black': 'runner-black', 'Cloud White': 'runner-white' },
  'Street Low': { 'White': 'street-white', 'Sunset': 'street-sunset' },
  'Trail Peak': { 'Forest': 'trail-forest', 'Sand': 'trail-sand' },
  'Kids Dash': { 'Blue': 'dash-blue', 'Red': 'dash-red' }
};

function photos(p, color) {
  const urls = p.images.filter(i => i.color === color).concat(p.images.filter(i => !i.color)).map(i => i.url);
  if (p.images.length) return urls;
  const sample = p.brand === 'NØVA' && samples[p.name]?.[color];
  return sample ? ['/static/catalog/' + sample + '.webp'] : [];
}

function imageFor(p, color, src = photos(p, color)[0]) {
  const alt = [p.name, color].filter(Boolean).join(' · ');
  const placeholder = () => h('span', { class: 'no-photo' }, alt);
  if (!src) return placeholder();
  return h('img', { src, alt, loading: 'lazy', onerror: e => e.target.replaceWith(placeholder()) });
}

function closeButton(dialog) {
  return h('button', { class: 'dismiss', 'aria-label': 'Close', onclick: () => dialog.close() }, icon('close'));
}
for (const dialog of [product, drawer]) {
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
}

function displayCount() {
  const count = cart.count();
  $('#count').textContent = count;
  $('#count').hidden = !count;
  $('#open-bag').setAttribute('aria-label', 'Shopping bag, ' + count + ' items');
}

function showBag() {
  const contents = cart.get();
  const entries = Object.entries(contents);
  const lines = h('div', { class: 'lines' });
  let total = 0;
  let ready = loaded && entries.length > 0;
  function change(id, qty) {
    const current = cart.get();
    if (qty > 0) current[id] = qty;
    else delete current[id];
    cart.set(current);
    displayCount();
    showBag();
  }

  if (!loaded) {
    lines.append(h('p', null, 'Your bag is available in your account.'));
  } else if (!entries.length) {
    lines.append(h('p', null, 'Your bag is empty.'));
  } else {
    const index = new Map();
    for (const p of products) {
      for (const v of p.variants) index.set(String(v.id), { p, v });
    }
    for (const [id, qty] of entries) {
      const item = index.get(id);
      const remove = h('button', { class: 'text-button', onclick: () => change(id, 0) }, 'Remove');
      if (!item) {
        ready = false;
        lines.append(h('div', { class: 'line' }, 'Item unavailable', remove));
        continue;
      }
      const { p, v } = item;
      total += p.price_cents * qty;
      const max = Math.min(10, v.stock);
      if (qty > max) ready = false;
      lines.append(h('div', { class: 'line' }, imageFor(p, v.color),
        h('div', null, h('h3', null, p.name), h('p', null, v.color + ' · Size ' + v.size),
          qty > max && h('p', { role: 'alert' }, max ? 'Only ' + max + ' available' : 'Sold out'),
          quantity(qty, max, n => change(id, n)), remove),
        h('strong', null, money(p.price_cents * qty))));
    }
  }
  drawer.replaceChildren(closeButton(drawer), h('h2', { id: 'bag-title' }, 'Your bag'), lines,
    h('div', { class: 'bag-end' },
      loaded && entries.length > 0 && h('div', { class: 'subtotal' }, 'Subtotal', h('b', null, money(total))),
      (ready || !loaded) && h('a', { class: 'primary', href: '/account#cart' }, 'Continue to checkout', icon('arrow')),
      h('button', { class: 'text-button', onclick: () => drawer.close() }, 'Continue shopping')));
  if (!drawer.open) drawer.showModal();
}

function quantity(qty, max, change) {
  return h('div', { class: 'quantity' },
    h('button', { 'aria-label': 'Less', disabled: qty <= 1, onclick: () => change(qty - 1) }, '−'),
    h('span', null, qty),
    h('button', { 'aria-label': 'More', disabled: qty >= max, onclick: () => change(qty + 1) }, '+'));
}

function swatches(p, current, pick) {
  return h('div', { class: 'swatches' }, colors(p).map(([color, hex]) => {
    const button = h('button', { title: color, 'aria-label': color, 'aria-pressed': String(color === current),
      onclick: () => pick(color) }, h('i'));
    button.firstChild.style.backgroundColor = hex;
    return button;
  }));
}

function details(p, color = firstColor(p), size = selectedSize) {
  let qty = 1;
  const gallery = h('div', { class: 'gallery' });
  const options = h('div', { class: 'options' });
  const description = p.description?.startsWith('Sample description. Replace it from the admin panel') ? '' : p.description;
  const info = h('div', { class: 'info' }, h('span', { class: 'brand' }, p.brand),
    h('h2', { id: 'product-name' }, p.name), price(p), h('p', null, p.tagline),
    options, description && h('p', { class: 'description' }, description),
    h('p', { class: 'material' }, [p.material, p.type, p.category].filter(Boolean).join(' · ')),
    h('a', { class: 'policies', href: '/support' }, 'Cash on delivery · 30-day returns', icon('arrow')));

  function showPhotos() {
    const urls = photos(p, color);
    const picture = h('div', { class: 'picture' }, imageFor(p, color));
    gallery.replaceChildren(picture);
    if (urls.length > 1) gallery.append(h('div', { class: 'thumbs' }, urls.map((src, i) =>
      h('button', { 'aria-label': 'Photo ' + (i + 1), onclick: () => picture.replaceChildren(imageFor(p, color, src)) },
        imageFor(p, color, src)))));
  }

  function draw() {
    const focus = options.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
    const variants = p.variants.filter(v => v.color === color);
    const chosen = variants.find(v => v.size === size && available(v));
    const max = chosen ? Math.max(0, Math.min(10, chosen.stock) - (cart.get()[chosen.id] || 0)) : 0;
    const message = !variants.some(available) ? 'Sold out' : !chosen ? 'Choose a size' :
      !max ? 'Maximum quantity in bag' : chosen.stock <= 3 ? 'Only ' + chosen.stock + ' left' : 'In stock';
    function add() {
      if (!chosen || !max) return;
      const items = cart.get();
      items[chosen.id] = Math.min(10, chosen.stock, (items[chosen.id] || 0) + qty);
      cart.set(items);
      displayCount();
      product.close();
      showBag();
    }
    options.replaceChildren(
      h('strong', null, 'Color · ' + (color || 'Unavailable')),
      swatches(p, color, next => {
        color = next;
        qty = 1;
        showPhotos();
        draw();
      }),
      h('div', { class: 'availability' }, h('strong', null, 'Size'), h('span', { role: 'status' }, message)),
      h('div', { class: 'sizes' }, variants.map(v => h('button', {
        'aria-label': 'Size ' + v.size, 'aria-pressed': String(v === chosen), disabled: !available(v),
        onclick: () => { size = v.size; qty = 1; draw(); }
      }, v.size))),
      h('div', { class: 'buy' }, quantity(qty, max, n => { qty = n; draw(); }),
        h('button', { class: 'primary', disabled: !max, onclick: add }, icon('bag'), 'Add to bag')));
    if (focus) [...options.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === focus)?.focus({ preventScroll: true });
  }
  product.replaceChildren(closeButton(product), h('div', { class: 'preview' }, gallery, info));
  showPhotos();
  draw();
  product.showModal();
  product.scrollTop = 0;
}

function card(p) {
  let color = firstColor(p);
  const open = () => details(p, color);
  const heart = h('button', { class: 'heart', 'aria-label': 'Save ' + p.name,
    'aria-pressed': String(saved.has(p.id)), onclick: () => {
      if (saved.has(p.id)) saved.delete(p.id);
      else saved.add(p.id);
      try { localStorage.setItem('nova_saved', JSON.stringify([...saved])); } catch {}
      heart.setAttribute('aria-pressed', String(saved.has(p.id)));
      if (savedOnly) render();
    } }, icon('heart'));
  const art = h('button', { class: 'art', 'aria-label': 'View ' + p.name, onclick: open });
  const choices = h('div', { class: 'choices' });
  function choose(next) {
    color = next;
    art.replaceChildren(imageFor(p, color));
    const sizes = p.variants.filter(v => v.color === color && available(v));
    let label = sizes.length ? sizes.length + (sizes.length === 1 ? ' size' : ' sizes') : 'Sold out';
    if (selectedSize) label = 'Size ' + selectedSize + (sizes.some(fit) ? ' in stock' : ' unavailable');
    const returnFocus = choices.contains(document.activeElement);
    choices.replaceChildren(swatches(p, color, choose), h('span', null, label));
    if (returnFocus) choices.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
  }
  choose(color);
  let badge = p.badge;
  if (onSale(p)) {
    const discount = Math.floor(100 * (p.old_price_cents - p.price_cents) / p.old_price_cents);
    badge = discount ? '−' + discount + '%' : 'Sale';
  }
  if (!p.total_stock) badge = 'Sold out';
  return h('article', null, h('div', { class: 'tile' }, art, heart,
      badge && h('span', { class: 'badge' }, badge),
      h('button', { class: 'quick', 'aria-label': 'Choose size for ' + p.name, onclick: open }, icon('plus'))),
    h('div', { class: 'meta' }, h('h3', null, h('button', { onclick: open }, p.name)), price(p)),
    h('p', null, p.tagline), choices);
}

function render(reset = true) {
  if (reset) limit = pageSize;
  const cat = category.value;
  const search = query.value.trim().toLowerCase();
  const list = products.filter(p => {
    if (savedOnly && !saved.has(p.id)) return false;
    if (cat === 'sale' && !onSale(p)) return false;
    if (cat !== 'all' && cat !== 'sale' && p.category !== cat &&
        !(p.category === 'unisex' && cat !== 'kids')) return false;
    if (brand.value && p.brand !== brand.value) return false;
    if (styleFilter.value && p.type !== styleFilter.value) return false;
    if ((selectedSize || stock.checked) && !p.variants.some(fit)) return false;
    return [p.name, p.brand, p.type, p.tagline, p.material].join(' ').toLowerCase().includes(search);
  });
  if (sort.value === 'low') list.sort((a, b) => a.price_cents - b.price_cents);
  else if (sort.value === 'high') list.sort((a, b) => b.price_cents - a.price_cents);
  else list.sort((a, b) => b.id - a.id);

  $('#collection').textContent = savedOnly ? 'Saved pairs' : search ? 'Search results' :
    cat === 'all' ? 'Latest drops' : category.selectedOptions[0].textContent;
  $('#saved').setAttribute('aria-pressed', String(savedOnly));
  $('#results').textContent = list.length + (list.length === 1 ? ' pair' : ' pairs');
  $('#more').hidden = list.length <= limit;
  for (const btn of document.querySelectorAll('[data-size]')) btn.setAttribute('aria-pressed', String(btn.dataset.size === selectedSize));
  const applied = $('#applied');
  applied.replaceChildren();
  function chip(label, remove) {
    applied.append(h('button', { onclick: () => { remove(); render(); } }, label, icon('close')));
  }
  if (cat !== 'all') chip(category.selectedOptions[0].textContent, () => { category.value = 'all'; });
  if (selectedSize) chip('Size ' + selectedSize, () => { selectedSize = ''; });
  if (search) chip(query.value.trim(), () => { query.value = ''; });
  if (savedOnly) chip('Saved', () => { savedOnly = false; });
  for (const select of [brand, styleFilter]) if (select.value) chip(select.value, () => { select.value = ''; });
  if (stock.checked) chip('In stock', () => { stock.checked = false; });
  if (applied.children.length > 1) applied.append(h('button', { class: 'text-button', onclick: resetFilters }, 'Clear all'));

  const url = new URL(location.href);
  if (cat === 'all') url.searchParams.delete('cat');
  else url.searchParams.set('cat', cat);
  history.replaceState(null, '', url);
  if (!loaded) return;
  if (reset) grid.replaceChildren();
  grid.append(...list.slice(grid.children.length, limit).map(card));
  if (!list.length) grid.append(h('div', { class: 'empty' },
    h('p', null, savedOnly && !saved.size ? 'Tap the heart on a pair to save it here.' : 'No pairs match these filters.'),
    h('button', { class: 'text-button', onclick: resetFilters }, 'View all footwear')));
}

function resetFilters() {
  selectedSize = query.value = brand.value = styleFilter.value = '';
  stock.checked = savedOnly = false;
  category.value = 'all';
  sort.value = 'new';
  render();
}

function browse() {
  $('#shop').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
}

function setupFeature() {
  const pairs = products.filter(p => p.total_stock && p.variants.some(v => available(v) && photos(p, v.color).length)).slice(0, 4);
  if (!pairs.length) return;
  let current = 0;
  const button = $('#feature');
  function show(index) {
    current = (index + pairs.length) % pairs.length;
    const p = pairs[current];
    const variants = p.variants.filter(v => available(v) && photos(p, v.color).length);
    const signature = p.name === 'Cloud Runner' && p.brand === 'NØVA' && !p.images.length &&
      variants.find(v => v.color === 'Cloud White');
    const color = (signature || variants[0]).color;
    const photo = signature ? h('img', { class: 'signature', src: '/static/studio-runner.webp', alt: p.name }) : imageFor(p, color);
    $('#heroart').replaceChildren(photo);
    button.replaceChildren(h('span', null, h('strong', null, p.name), money(p.price_cents)), icon('plus'));
    button.onclick = () => {
      const matching = variants.find(v => v.color === color && fit(v)) || variants.find(fit);
      details(p, matching?.color || color);
    };
    button.hidden = false;
    $('#position').textContent = (current + 1) + ' / ' + pairs.length;
  }
  $('.slides').hidden = pairs.length === 1;
  $('#prev').onclick = () => show(current - 1);
  $('#next').onclick = () => show(current + 1);
  show(0);
}

function setupFilters() {
  const sizes = new Set();
  for (const p of products) for (const v of p.variants) if (available(v)) sizes.add(v.size);
  const sorted = [...sizes].sort((a, b) => parseFloat(a) - parseFloat(b) || a.localeCompare(b));
  $('.size-bar').hidden = !sizes.size;
  $('#size-list').replaceChildren(...['', ...sorted].map(value => h('button', {
    'data-size': value, onclick: () => {
      selectedSize = selectedSize === value ? '' : value;
      render();
    }
  }, value || 'All')));
  for (const [select, key] of [[brand, 'brand'], [styleFilter, 'type']]) {
    const values = new Set(products.map(p => p[key]).filter(Boolean));
    for (const value of [...values].sort()) select.add(new Option(value, value));
  }
}

const requested = new URLSearchParams(location.search).get('cat')?.toLowerCase();
if ([...category.options].some(option => option.value === requested)) category.value = requested;
for (const link of document.querySelectorAll('[data-category]')) {
  link.addEventListener('click', e => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    savedOnly = false;
    category.value = link.dataset.category;
    sort.value = 'new';
    render();
    browse();
  });
}
$('#shopbtn').onclick = () => resetFilters();
$('#saved').onclick = () => { savedOnly = !savedOnly; render(); browse(); };
$('#open-bag').onclick = showBag;
$('#refine').onclick = e => {
  const panel = $('#filters');
  panel.hidden = !panel.hidden;
  e.currentTarget.setAttribute('aria-expanded', String(!panel.hidden));
};
$('#more').onclick = () => { limit += pageSize; render(false); };
$('#filters').onchange = sort.onchange = () => render();
query.oninput = () => { render(); if ($('#shop').getBoundingClientRect().top > 120) browse(); };
$('#search-form').onsubmit = e => {
  e.preventDefault();
  if (!query.offsetWidth) {
    e.currentTarget.classList.add('expanded');
    query.focus();
    return;
  }
  render();
  browse();
  if (!query.value) query.focus();
  else query.blur();
};
query.onblur = () => $('#search-form').classList.remove('expanded');
query.onkeydown = e => { if (e.key === 'Escape') query.blur(); };
window.addEventListener('storage', displayCount);
window.addEventListener('pageshow', displayCount);

async function loadProducts() {
  try {
    products = await api('/api/products');
  } catch {
    grid.replaceChildren(h('div', { class: 'empty' }, 'Products are unavailable right now. ',
      h('button', { class: 'text-button', onclick: loadProducts }, 'Try again')));
    return;
  }
  loaded = true;
  setupFeature();
  setupFilters();
  render();
  if (drawer.open) showBag();
  if (location.hash === '#shop') $('#shop').scrollIntoView();
}
displayCount();
loadProducts();
