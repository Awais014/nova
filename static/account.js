let token = sessionStorage.getItem('nova_token'), user = null, products = [], tab = (location.hash || '#orders').slice(1), prefill = null, chatLog = [], supportRefresh = null, orderRefresh = null;
const paymentReturn = new URLSearchParams(location.search).get('payment');
const cancelledOrderId = Number(new URLSearchParams(location.search).get('order_id')) || null;
if (location.hash || location.search) history.replaceState(null, '', location.pathname);
const root = $('#app');
const save = t => { token = t; t ? sessionStorage.setItem('nova_token', t) : sessionStorage.removeItem('nova_token'); };
const call = (p, o = {}) => api(p, { ...o, token });
const field = (label, attrs) => [h('label', { for: attrs.id }, label), h('input', attrs)];

async function boot() {
  if (token) { try { user = await call('/api/auth/me'); } catch { save(null); } }
  let checkoutCancelled = false;
  if (user && paymentReturn === 'cancelled' && cancelledOrderId) {
    try {
      await call('/api/orders/' + cancelledOrderId + '/cancel', { method: 'POST' });
      checkoutCancelled = true;
    } catch (x) {
      const orders = await call('/api/orders').catch(() => []);
      checkoutCancelled = orders.some(o => o.id === cancelledOrderId && o.status === 'cancelled');
      if (!checkoutCancelled) console.warn('Unable to confirm checkout cancellation.', x);
    }
  }
  if (paymentReturn === 'success') cart.set({});
  products = await api('/api/products').catch(() => []);
  render();
  if (paymentReturn === 'success') toast('Payment submitted. Confirmation will appear in Orders shortly.');
  if (paymentReturn === 'cancelled') toast(checkoutCancelled ? 'Checkout cancelled. Your cart is still available.' : 'Could not confirm checkout cancellation. Check your order status.');
}
function render() {
  if (supportRefresh) { clearInterval(supportRefresh); supportRefresh = null; }
  if (orderRefresh) { clearInterval(orderRefresh); orderRefresh = null; }
  $('#who').textContent = user ? user.name : '';
  root.replaceChildren(user ? dash() : authView());
}

function authView(mode = 'login') {
  const err = h('div', { class: 'err', role: 'alert' });
  const signup = mode === 'signup';
  const form = h('form', { onsubmit: async e => {
    e.preventDefault(); err.textContent = '';
    const v = Object.fromEntries(new FormData(e.target));
    try {
      const r = await api(signup ? '/api/auth/signup' : '/api/auth/login', { method: 'POST', body: v });
      save(r.token); user = r.user; render();
    } catch (x) { err.textContent = x.message; }
  } },
    signup && field('Full name', { id: 'name', name: 'name', required: true, autocomplete: 'name', maxlength: 60 }),
    field('Email', { id: 'email', name: 'email', type: 'email', required: true, autocomplete: 'email' }),
    field('Password', { id: 'password', name: 'password', type: 'password', required: true, autocomplete: signup ? 'new-password' : 'current-password' }),
    signup && h('p', { class: 'muted' }, 'At least 10 characters with upper case, lower case and a number.'),
    err, h('button', { class: 'btn full', type: 'submit' }, signup ? 'Create account' : 'Sign in'));
  return h('div', { class: 'panel narrow' },
    h('h2', { class: 't' }, signup ? 'Create your account' : 'Welcome back'),
    h('p', { class: 'muted' }, 'Orders, returns and support in one place.'), form,
    h('p', { class: 'muted', style: 'margin-top:16px' }, signup ? 'Already have an account? ' : 'New to NØVA? ',
      h('a', { class: 'account-link', href: '#', onclick: e => { e.preventDefault(); root.replaceChildren(authView(signup ? 'login' : 'signup')); } }, signup ? 'Sign in' : 'Create one')));
}

