const grid = $('#grid');
const product = $('#product');
const drawer = $('#drawer');
const category = $('#category');
const query = $('#query');
const sort = $('#sort');
const brand = $('#brand');
const styleFilter = $('#style');
const colorFilter = $('#color');
const budget = $('#budget');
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
const sizeOrder = (a, b) => parseFloat(a) - parseFloat(b) || a.localeCompare(b);
const pairCount = n => n + (n === 1 ? ' pair' : ' pairs');

function colorSearch(p, terms) {
  const text = [p.name, p.brand, p.type, p.category, p.tagline, p.material].join(' ').toLowerCase();
  const colorTerms = terms.filter(term => !text.includes(term));
  if (!colorFilter.value && !colorTerms.length) return null;
  return v => (!colorFilter.value || v.color === colorFilter.value)
    && colorTerms.every(term => v.color.toLowerCase().includes(term));
}

function firstColor(p) {
  const matchesColor = colorSearch(p, searchTerms());
  const matches = matchesColor ? p.variants.filter(matchesColor) : p.variants;
  return (matches.find(fit) || matches.find(available) || matches[0] || p.variants[0])?.color;
}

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
for (const dialog of document.querySelectorAll('dialog')) {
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

function saveButton(p) {
  return h('button', { class: 'heart', 'data-save': p.id, 'aria-label': 'Save ' + p.name,
    'aria-pressed': String(saved.has(p.id)), onclick: () => {
      if (saved.has(p.id)) saved.delete(p.id);
      else saved.add(p.id);
      try { localStorage.setItem('nova_saved', JSON.stringify([...saved])); } catch {}
      for (const b of document.querySelectorAll('[data-save="' + p.id + '"]')) {
        b.setAttribute('aria-pressed', String(saved.has(p.id)));
      }
      if (savedOnly) render();
    } }, icon('heart'));
}

function swipe(element, change) {
  let start;
  element.addEventListener('touchstart', e => {
    start = e.touches.length === 1 ? e.touches[0] : null;
  }, { passive: true });
  element.addEventListener('touchend', e => {
    if (!start) return;
    const dx = e.changedTouches[0].clientX - start.clientX;
    const dy = e.changedTouches[0].clientY - start.clientY;
    if (Math.abs(dx) > 45 && Math.abs(dx) > 2 * Math.abs(dy)) change(dx < 0 ? 1 : -1);
    start = null;
  });
}

function photoGallery(p, color) {
  const urls = photos(p, color);
  if (!urls.length) return [h('div', { class: 'picture' }, imageFor(p, color))];
  let index = 0;
  const viewer = $('#viewer');
  const picture = h('button', { class: 'picture', 'aria-label': 'Enlarge ' + p.name, onclick: enlarge });
  const thumbnails = h('div', { class: 'thumbs', hidden: urls.length < 2 }, urls.map((src, i) =>
    h('button', { 'aria-label': 'Photo ' + (i + 1), onclick: () => select(i) }, imageFor(p, color, src))));

  function select(i) {
    index = (i + urls.length) % urls.length;
    picture.replaceChildren(imageFor(p, color, urls[index]), icon('zoom'));
    [...thumbnails.children].forEach((button, j) => button.setAttribute('aria-pressed', String(j === index)));
  }
  function enlarge() {
    const pane = h('div', { class: 'zoom-pane' });
    const count = h('span', { role: 'status' });
    function display() {
      const img = imageFor(p, color, urls[index]);
      pane.replaceChildren(img);
      pane.classList.remove('magnified');
      count.textContent = (index + 1) + ' / ' + urls.length;
    }
    const zoom = h('button', { class: 'zoom-button', onclick: () => {
      const active = pane.classList.toggle('magnified');
      zoom.textContent = active ? 'Zoom out' : 'Zoom in';
      pane.scrollLeft = (pane.scrollWidth - pane.clientWidth) / 2;
      pane.scrollTop = (pane.scrollHeight - pane.clientHeight) / 2;
    } }, 'Zoom in');
    pane.onclick = () => zoom.click();
    function move(delta) {
      select(index + delta);
      zoom.textContent = 'Zoom in';
      display();
    }
    const controls = h('div', { class: 'photo-controls' }, zoom);
    if (urls.length > 1) {
      controls.append(h('button', { 'aria-label': 'Previous photo', onclick: () => move(-1) }, icon('arrow')),
        count, h('button', { 'aria-label': 'Next photo', onclick: () => move(1) }, icon('arrow')));
      swipe(pane, delta => { if (!pane.classList.contains('magnified')) move(delta); });
    }
    viewer.onkeydown = e => {
      if (pane.classList.contains('magnified') || urls.length < 2) return;
      if (e.key === 'ArrowLeft') move(-1);
      if (e.key === 'ArrowRight') move(1);
    };
    viewer.replaceChildren(closeButton(viewer), pane, controls);
    display();
    viewer.showModal();
  }
  if (urls.length > 1) swipe(picture, delta => select(index + delta));
  select(0);
  return [picture, thumbnails];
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
    gallery.replaceChildren(...photoGallery(p, color));
  }

  function draw() {
    const focus = options.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
    const variants = p.variants.filter(v => v.color === color);
    const chosen = variants.find(v => v.size === size && available(v));
    const max = chosen ? Math.max(0, Math.min(10, chosen.stock) - (cart.get()[chosen.id] || 0)) : 0;
    let message = 'In stock';
    if (!variants.some(available)) message = 'Sold out';
    else if (!chosen) message = size ? 'Size ' + size + ' unavailable' : 'Choose a size';
    else if (!max) message = 'Maximum quantity in bag';
    else if (chosen.stock <= 3) message = 'Only ' + chosen.stock + ' left';
    function add() {
      if (!chosen || !max) return;
      const items = cart.get();
      items[chosen.id] = Math.min(10, chosen.stock, (items[chosen.id] || 0) + qty);
      cart.set(items);
      displayCount();
      product.close();
      $('#finder').close();
      $('#comparison').close();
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
  product.replaceChildren(closeButton(product), saveButton(p), h('div', { class: 'preview' }, gallery, info));
  showPhotos();
  draw();
  product.showModal();
  product.scrollTop = 0;
}

function card(p) {
  let color = firstColor(p);
  const open = () => details(p, color);
  const compare = h('button', { class: 'compare-pick', 'data-compare': p.id,
    'aria-label': 'Compare ' + p.name, 'aria-pressed': String(compared.has(p.id)),
    onclick: () => toggleCompare(p, color) }, 'Compare');
  const art = h('button', { class: 'art', 'aria-label': 'View ' + p.name, onclick: open });
  const choices = h('div', { class: 'choices' });
  function choose(next, updateComparison = true) {
    color = next;
    if (updateComparison && compared.has(p.id)) {
      compared.set(p.id, color);
      displayCompareBar();
    }
    art.replaceChildren(imageFor(p, color));
    const sizes = p.variants.filter(v => v.color === color && available(v));
    let label = sizes.length ? sizes.length + (sizes.length === 1 ? ' size' : ' sizes') : 'Sold out';
    if (selectedSize) label = 'Size ' + selectedSize + (sizes.some(fit) ? ' in stock' : ' unavailable');
    const returnFocus = choices.contains(document.activeElement);
    choices.replaceChildren(swatches(p, color, choose), h('span', null, label));
    if (returnFocus) choices.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
  }
  const previous = compared.get(p.id);
  choose(!selectedSize && !colorFilter.value && !query.value && previous ? previous : color, false);
  let badge = p.badge;
  if (onSale(p)) {
    const discount = Math.floor(100 * (p.old_price_cents - p.price_cents) / p.old_price_cents);
    badge = discount ? '−' + discount + '%' : 'Sale';
  }
  if (!p.total_stock) badge = 'Sold out';
  return h('article', null, h('div', { class: 'tile' }, art, saveButton(p),
      badge && h('span', { class: 'badge' }, badge),
      h('button', { class: 'quick', 'aria-label': 'Choose size for ' + p.name, onclick: open }, icon('plus'))),
    h('div', { class: 'meta' }, h('h3', null, h('button', { onclick: open }, p.name)), price(p)),
    h('p', null, p.tagline), choices, compare);
}

function searchTerms() {
  return query.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
}

function matchingProducts() {
  const cat = category.value;
  const terms = searchTerms();
  const max = budget.value === '' ? Infinity : Math.round(budget.valueAsNumber * 100);
  return products.filter(p => {
    if (savedOnly && !saved.has(p.id)) return false;
    if (cat === 'sale' && !onSale(p)) return false;
    if (cat !== 'all' && cat !== 'sale' && p.category !== cat &&
        !(p.category === 'unisex' && cat !== 'kids')) return false;
    if (brand.value && p.brand !== brand.value) return false;
    if (styleFilter.value && p.type !== styleFilter.value) return false;
    if (p.price_cents > max) return false;
    const matchesColor = colorSearch(p, terms);
    const requireStock = stock.checked || selectedSize;
    if (!matchesColor && !requireStock) return true;
    return p.variants.some(v => (!matchesColor || matchesColor(v)) && (!requireStock || fit(v)));
  });
}

function render(reset = true) {
  if (reset) limit = pageSize;
  const cat = category.value;
  const search = query.value.trim();
  const list = matchingProducts();
  if (sort.value === 'low') list.sort((a, b) => a.price_cents - b.price_cents);
  else if (sort.value === 'high') list.sort((a, b) => b.price_cents - a.price_cents);
  else list.sort((a, b) => b.id - a.id);

  $('#collection').textContent = savedOnly ? 'Saved pairs' : search ? 'Search results' :
    cat === 'all' ? 'Latest drops' : category.selectedOptions[0].textContent;
  $('#saved').setAttribute('aria-pressed', String(savedOnly));
  $('#results').textContent = pairCount(list.length);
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
  for (const select of [brand, styleFilter, colorFilter]) if (select.value) chip(select.value, () => { select.value = ''; });
  if (budget.value) chip('Up to ' + money(Math.round(budget.valueAsNumber * 100)), () => { budget.value = ''; });
  if (stock.checked) chip('In stock', () => { stock.checked = false; });
  if (applied.children.length > 1) applied.append(h('button', { class: 'text-button', onclick: resetFilters }, 'Clear all'));

  const url = new URL(location.href);
  const filters = { cat: cat === 'all' ? '' : cat, size: selectedSize, brand: brand.value,
    style: styleFilter.value, color: colorFilter.value, max: budget.value, stock: stock.checked ? '1' : '',
    sort: sort.value === 'new' ? '' : sort.value, q: search };
  for (const [key, value] of Object.entries(filters)) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  history.replaceState(null, '', url);
  if (!loaded) return;
  if (reset) grid.replaceChildren();
  grid.append(...list.slice(grid.children.length, limit).map(card));
  if (!list.length) grid.append(h('div', { class: 'empty' },
    h('p', null, savedOnly && !saved.size ? 'Tap the heart on a pair to save it here.' : 'No pairs match these filters.'),
    h('button', { class: 'text-button', onclick: resetFilters }, 'View all footwear')));
  if (compared.size) displayCompareBar();
  return list;
}

function clearFilters() {
  selectedSize = query.value = brand.value = styleFilter.value = '';
  budget.value = colorFilter.value = '';
  stock.checked = savedOnly = false;
  category.value = 'all';
  sort.value = 'new';
}

function resetFilters() {
  clearFilters();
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
  if (pairs.length > 1) swipe($('.stage'), delta => show(current + delta));
  show(0);
}

function setupFilters() {
  const sizes = new Set();
  for (const p of products) for (const v of p.variants) if (available(v)) sizes.add(v.size);
  const sorted = [...sizes].sort(sizeOrder);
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
  const names = new Set(products.flatMap(p => p.variants.map(v => v.color)));
  for (const name of [...names].sort()) colorFilter.add(new Option(name, name));
  const params = new URLSearchParams(location.search);
  if (sizes.has(params.get('size'))) selectedSize = params.get('size');
  for (const select of [brand, styleFilter, colorFilter, sort]) {
    const value = params.get(select.id);
    if ([...select.options].some(option => option.value === value)) select.value = value;
  }
  budget.value = params.get('max') || '';
  if (!budget.validity.valid) budget.value = '';
  query.value = params.get('q') || query.value;
  stock.checked = params.get('stock') === '1';
  $('#find').disabled = !sizes.size;
}

// The finder previews a fresh selection. Only the results button applies it.
function openFinder() {
  const finder = $('#finder');
  const inventory = products.filter(p => p.variants.some(available));
  const types = [...new Set(inventory.map(p => p.type))];
  const ceiling = Math.ceil(inventory.reduce((highest, p) => Math.max(highest, p.price_cents), 0) / 100);
  const range = h('input', { type: 'range', min: 0, max: ceiling, value: ceiling, 'aria-label': 'Max price' });
  const amount = h('output');
  const sizeOptions = h('div', { class: 'sizes', role: 'group', 'aria-label': 'Available sizes' });
  const results = h('div', { class: 'finder-matches' });
  const status = h('h3', { role: 'status' });
  const apply = h('button', { class: 'primary' });
  const styles = h('div', { class: 'style-options', role: 'group', 'aria-label': 'Style' });
  let style = '';
  let size = selectedSize;

  for (const type of ['', ...types]) {
    const label = type ? type[0].toUpperCase() + type.slice(1) : 'Any style';
    styles.append(h('button', { 'data-style': type, onclick: () => {
      style = type;
      updateSizes();
    } }, label));
  }

  function updateSizes() {
    const sizes = new Set();
    for (const p of inventory) {
      if (!style || p.type === style) {
        for (const v of p.variants) if (available(v)) sizes.add(v.size);
      }
    }
    if (size) sizes.add(size);
    for (const button of styles.children) button.setAttribute('aria-pressed', String(button.dataset.style === style));
    sizeOptions.replaceChildren(...['', ...[...sizes].sort(sizeOrder)].map(value =>
      h('button', { 'data-value': value, onclick: () => { size = value; preview(); } }, value || 'Any')));
    preview();
  }

  function preview() {
    for (const button of sizeOptions.children) button.setAttribute('aria-pressed', String(button.dataset.value === size));
    const cap = range.valueAsNumber * 100;
    amount.textContent = range.value === range.max ? 'Any price' : money(cap);
    range.setAttribute('aria-valuetext', amount.textContent);
    const matches = inventory.filter(p => (!style || p.type === style) && p.price_cents <= cap &&
      p.variants.some(v => available(v) && (!size || v.size === size))).sort((a, b) => b.id - a.id);
    results.replaceChildren(...matches.slice(0, 4).map(p => {
      const variant = p.variants.find(v => available(v) && (!size || v.size === size));
      return h('button', { class: 'match', onclick: () => details(p, variant.color, size) },
        imageFor(p, variant.color), h('span', null, h('strong', null, p.name),
          h('small', null, variant.color, size && ' · Size ' + size)), money(p.price_cents));
    }));
    status.textContent = pairCount(matches.length) + ' in stock';
    if (!matches.length) results.append(h('p', null, 'Try another size, style or price.'));
    apply.disabled = !matches.length;
    apply.textContent = matches.length ? 'Show ' + pairCount(matches.length) : 'No matches';
  }

  apply.onclick = () => {
    clearFilters();
    selectedSize = size;
    styleFilter.value = style;
    stock.checked = true;
    if (range.value !== range.max) budget.value = range.value;
    finder.close();
    render();
    browse();
  };
  range.oninput = preview;
  finder.replaceChildren(closeButton(finder), h('h2', { id: 'finder-title' }, 'Find your pair'),
    h('div', { class: 'finder-body' },
      h('section', null, h('h3', null, 'Which style?'), styles, h('h3', null, 'Your size'), sizeOptions,
        h('div', { class: 'cap' }, h('h3', null, 'Max price'), amount), range),
      h('section', null, status, results)),
    h('div', { class: 'finder-end' },
      h('button', { class: 'text-button', onclick: () => {
        style = size = '';
        range.value = range.max;
        updateSizes();
      } }, 'Reset'), apply));
  updateSizes();
  finder.showModal();
  finder.scrollTop = 0;
}

const compared = new Map();
const bar = $('#compare-bar');

function toggleCompare(p, color) {
  if (compared.has(p.id)) compared.delete(p.id);
  else if (compared.size < 2) compared.set(p.id, color);
  else {
    bar.querySelector('.primary').focus({ preventScroll: true });
    return;
  }
  displayCompareBar();
}

function displayCompareBar() {
  for (const button of grid.querySelectorAll('[data-compare]')) {
    const active = compared.has(Number(button.dataset.compare));
    button.setAttribute('aria-pressed', String(active));
    button.disabled = !active && compared.size === 2;
  }
  bar.hidden = !compared.size;
  bar.replaceChildren();
  for (const [id, color] of compared) {
    const p = products.find(item => item.id === id);
    bar.append(h('button', { class: 'unpick', 'aria-label': 'Remove ' + p.name + ' from comparison',
      onclick: () => toggleCompare(p, color) }, imageFor(p, color), icon('close')));
  }
  if (compared.size === 1) bar.append(h('span', { role: 'status' }, 'Select one more pair'));
  if (compared.size === 2) bar.append(h('button', { class: 'primary', onclick: openComparison }, 'Compare pairs', icon('arrow')));
}

function openComparison() {
  const comparison = $('#comparison');
  const pairs = [...compared].map(([id, color]) => ({ p: products.find(p => p.id === id), color }));
  const table = h('table', { 'aria-label': 'Shoe comparison' });
  function row(title, value) {
    table.append(h('tr', null, h('th', { scope: 'row' }, title),
      pairs.map(({ p, color }) => h('td', null, value(p, color)))));
  }
  row('Shoe', (p, color) => h('div', null, imageFor(p, color), h('h3', null, p.name)));
  row('Price', price);
  row('Style', p => p.type);
  row('Material', p => p.material || '—');
  row('Color', (p, color) => color || '—');
  row('In-stock sizes', (p, color) => {
    const inStock = p.variants.filter(v => v.color === color && available(v));
    if (!inStock.length) return 'Sold out';
    return h('div', { class: 'compare-sizes' }, inStock.map(v => h('button', {
      'aria-label': p.name + ', size ' + v.size, onclick: () => details(p, color, v.size)
    }, v.size)));
  });
  row('Details', (p, color) => h('button', { class: 'primary', onclick: () => details(p, color) }, 'View pair'));
  comparison.replaceChildren(closeButton(comparison), h('h2', { id: 'compare-title' }, 'Compare pairs'), table);
  comparison.showModal();
  comparison.scrollTop = 0;
}

const suggestions = $('#suggestions');
let activeOption = -1;

function hideSuggestions() {
  suggestions.hidden = true;
  activeOption = -1;
  query.setAttribute('aria-expanded', 'false');
  query.removeAttribute('aria-activedescendant');
}

function showSuggestions(list) {
  hideSuggestions();
  if (!query.value.trim() || !list?.length) return;
  const options = list.slice(0, 4).map((p, i) => {
    const color = firstColor(p);
    return h('div', { role: 'option', class: 'match', id: 'option-' + i, onclick: () => {
      query.blur();
      details(p, color);
    } }, imageFor(p, color), h('span', null, h('strong', null, p.name), h('small', null, color)), money(p.price_cents));
  });
  suggestions.replaceChildren(...options);
  suggestions.hidden = false;
  query.setAttribute('aria-expanded', 'true');
}

function searchKey(event) {
  if (event.key === 'Escape') {
    event.preventDefault();
    query.blur();
    return;
  }
  if (suggestions.hidden) return;
  const options = suggestions.children;
  if (event.key === 'Enter' && activeOption >= 0) {
    event.preventDefault();
    options[activeOption].click();
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  if (event.key === 'ArrowDown') activeOption = (activeOption + 1) % options.length;
  else activeOption = activeOption <= 0 ? options.length - 1 : activeOption - 1;
  [...options].forEach((option, i) => option.setAttribute('aria-selected', String(i === activeOption)));
  query.setAttribute('aria-activedescendant', options[activeOption].id);
  options[activeOption].scrollIntoView({ block: 'nearest' });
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
$('#find').onclick = openFinder;
$('#refine').onclick = e => {
  const panel = $('#filters');
  panel.hidden = !panel.hidden;
  e.currentTarget.setAttribute('aria-expanded', String(!panel.hidden));
};
$('#more').onclick = () => { limit += pageSize; render(false); };
$('#filters').onchange = sort.onchange = () => render();
query.oninput = () => {
  const list = render();
  showSuggestions(list);
  if ($('#shop').getBoundingClientRect().top > 120) browse();
};
query.onfocus = () => showSuggestions(matchingProducts());
suggestions.onmousedown = e => e.preventDefault();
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
query.onblur = () => {
  hideSuggestions();
  $('#search-form').classList.remove('expanded');
};
query.onkeydown = searchKey;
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
