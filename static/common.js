const $ = (s, r = document) => r.querySelector(s);
function h(tag, attrs, ...kids) {           // safe DOM builder: text is always textContent, never HTML
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== false && c != null) e.append(c instanceof Node ? c : document.createTextNode(c));
  return e;
}
const money = c => '$' + (c / 100).toFixed(2);
const when = t => new Date(t * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const chip = s => h('span', { class: 'chip ' + s }, s);
async function api(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let d = null; try { d = await r.json(); } catch {}
  if (!r.ok) {
    let m = d && d.detail;
    if (Array.isArray(m)) m = m.map(x => String(x.msg).replace('Value error, ', '')).join('. ');
    throw Object.assign(new Error(m || 'Something went wrong'), { status: r.status });
  }
  return d;
}
function toast(msg, bad) {
  const t = h('div', { class: 'toast' + (bad ? ' bad' : ''), role: 'status' }, msg);
  document.body.append(t); setTimeout(() => t.remove(), 3200);
}
const cart = { get: () => { try { return JSON.parse(localStorage.getItem('nova_cart')) || {}; } catch { return {}; } },
  set: c => { try { localStorage.setItem('nova_cart', JSON.stringify(c)); } catch {} },
  count() { return Object.values(this.get()).reduce((a, b) => a + b, 0); } };
const lightThemeButton = h('button', { class: 'theme-toggle-option', type: 'button', 'aria-label': 'Use light theme', title: 'Use light theme' },
  h('span', { 'aria-hidden': 'true' }, '☼'));
const darkThemeButton = h('button', { class: 'theme-toggle-option', type: 'button', 'aria-label': 'Use dark theme', title: 'Use dark theme' },
  h('span', { 'aria-hidden': 'true' }, '☾'));
const themeToggle = h('div', { class: 'theme-toggle', role: 'group', 'aria-label': 'Color theme' }, lightThemeButton, darkThemeButton);
const updateThemeToggle = () => {
  const dark = document.documentElement.dataset.theme === 'dark';
  lightThemeButton.setAttribute('aria-pressed', String(!dark));
  darkThemeButton.setAttribute('aria-pressed', String(dark));
};
const setTheme = dark => {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  try {
    localStorage.setItem('nova_theme', dark ? 'dark' : 'light');
  } catch (error) {
    console.warn('Unable to save theme preference.', error);
  }
  updateThemeToggle();
};
lightThemeButton.addEventListener('click', () => setTheme(false));
darkThemeButton.addEventListener('click', () => setTheme(true));
$('.icons')?.append(themeToggle);
updateThemeToggle();
const menuToggle = $('#menu-toggle'), mainNav = $('#main-nav');
if (menuToggle && mainNav) {
  const closeMenu = () => {
    menuToggle.setAttribute('aria-expanded', 'false');
    mainNav.classList.remove('open');
  };
  menuToggle.addEventListener('click', () => {
    const open = menuToggle.getAttribute('aria-expanded') !== 'true';
    menuToggle.setAttribute('aria-expanded', String(open));
    mainNav.classList.toggle('open', open);
  });
  mainNav.addEventListener('click', e => {
    if (e.target.closest('a')) closeMenu();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeMenu();
  });
}