function dash() {
  const tabs = [['cart', 'Cart (' + cart.count() + ')'], ['orders', 'Orders'], ['support', 'Support'], ['assistant', 'Assistant']];
  const body = h('div');
  const go = t => {
    tab = t;
    if (t === 'support') history.replaceState(null, '', location.pathname + location.search);
    else location.hash = t;
    render();
  };
  const views = { cart: viewCart, orders: viewOrders, support: viewSupport, assistant: viewAssistant };
  (views[tab] || viewOrders)(body, go);
  return h('div', null,
    h('div', { class: 'row2', style: 'justify-content:space-between' },
      h('div', null, h('h2', { class: 't' }, 'Hi, ' + user.name.split(' ')[0]), h('span', { class: 'muted' }, user.email)),
      h('button', { class: 'ghost', onclick: async () => { try { await call('/api/auth/logout', { method: 'POST' }); } catch {} save(null); user = null; chatLog = []; render(); } }, 'Sign out')),
    h('div', { class: 'tabs' }, tabs.map(([k, l]) => h('button', { class: 'tab' + (k === tab ? ' on' : ''), onclick: () => go(k) }, l))), body);
}

function viewCart(el, go) {
  const idx = {}; products.forEach(p => p.variants.forEach(v => idx[v.id] = { p, v }));
  const c = cart.get(), lines = Object.entries(c).map(([id, q]) => [idx[id], q]).filter(([x]) => x);
  if (!lines.length) return el.append(h('div', { class: 'panel' }, h('p', null, 'Your cart is empty. '), h('a', { class: 'account-link', href: '/' }, 'Browse the shoes')));
  const total = lines.reduce((s, [x, q]) => s + x.p.price_cents * q, 0), err = h('div', { class: 'err' });
  const addr = h('textarea', { id: 'addr', placeholder: 'Street, city, postcode, country', maxlength: 300 });
  const checkoutButton = h('button', { class: 'btn full', onclick: async () => {
    err.textContent = '';
    checkoutButton.disabled = true;
    try {
      const r = await call('/api/orders', { method: 'POST', body: { address: addr.value, payment_method: 'cod', items: lines.map(([x, q]) => ({ variant_id: x.v.id, qty: q })) } });
      cart.set({}); toast('Order #' + r.id + ' placed with cash on delivery'); go('orders');
    } catch (x) { err.textContent = x.message; checkoutButton.disabled = false; }
  } }, 'Place order');
  const setQ = (x, q) => { const n = cart.get(); q < 1 ? delete n[x.v.id] : n[x.v.id] = Math.min(q, 10, x.v.stock); cart.set(n); render(); };
  el.append(h('div', { class: 'panel' }, h('div', { class: 'scroll' }, h('table', null,
    h('tbody', null, lines.map(([x, q]) => h('tr', null, h('td', null, h('b', null, x.p.name), h('div', { class: 'muted' }, x.v.color + ' · size ' + x.v.size)), h('td', null, money(x.p.price_cents)),
      h('td', null, h('div', { class: 'row2' }, h('button', { class: 'tab', 'aria-label': 'Less', onclick: () => setQ(x, q - 1) }, '−'), String(q), h('button', { class: 'tab', 'aria-label': 'More', onclick: () => setQ(x, q + 1) }, '+'))),
      h('td', null, money(x.p.price_cents * q))))))),
    h('h3', { class: 't', style: 'margin-top:16px' }, 'Total ' + money(total)), h('p', { class: 'muted' }, 'Final prices are confirmed by the server at checkout.'),
    h('label', { for: 'addr' }, 'Delivery address'), addr,
    h('div', { class: 'field-label' }, 'Payment method'),
    h('div', { class: 'payment-option', role: 'group', 'aria-label': 'Payment method' },
      h('span', { class: 'payment-option-indicator', 'aria-hidden': 'true' }),
      h('div', { class: 'payment-option-copy' },
        h('strong', null, 'Cash on delivery'),
        h('span', null, 'Pay when your order arrives'))),
    err, checkoutButton));
}

async function viewOrders(el, go) {
  let loading = false;
  let pollCount = 0;
  const load = async () => {
    if (loading) return;
    loading = true;
    let list;
    try { list = await call('/api/orders'); } catch (x) { el.replaceChildren(h('p', { class: 'err' }, x.message)); loading = false; return; }
    if (paymentReturn === 'success') {
      pollCount += 1;
      if (!list.some(o => o.status === 'pending_payment') || pollCount >= 20) {
        clearInterval(orderRefresh);
        orderRefresh = null;
      }
    }
    if (!list.length) {
      el.replaceChildren(paymentReturn === 'success'
        ? h('div', { class: 'panel' }, 'Payment was submitted. Your order will appear here as soon as Stripe confirms it.')
        : h('div', { class: 'panel' }, 'No orders yet.'));
      loading = false;
      return;
    }
    el.replaceChildren(...list.map(o => h('div', { class: 'panel', style: 'margin-bottom:14px' },
    h('div', { class: 'row2', style: 'justify-content:space-between' }, h('b', null, 'Order #' + o.id), chip(o.status)),
    h('p', { class: 'muted' }, when(o.created) + ' · ' + money(o.total_cents)),
    h('p', { class: 'muted' }, 'Payment: ' + ({ card: 'Card / digital wallet', cod: 'Cash on delivery', legacy: 'Legacy order' }[o.payment_method] || o.payment_method) + ' · ' + o.payment_status),
    o.status === 'pending_payment' && h('p', { class: 'muted' }, 'Payment confirmation is pending. This page will show the updated order status after Stripe confirms payment.'),
    h('p', null, o.items.map(i => i.qty + '× ' + i.name + (i.size ? ' (' + i.color + ', size ' + i.size + ')' : '')).join(', ')),
    h('div', { class: 'row2', style: 'margin-top:10px' },
      h('button', { class: 'ghost', onclick: () => { prefill = { order_id: o.id, subject: 'Help with order #' + o.id }; go('support'); } }, 'Get help'),
      ['processing', 'pending_payment'].includes(o.status) && h('button', { class: 'ghost', onclick: async () => {
        try { await call('/api/orders/' + o.id + '/cancel', { method: 'POST' }); toast('Order cancelled'); render(); } catch (x) { toast(x.message, true); } } }, o.status === 'pending_payment' ? 'Cancel checkout' : 'Cancel order')))));
    loading = false;
  };
  orderRefresh = setInterval(load, paymentReturn === 'success' ? 3000 : 15000);
  await load();
}

async function viewSupport(el) {
  const err = h('div', { class: 'err' }), pre = prefill || {}; prefill = null;
  const subject = h('input', { id: 's', maxlength: 120, value: pre.subject || '' }), msg = h('textarea', { id: 'm', maxlength: 2000 }, pre.message || '');
  const orderSel = h('select', { id: 'o' }, h('option', { value: '' }, 'Not about an order'));
  const thread = h('div'), list = h('div');
  let selectedTicket = null, draftTicket = null, refreshing = false;
  const closedNotice = () => h('div', { class: 'panel muted' }, 'This ticket has been closed by support.');
  const show = async id => {
    const draft = draftTicket === id ? thread.querySelector('textarea')?.value || '' : '';
    const box = h('textarea', { placeholder: 'Write a reply…', maxlength: 2000 });
    box.value = draft;
    const e2 = h('div', { class: 'err' });
    try {
      const t = await call('/api/tickets/' + id);
      if (selectedTicket !== id) return;
      thread.replaceChildren(h('div', { class: 'panel' }, h('h3', { class: 't' }, '#' + t.id + ' ' + t.subject), chip(t.status),
        t.messages.map(m => h('div', { class: 'msg ' + m.author_role }, h('div', { class: 'muted' }, (m.author_role === 'support' ? 'NØVA Support' : 'You') + ' · ' + when(m.created)), m.body)),
        t.status !== 'closed' && [box, e2, h('button', { class: 'btn sm', style: 'margin-top:10px', onclick: async () => {
          try { await call('/api/tickets/' + id + '/reply', { method: 'POST', body: { body: box.value } }); box.value = ''; await show(id); await load(); } catch (x) { e2.textContent = x.message; } } }, 'Send reply')]));
      draftTicket = id;
    } catch (x) {
      if (x.status === 404) {
        if (selectedTicket === id) { selectedTicket = null; draftTicket = null; thread.replaceChildren(closedNotice()); }
      } else {
        toast(x.message, true);
      }
    }
  };
  const load = async () => {
    if (refreshing) return;
    refreshing = true;
    try {
      const ts = await call('/api/tickets');
      list.replaceChildren(...(ts.length ? ts.map(t => h('button', { class: 'li', onclick: () => open(t.id) }, h('b', null, '#' + t.id + ' ' + t.subject), chip(t.status), ' ', h('span', { class: 'muted' }, when(t.updated)))) : [h('p', { class: 'muted' }, 'No open tickets.')]));
      if (selectedTicket !== null) {
        if (ts.some(t => t.id === selectedTicket)) await show(selectedTicket);
        else { selectedTicket = null; draftTicket = null; thread.replaceChildren(closedNotice()); }
      }
    } catch (x) {
      console.error('Unable to refresh support tickets', x);
    } finally {
      refreshing = false;
    }
  };
  const open = async id => { selectedTicket = id; await show(id); };
  call('/api/orders').then(os => os.forEach(o => orderSel.append(h('option', { value: o.id, selected: o.id === pre.order_id }, 'Order #' + o.id))));
  el.append(h('div', { class: 'split' },
    h('div', null, h('div', { class: 'panel' }, h('h3', { class: 't' }, 'New request'),
      h('label', { for: 'o' }, 'Related order'), orderSel, h('label', { for: 's' }, 'Subject'), subject, h('label', { for: 'm' }, 'How can we help?'), msg, err,
      h('button', { class: 'btn full', onclick: async () => {
        err.textContent = '';
        try { const r = await call('/api/tickets', { method: 'POST', body: { subject: subject.value, message: msg.value, order_id: orderSel.value ? +orderSel.value : null } });
          subject.value = msg.value = ''; toast('Ticket #' + r.id + ' sent'); await load(); open(r.id); } catch (x) { err.textContent = x.message; } } }, 'Send to support')),
      h('div', { class: 'panel', style: 'margin-top:14px' }, h('h3', { class: 't' }, 'Your tickets'), list)), thread));
  load();
  supportRefresh = setInterval(load, 15000);
}

function viewAssistant(el, go) {
  const log = h('div', { class: 'chat', 'aria-live': 'polite' }), input = h('input', { placeholder: 'Ask about products, your orders, account, or tickets…', maxlength: 1000 });
  const bub = (t, me) => { log.append(h('div', { class: 'bub ' + (me ? 'me' : 'bot') }, t)); log.scrollTop = log.scrollHeight; };
  if (!chatLog.length) chatLog.push({ role: 'assistant', content: 'Hi! I can help with NØVA products, your own order status and tracking, account details, and open support tickets. For anything else, open the Support tab.' });
  chatLog.forEach(m => bub(m.content, m.role === 'user'));
  const send = async () => {
    const text = input.value.trim(); if (!text) return; input.value = ''; bub(text, true);
    chatLog.push({ role: 'user', content: text });
    try {
      const r = await call('/api/assistant', { method: 'POST', body: { message: text } });
      chatLog.push({ role: 'assistant', content: r.reply }); bub(r.reply);
      if (r.escalate) {
        prefill = { subject: 'Request to speak with a human support agent', message: text };
        go('support');
      }
    } catch (x) { bub(x.message); }
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') send(); });
  el.append(h('div', { class: 'panel' }, log, h('div', { class: 'row2' }, input, h('button', { class: 'btn sm', onclick: send }, 'Send')),
    h('p', { class: 'muted', style: 'margin-top:10px' }, 'Messages stay in this chat unless you submit a support ticket. Never share card numbers or passwords.')));
}
boot();
