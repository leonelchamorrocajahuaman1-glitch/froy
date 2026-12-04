/* Berrywell store: catalogue, product sheet, cart, checkout, WhatsApp and order tracking. */
(() => {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));

  const SPRITE = {
    big: ['6.30% 13.19%', '49.62% 13.32%', '93.09% 13.32%'],
    small: ['6.68% 87.50%', '49.46% 87.50%', '93.01% 87.77%']
  };
  const DEFAULT_WA = 'https://wa.me/51951722824?text=' + encodeURIComponent('¡Hola! 👋 Me interesa conocer los productos de Berrywell. ¿Podrían brindarme más información?');

  const state = {
    settings: null, categories: [], products: [], byId: new Map(),
    q: '', cat: 'all', cart: [], featured: [], heroIndex: 0, heroQty: 1, psProduct: null, psQty: 1
  };

  // ---------- utilities ----------
  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) {
      if (kid === null || kid === undefined || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  const cur = () => (state.settings && state.settings.currency) || 'S/';
  const money = c => `${cur()}${(c / 100).toFixed(2)}`;
  const icon = (paths, vb = '0 0 24 24') => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', vb); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', '1.8'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
    s.setAttribute('aria-hidden', 'true');
    for (const d of paths) { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); s.append(p); }
    return s;
  };
  const ICON = {
    plus: () => icon(['M12 6v12M6 12h12']),
    minus: () => icon(['M6 12h12']),
    trash: () => icon(['M4 7h16', 'M9 7V5h6v2', 'M6.5 7l1 12.5h9l1-12.5', 'M10 11v5M14 11v5'])
  };
  const store = {
    get(k, def) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch { return def; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } }
  };
  const dateFmt = new Intl.DateTimeFormat('es-PE', { dateStyle: 'medium', timeStyle: 'short' });

  function artEl(p, size) {
    const el = h('div', { class: `art ${size}`, role: 'img', 'aria-label': p.label });
    el.style.setProperty('--pc', p.color);
    if (p.sprite) {
      el.style.backgroundImage = 'var(--sheet)';
      el.style.backgroundPosition = SPRITE[p.sprite.row][p.sprite.col];
    } else if (p.image) {
      el.classList.add('photo');
      el.style.backgroundImage = `url("${p.image}")`;
    } else {
      el.classList.add('none');
      el.textContent = p.emoji || '🥣';
    }
    return el;
  }

  let toastTimer = 0;
  function toast(text, action) {
    const t = $('#toast');
    t.textContent = '';
    t.append(h('span', {}, text));
    if (action) t.append(h('button', { type: 'button', onclick: () => { t.hidden = true; action.run(); } }, action.label));
    t.hidden = false;
    t.style.animation = 'none'; void t.offsetWidth; t.style.animation = '';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      method: opts.method || 'GET',
      headers: opts.body ? { 'Content-Type': 'application/json' } : {},
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin'
    });
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok) {
      const err = new Error((data && data.error) || 'No pudimos completar la solicitud. Inténtalo de nuevo.');
      err.status = res.status; err.data = data || {};
      throw err;
    }
    return data;
  }

  // ---------- data ----------
  async function loadStore() {
    const data = await api('/api/store');
    state.settings = data.settings;
    state.categories = data.categories;
    state.products = data.products;
    state.byId = new Map(data.products.map(p => [p.id, p]));
    sanitizeCart();
  }

  function applySettings() {
    const s = state.settings;
    $$('[data-store-name]').forEach(el => { el.textContent = s.store_name; });
    const logo = $('#logoText');
    logo.textContent = s.store_name;
    if (s.store_name.length > 10) { logo.setAttribute('textLength', '160'); logo.setAttribute('lengthAdjust', 'spacingAndGlyphs'); }
    $$('[data-tagline]').forEach(el => { el.textContent = s.tagline || ''; });
    if (s.hero_text) $('#heroPara').textContent = s.hero_text;
    if (s.about) $('#aboutText').textContent = s.about;
    $('#waFab').href = s.whatsapp_url || DEFAULT_WA;
    $$('[data-wa-link]').forEach(a => { a.href = s.whatsapp_url || DEFAULT_WA; });
    document.title = `${s.store_name} — Smoothie bowls`;
    const fee = s.delivery_fee_cents;
    $('#feeNote').textContent = fee > 0 ? `+ ${money(fee)}` : 'A tu dirección';
    renderVisit();
  }

  // ---------- hero ----------
  function heroSlides() {
    let list = state.products.filter(p => p.featured && (p.sprite || p.image));
    if (!list.length) list = state.products.filter(p => p.sprite && p.sprite.row === 'big');
    state.featured = list.slice(0, 5);
    return state.featured.map(p => ({
      color: p.color, accent: p.accent, label: p.label,
      art: p.sprite ? { type: 'sprite', col: p.sprite.col } : { type: 'photo', url: p.image }
    }));
  }

  function onHeroSlide(i) {
    state.heroIndex = i;
    const p = state.featured[i];
    if (!p) return;
    $('#heroName').textContent = p.flavor ? `${p.name} /` : p.name;
    $('#heroFlavor').textContent = p.flavor || '';
    $('#heroLink').href = `/producto/${p.slug}`;
    $('#heroSpec').textContent = p.ingredients || '';
    const pills = $('#heroPills');
    pills.textContent = '';
    p.tags.slice(0, 3).forEach(t => pills.append(h('span', { class: 'pill' }, t)));
    $('#heroPrice').textContent = money(p.price_cents);
    state.heroQty = 1;
    renderHeroQty();
  }

  function renderHeroQty() {
    const p = state.featured[state.heroIndex];
    const stock = p ? p.stock : 0;
    $('#qty').textContent = stock ? state.heroQty : 0;
    $('#minus').disabled = !stock || state.heroQty <= 1;
    $('#plus').disabled = !stock || state.heroQty >= Math.min(stock, 20);
    const cta = $('#cta');
    cta.disabled = !stock;
    cta.textContent = stock ? 'Comprar ahora' : 'Agotado';
  }

  // ---------- catalogue ----------
  function renderChips() {
    const chips = $('#chips');
    chips.textContent = '';
    const all = [{ id: 'all', name: 'Todos' }, ...state.categories.filter(c => state.products.some(p => p.category_id === c.id))];
    for (const c of all) {
      chips.append(h('button', {
        type: 'button', class: 'chip', 'aria-pressed': String(String(state.cat) === String(c.id)),
        onclick: () => { state.cat = c.id; renderChips(); renderGrid(); }
      }, c.name));
    }
  }

  const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  function renderGrid() {
    const grid = $('#grid');
    grid.textContent = '';
    const q = norm(state.q.trim());
    const list = state.products.filter(p => {
      if (state.cat !== 'all' && p.category_id !== state.cat) return false;
      if (!q) return true;
      return norm([p.label, p.ingredients, p.description, p.category, p.tags.join(' ')].join(' ')).includes(q);
    });
    if (!list.length) {
      grid.append(h('p', { class: 'grid-state' }, q
        ? `No encontramos bowls con “${state.q.trim()}”. Prueba con otro sabor o ingrediente.`
        : 'Todavía no hay productos en esta categoría.'));
      return;
    }
    list.forEach((p, i) => {
      const soldOut = p.stock <= 0;
      const card = h('article', { class: 'card', style: `--pc:${p.color};--i:${Math.min(i, 8)}` },
        soldOut ? h('span', { class: 'soldout' }, 'Agotado') : (p.stock <= 5 ? h('span', { class: 'low' }, `Quedan ${p.stock}`) : null),
        h('div', { class: 'card-art' }, artEl(p, '')),
        p.category ? h('p', { class: 'card-cat' }, p.category) : null,
        h('h3', {}, h('a', { href: `/producto/${p.slug}`, 'data-product': p.slug }, p.label)),
        p.ingredients ? h('p', { class: 'ing' }, p.ingredients) : null,
        p.tags.length ? h('div', { class: 'tags' }, p.tags.map(t => h('span', { class: 'tag' }, t))) : null,
        h('div', { class: 'card-foot' },
          h('span', { class: 'amount' }, money(p.price_cents)),
          h('button', {
            type: 'button', class: 'add', disabled: soldOut, 'aria-label': `Agregar ${p.label} al carrito`,
            onclick: () => addToCart(p.id, 1)
          }, ICON.plus(), soldOut ? 'Agotado' : 'Agregar')
        )
      );
      grid.append(card);
    });
  }

  // ---------- "Lo que hacemos": una división por categoría + servicios reales ----------
  function renderDivisions() {
    const ol = $('#divisions');
    if (!ol) return;
    ol.textContent = '';
    const divs = state.categories
      .map(c => ({ c, items: state.products.filter(p => p.category_id === c.id) }))
      .filter(d => d.items.length)
      .map(d => {
        const min = Math.min(...d.items.map(p => p.price_cents));
        const names = [...new Set(d.items.map(p => p.flavor || p.name))].slice(0, 3);
        return {
          kicker: d.c.name,
          title: `${names.join(', ')}. Desde ${money(min)}.`,
          label: `Ver ${d.c.name.toLowerCase()}`,
          attrs: { href: '#catalogo', 'data-filter-cat': String(d.c.id) }
        };
      });
    divs.push(
      { kicker: 'Pedidos en línea', title: 'Arma tu carrito y confírmalo por WhatsApp en un minuto.', label: 'Abrir carrito', attrs: { href: '/carrito', 'data-open': 'cart' } },
      { kicker: 'Seguimiento', title: 'Sigue tu pedido en tiempo real con tu código.', label: 'Seguir mi pedido', attrs: { href: '/pedido', 'data-open': 'track' } }
    );
    divs.forEach((d, i) => {
      ol.append(h('li', { class: `division ${i % 2 ? 'is-right' : 'is-left'}` },
        h('span', { class: 'division-index fs-label', 'data-anim': 'fade' }, String(i + 1)),
        h('div', { class: 'division-content' },
          h('h3', { class: 'fs-h4', 'data-anim': 'fade' }, d.kicker),
          h('p', { class: 'fs-h3', 'data-anim': 'title' }, d.title),
          h('a', { class: 'link-block', 'data-anim': 'fade', ...d.attrs },
            h('span', { class: 'lb-arrow lb-left', 'aria-hidden': 'true' }),
            h('span', { class: 'lb-label' }, d.label),
            h('span', { class: 'lb-arrow lb-right', 'aria-hidden': 'true' })))));
    });
  }

  function renderVisit() {
    const s = state.settings;
    const card = $('#visitCard');
    card.textContent = '';
    const row = (label, ...content) => card.append(h('div', {}, h('dt', {}, label), h('dd', {}, ...content)));
    const place = [s.address, s.city].filter(Boolean).join(', ');
    row('Dirección', place || 'Coordina el recojo o el delivery por WhatsApp.',
      s.maps_url ? [h('br'), h('a', { href: s.maps_url, target: '_blank', rel: 'noopener noreferrer' }, 'Cómo llegar')] : null);
    if (s.hours) row('Horario', s.hours);
    if (s.phone) row('Teléfono', h('span', { style: 'user-select:all' }, s.phone));
    row('WhatsApp', waButton('Escríbenos', s.whatsapp_url));
    if (s.email) row('Correo', h('span', { style: 'user-select:all' }, s.email));
    if (s.instagram) row('Instagram', h('a', { href: `https://instagram.com/${encodeURIComponent(s.instagram)}`, target: '_blank', rel: 'noopener noreferrer' }, `@${s.instagram}`));
  }

  function waGlyph() { return $('#waFab svg').cloneNode(true); }
  function waButton(label, href) {
    return h('a', { class: 'btn-wa', href: href || DEFAULT_WA, target: '_blank', rel: 'noopener noreferrer' }, waGlyph(), label);
  }

  // ---------- cart ----------
  function sanitizeCart() {
    const raw = store.get('bw_cart', []);
    const out = [];
    if (Array.isArray(raw)) {
      for (const it of raw) {
        const p = state.byId.get(Number(it && it.id));
        if (!p || p.stock <= 0) continue;
        const qty = Math.max(1, Math.min(Number(it.qty) || 1, p.stock, 50));
        if (!out.some(o => o.id === p.id)) out.push({ id: p.id, qty });
      }
    }
    state.cart = out;
    saveCart();
  }
  function saveCart() { store.set('bw_cart', state.cart); updateCount(); }
  function updateCount() {
    const n = state.cart.reduce((a, i) => a + i.qty, 0);
    $$('[data-cart-count]').forEach(el => { el.textContent = n; el.hidden = n === 0; });
    const heroCart = $('.ic.cart');
    if (heroCart) heroCart.setAttribute('aria-label', n ? `Carrito, ${n} ${n === 1 ? 'producto' : 'productos'}` : 'Carrito vacío');
  }
  function addToCart(id, qty, { silent = false } = {}) {
    const p = state.byId.get(id);
    if (!p || p.stock <= 0) { toast('Ese producto está agotado por ahora.'); return false; }
    const line = state.cart.find(i => i.id === id);
    const max = Math.min(p.stock, 50);
    const current = line ? line.qty : 0;
    if (current >= max) { toast(`Ya tienes el máximo disponible de ${p.label}.`); return false; }
    const next = Math.min(current + qty, max);
    if (line) line.qty = next; else state.cart.push({ id, qty: next });
    saveCart();
    renderCart();
    if (!silent) toast(`${p.label} se agregó al carrito.`, { label: 'Ver carrito', run: () => navigate('/carrito') });
    return true;
  }
  function setQty(id, qty) {
    const p = state.byId.get(id);
    const line = state.cart.find(i => i.id === id);
    if (!p || !line) return;
    line.qty = Math.max(1, Math.min(qty, p.stock, 50));
    saveCart(); renderCart();
  }
  function removeLine(id) {
    state.cart = state.cart.filter(i => i.id !== id);
    saveCart(); renderCart();
  }
  function totals(delivery) {
    const subtotal = state.cart.reduce((a, i) => a + (state.byId.get(i.id)?.price_cents || 0) * i.qty, 0);
    const fee = delivery === 'delivery' ? (state.settings?.delivery_fee_cents || 0) : 0;
    return { subtotal, fee, total: subtotal + fee };
  }
  function renderTotals(dl, delivery) {
    const t = totals(delivery);
    dl.textContent = '';
    dl.append(h('dt', {}, 'Subtotal'), h('dd', {}, money(t.subtotal)));
    if (delivery === 'delivery') {
      dl.append(h('dt', {}, 'Delivery'), h('dd', {}, t.fee ? money(t.fee) : 'Sin costo'));
    } else if (delivery === 'recojo') {
      dl.append(h('dt', {}, 'Recojo en tienda'), h('dd', {}, 'Sin costo'));
    }
    dl.append(h('dt', { class: 'grand' }, 'Total'), h('dd', { class: 'grand' }, money(t.total)));
  }
  function renderCart() {
    const list = $('#cartList');
    list.textContent = '';
    const empty = state.cart.length === 0;
    $('#cartEmpty').hidden = !empty;
    $('#cartFoot').hidden = empty;
    list.hidden = empty;
    const ea = $('#cartEmpty .art');
    if (ea && state.products[0] && !ea.style.backgroundImage) {
      const a = artEl(state.products.find(p => p.sprite) || state.products[0], 'art-md empty-art');
      ea.replaceWith(a);
    }
    for (const line of state.cart) {
      const p = state.byId.get(line.id);
      if (!p) continue;
      const max = Math.min(p.stock, 50);
      list.append(h('li', { class: 'cart-item' },
        artEl(p, 'art-sm'),
        h('div', {}, h('div', { class: 'ci-name' }, `${p.emoji} ${p.label}`), h('div', { class: 'ci-unit' }, `${money(p.price_cents)} c/u`)),
        h('div', { class: 'ci-line' }, money(p.price_cents * line.qty)),
        h('div', { class: 'ci-controls' },
          h('div', { class: 'mini-step' },
            h('button', { type: 'button', 'aria-label': `Quitar una unidad de ${p.label}`, disabled: line.qty <= 1, onclick: () => setQty(p.id, line.qty - 1) }, ICON.minus()),
            h('span', { 'aria-live': 'polite' }, line.qty),
            h('button', { type: 'button', 'aria-label': `Agregar una unidad de ${p.label}`, disabled: line.qty >= max, onclick: () => setQty(p.id, line.qty + 1) }, ICON.plus())
          ),
          h('button', { type: 'button', class: 'remove', onclick: () => removeLine(p.id) }, ICON.trash(), 'Eliminar')
        )
      ));
    }
    renderTotals($('#cartTotals'), null);
    renderTotals($('#checkoutTotals'), deliveryChoice());
  }

  // ---------- checkout ----------
  const form = () => $('#checkoutForm');
  const deliveryChoice = () => (form().querySelector('input[name="delivery"]:checked') || {}).value || 'delivery';

  function setStep(step) {
    $$('#cartDrawer .drawer-step').forEach(el => { el.hidden = el.dataset.step !== step; });
    $('#drawerTitle').textContent = step === 'checkout' ? 'Tus datos' : step === 'done' ? 'Listo' : 'Tu carrito';
    if (step === 'checkout') {
      renderTotals($('#checkoutTotals'), deliveryChoice());
      const saved = store.get('bw_customer', {});
      const f = form();
      if (!f.name.value && saved.name) f.name.value = saved.name;
      if (!f.phone.value && saved.phone) f.phone.value = saved.phone;
      if (!f.address.value && saved.address) f.address.value = saved.address;
      toggleAddress();
      setTimeout(() => (f.name.value ? (f.phone.value ? f.address : f.phone) : f.name).focus({ preventScroll: true }), 60);
    }
  }
  function toggleAddress() {
    const d = deliveryChoice();
    $('#addressField').hidden = d !== 'delivery';
    renderTotals($('#checkoutTotals'), d);
  }
  function clearErrors() {
    $$('#checkoutForm [data-err]').forEach(e => { e.textContent = ''; });
    $$('#checkoutForm .invalid').forEach(e => e.classList.remove('invalid'));
  }
  function fieldError(name, msg) {
    const slot = $(`#checkoutForm [data-err="${name}"]`) || $('#checkoutForm [data-err="form"]');
    slot.textContent = msg;
    const input = form().elements[name];
    if (input && input.classList) { input.classList.add('invalid'); input.setAttribute('aria-invalid', 'true'); }
  }
  function validateCheckout(f) {
    let ok = true;
    const name = f.name.value.trim();
    const phone = f.phone.value.replace(/\D/g, '');
    if (name.length < 2) { fieldError('name', 'Escribe tu nombre para saber a quién entregar el pedido.'); ok = false; }
    if (phone.length < 8 || phone.length > 15) { fieldError('phone', 'Escribe un teléfono válido, por ejemplo 951 722 824.'); ok = false; }
    if (deliveryChoice() === 'delivery' && f.address.value.trim().length < 5) { fieldError('address', 'Escribe la dirección completa con una referencia.'); ok = false; }
    return ok;
  }

  async function submitOrder(ev) {
    ev.preventDefault();
    const f = form();
    clearErrors();
    if (!state.cart.length) { setStep('cart'); return; }
    if (!validateCheckout(f)) { const bad = $('#checkoutForm .invalid'); if (bad) bad.focus(); return; }
    const btn = $('#placeOrder');
    btn.disabled = true; btn.textContent = 'Enviando…';
    const body = {
      name: f.name.value, phone: f.phone.value, delivery: deliveryChoice(),
      address: f.address.value, payment: f.payment.value, notes: f.notes.value,
      items: state.cart.map(i => ({ id: i.id, qty: i.qty }))
    };
    try {
      const res = await api('/api/orders', { method: 'POST', body });
      store.set('bw_customer', { name: body.name.trim(), phone: body.phone.trim(), address: body.address.trim() });
      const recent = store.get('bw_orders', []).filter(o => o && o.code !== res.order.code);
      recent.unshift({ code: res.order.code, created_at: res.order.created_at, total_cents: res.order.total_cents });
      store.set('bw_orders', recent.slice(0, 8));
      state.cart = []; saveCart(); renderCart();
      f.notes.value = '';
      $('#doneCode').textContent = res.order.code;
      const wa = $('#doneWa');
      wa.href = res.whatsapp_url;
      if (!wa.querySelector('svg')) wa.prepend(waGlyph());
      $('#doneMsg').textContent = res.message;
      $('#doneTrack').onclick = () => navigate(`/pedido/${res.order.code}`, { replace: true });
      setStep('done');
      loadStore().then(() => { renderGrid(); }).catch(() => {});
    } catch (err) {
      if (err.status === 400 && err.data.field) fieldError(err.data.field, err.message);
      else fieldError('form', err.message);
      if (err.status === 409) {
        try { await loadStore(); renderGrid(); renderCart(); } catch { /* keep cart */ }
      }
    } finally {
      btn.disabled = false; btn.textContent = 'Confirmar pedido';
    }
  }

  // ---------- product sheet ----------
  function fillProduct(p) {
    state.psProduct = p; state.psQty = 1;
    const sheet = $('#productSheet');
    sheet.style.setProperty('--pc', p.color);
    $('#psArt').replaceWith(Object.assign(artEl(p, 'art-xl'), { id: 'psArt' }));
    $('#psCat').textContent = p.category || '';
    $('#psName').textContent = p.label;
    $('#psSpec').textContent = p.ingredients || '';
    const pills = $('#psPills'); pills.textContent = '';
    p.tags.forEach(t => pills.append(h('span', { class: 'pill' }, t)));
    $('#psDesc').textContent = p.description || '';
    $('#psStock').textContent = p.stock <= 0 ? 'Agotado por ahora' : p.stock <= 5 ? `Quedan ${p.stock} unidades` : 'Disponible hoy';
    $('#psPrice').textContent = money(p.price_cents);
    renderPsQty();
    document.title = `${p.label} · ${state.settings ? state.settings.store_name : 'Berrywell'}`;
  }
  function renderPsQty() {
    const p = state.psProduct;
    const max = Math.min(p.stock, 20);
    $('#psQty').textContent = p.stock ? state.psQty : 0;
    $('#psMinus').disabled = !p.stock || state.psQty <= 1;
    $('#psPlus').disabled = !p.stock || state.psQty >= max;
    $('#psAdd').disabled = !p.stock;
    $('#psBuy').disabled = !p.stock;
  }

  // ---------- tracking ----------
  const STEPS = ['pendiente', 'confirmado', 'preparando', 'enviado', 'entregado'];
  const STEP_LABEL = d => ({ pendiente: 'Recibido', confirmado: 'Confirmado', preparando: 'Preparando', enviado: d === 'recojo' ? 'Listo' : 'En camino', entregado: 'Entregado' });
  const STATUS_TEXT = {
    pendiente: 'Recibimos tu pedido. Te confirmaremos por WhatsApp en breve.',
    confirmado: 'Tu pedido está confirmado.',
    preparando: 'Estamos preparando tus bowls.',
    enviado: 'Tu pedido va en camino.',
    entregado: 'Pedido entregado. ¡Que lo disfrutes!',
    cancelado: 'Este pedido fue cancelado. Si es un error, escríbenos por WhatsApp.'
  };
  let trackTimer = 0;

  function renderRecent() {
    const recent = store.get('bw_orders', []);
    const box = $('#recentOrders');
    box.hidden = !recent.length;
    const list = $('#recentList');
    list.textContent = '';
    recent.forEach(o => list.append(h('button', { type: 'button', onclick: () => navigate(`/pedido/${o.code}`, { replace: true }) }, o.code)));
  }

  async function loadTracking(code) {
    clearTimeout(trackTimer);
    const out = $('#trackResult');
    const err = $('#trackErr');
    err.textContent = '';
    if (!code) { out.hidden = true; return; }
    $('#trackCode').value = code;
    try {
      const { order } = await api(`/api/orders/${encodeURIComponent(code)}`);
      renderTracking(order);
      if (!['entregado', 'cancelado'].includes(order.status)) {
        trackTimer = setTimeout(() => { if (!$('#trackSheet').hidden) loadTracking(code); }, 30000);
      }
    } catch (e) {
      out.hidden = true;
      err.textContent = e.message;
    }
  }

  function renderTracking(o) {
    const out = $('#trackResult');
    out.textContent = '';
    out.hidden = false;
    const labels = STEP_LABEL(o.delivery);
    const idx = STEPS.indexOf(o.status);
    out.append(h('div', { class: 'tr-head' },
      h('span', { class: 'tr-code' }, o.code),
      h('span', { class: 'tr-date' }, `Pedido el ${dateFmt.format(new Date(o.created_at))}`)));
    out.append(h('p', { class: 'tr-status', style: 'margin-top:14px' }, STATUS_TEXT[o.status] || ''));
    if (o.status === 'cancelado') {
      out.append(h('p', { class: 'tr-cancel' }, 'Pedido cancelado'));
    } else {
      out.append(h('ol', { class: 'timeline', 'aria-label': 'Estado del pedido' },
        STEPS.map((s, i) => h('li', { class: i < idx ? 'done' : i === idx ? 'done now' : '', 'aria-current': i === idx ? 'step' : null }, labels[s]))));
    }
    out.append(h('ul', { class: 'tr-items' }, o.items.map(i => h('li', {},
      h('span', {}, `${i.emoji} ${i.name} × ${i.qty}`), h('span', {}, money(i.unit_price_cents * i.qty))))));
    if (o.delivery_cents) out.append(h('ul', { class: 'tr-items' }, h('li', {}, h('span', {}, 'Delivery'), h('span', {}, money(o.delivery_cents)))));
    out.append(h('div', { class: 'tr-total' }, h('span', {}, 'Total'), h('span', {}, money(o.total_cents))));
    const waText = `Hola, quisiera consultar por mi pedido ${o.code}.`;
    const number = state.settings ? state.settings.whatsapp : '51951722824';
    out.append(h('div', { class: 'tr-help' }, h('span', {}, '¿Tienes alguna duda?'),
      waButton('Consultar por WhatsApp', `https://wa.me/${number}?text=${encodeURIComponent(waText)}`)));
  }

  // ---------- overlays & routing ----------
  let openName = null;
  let lastFocus = null;
  const overlayEl = { product: '#productSheet', cart: '#cartDrawer', track: '#trackSheet' };

  function lock(on) {
    document.body.classList.toggle('lock', on);
    if (window.BWHero) on ? BWHero.pause('overlay') : BWHero.resume('overlay');
  }

  function hideOverlay(name, animate = true) {
    const el = $(overlayEl[name]);
    if (!el || el.hidden) return;
    const finish = () => { el.hidden = true; el.classList.remove('leave', 'enter'); };
    if (name === 'cart') {
      const scrim = $('#scrim');
      if (animate) { scrim.classList.add('leave'); setTimeout(() => { scrim.hidden = true; scrim.classList.remove('leave'); }, 240); }
      else scrim.hidden = true;
    }
    if (name === 'track') clearTimeout(trackTimer);
    if (animate) { el.classList.add('leave'); setTimeout(finish, 280); } else finish();
  }

  function showOverlay(name, opts = {}) {
    if (openName && openName !== name) hideOverlay(openName, false);
    const el = $(overlayEl[name]);
    const fresh = el.hidden;
    if (fresh) lastFocus = document.activeElement;
    if (name === 'product') {
      const p = state.products.find(x => x.slug === opts.slug);
      if (!p) {
        if (state.settings) { toast('Ese producto ya no está disponible.'); history.replaceState(null, '', '/'); route(); }
        return;
      }
      fillProduct(p);
    }
    if (name === 'cart') {
      $('#scrim').hidden = false;
      renderCart();
      setStep(opts.step || 'cart');
    }
    if (name === 'track') {
      renderRecent();
      if (opts.code) loadTracking(opts.code.toUpperCase());
      else { $('#trackResult').hidden = true; $('#trackErr').textContent = ''; }
    }
    el.hidden = false;
    if (fresh) {
      el.classList.remove('leave');
      if (name !== 'cart') { el.classList.add('enter'); setTimeout(() => el.classList.remove('enter'), 520); }
      el.scrollTop = 0;
      const focusTarget = name === 'track' && !opts.code ? $('#trackCode') : el.querySelector('[data-close]');
      setTimeout(() => focusTarget && focusTarget.focus({ preventScroll: true }), 30);
    }
    openName = name;
    lock(true);
  }

  function route(opts = {}) {
    const p = location.pathname;
    let m;
    if ((m = p.match(/^\/producto\/([a-z0-9-]+)\/?$/))) return showOverlay('product', { slug: m[1] });
    if (/^\/carrito\/?$/.test(p)) return showOverlay('cart', { step: opts.step });
    if ((m = p.match(/^\/pedido(?:\/([A-Za-z0-9-]+))?\/?$/))) return showOverlay('track', { code: m[1] });
    if (openName) {
      hideOverlay(openName);
      openName = null;
      lock(false);
      if (state.settings) document.title = `${state.settings.store_name} — Smoothie bowls`;
      if (lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
    }
  }

  function navigate(path, { replace = false, step } = {}) {
    if (location.pathname !== path) {
      const st = { bw: true, depth: ((history.state && history.state.depth) || 0) + (replace ? 0 : 1) };
      replace ? history.replaceState(st, '', path) : history.pushState(st, '', path);
    }
    route({ step });
  }

  function closeOverlay() {
    if (history.state && history.state.bw && history.state.depth > 0) history.back();
    else { history.replaceState(null, '', '/'); route(); }
  }

  function scrollToSection(id) {
    const go = () => {
      const el = document.getElementById(id);
      if (!el) return;
      if (id === 'inicio') window.scrollTo({ top: 0, behavior: 'smooth' });
      else el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    if (openName) { closeOverlay(); setTimeout(go, 320); } else go();
  }

  function trapFocus(ev) {
    if (ev.key !== 'Tab' || !openName) return;
    const box = $(overlayEl[openName]);
    const items = $$('a[href],button:not([disabled]),input:not([type="hidden"]),select,textarea,summary', box).filter(el => el.offsetParent !== null);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
    else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
  }

  // ---------- wiring ----------
  function bind() {
    document.addEventListener('click', ev => {
      const t = ev.target.closest('[data-scroll],[data-open],[data-product],[data-close],[data-filter-cat]');
      if (!t) return;
      if (t.dataset.filterCat) {
        ev.preventDefault();
        state.cat = Number(t.dataset.filterCat);
        state.q = ''; $('#search').value = '';
        renderChips(); renderGrid();
        scrollToSection('catalogo');
      } else if (t.dataset.scroll) {
        ev.preventDefault();
        scrollToSection(t.dataset.scroll);
      } else if (t.dataset.open) {
        ev.preventDefault();
        navigate(t.dataset.open === 'cart' ? '/carrito' : '/pedido');
      } else if (t.dataset.product) {
        ev.preventDefault();
        navigate(`/producto/${t.dataset.product}`);
      } else if (t.hasAttribute('data-close')) {
        ev.preventDefault();
        closeOverlay();
      }
    });
    $('#scrim').addEventListener('click', closeOverlay);
    document.addEventListener('keydown', ev => {
      if (ev.key === 'Escape' && openName) { ev.preventDefault(); closeOverlay(); }
      trapFocus(ev);
    });
    window.addEventListener('popstate', () => route());

    // hero
    $('#minus').addEventListener('click', () => { state.heroQty = Math.max(1, state.heroQty - 1); renderHeroQty(); });
    $('#plus').addEventListener('click', () => {
      const p = state.featured[state.heroIndex];
      state.heroQty = Math.min(p ? Math.min(p.stock, 20) : 1, state.heroQty + 1); renderHeroQty();
    });
    $('#cta').addEventListener('click', () => {
      const p = state.featured[state.heroIndex];
      if (!p) return;
      if (addToCart(p.id, state.heroQty, { silent: true })) navigate('/carrito', { step: 'checkout' });
    });
    $('#heroBack').addEventListener('click', () => window.BWHero && BWHero.go(-1));
    $('#heroLink').addEventListener('click', ev => {
      const p = state.featured[state.heroIndex];
      if (!p) return;
      ev.preventDefault();
      navigate(`/producto/${p.slug}`);
    });

    // catalogue
    let searchTimer = 0;
    $('#search').addEventListener('input', ev => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { state.q = ev.target.value; renderGrid(); }, 120);
    });

    // product sheet
    $('#psMinus').addEventListener('click', () => { state.psQty = Math.max(1, state.psQty - 1); renderPsQty(); });
    $('#psPlus').addEventListener('click', () => { state.psQty = Math.min(Math.min(state.psProduct.stock, 20), state.psQty + 1); renderPsQty(); });
    $('#psAdd').addEventListener('click', () => { if (addToCart(state.psProduct.id, state.psQty)) closeOverlay(); });
    $('#psBuy').addEventListener('click', () => {
      if (addToCart(state.psProduct.id, state.psQty, { silent: true })) navigate('/carrito', { replace: true, step: 'checkout' });
    });

    // cart & checkout
    $('#toCheckout').addEventListener('click', () => setStep('checkout'));
    $('#backToCart').addEventListener('click', () => setStep('cart'));
    form().addEventListener('change', ev => { if (ev.target.name === 'delivery') toggleAddress(); });
    form().addEventListener('input', ev => {
      if (ev.target.classList.contains('invalid')) {
        ev.target.classList.remove('invalid'); ev.target.removeAttribute('aria-invalid');
        const e = $(`#checkoutForm [data-err="${ev.target.name}"]`); if (e) e.textContent = '';
      }
    });
    form().addEventListener('submit', submitOrder);

    // tracking
    $('#trackForm').addEventListener('submit', ev => {
      ev.preventDefault();
      const code = $('#trackCode').value.trim().toUpperCase().replace(/\s+/g, '');
      if (!code) { $('#trackErr').textContent = 'Escribe el código que recibiste al hacer tu pedido.'; return; }
      navigate(`/pedido/${code.startsWith('BW-') ? code : 'BW-' + code.replace(/^BW/, '')}`, { replace: true });
    });

    // compact bar
    const bar = $('#bar');
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(([en]) => bar.classList.toggle('show', !en.isIntersecting), { rootMargin: '-72px 0px 0px 0px' }).observe($('#inicio'));
    }
    $('#year').textContent = new Date().getFullYear();
  }

  async function boot() {
    bind();
    sanitizeCart();
    try {
      await loadStore();
      applySettings();
      renderChips();
      renderGrid();
      renderDivisions();
      renderCart();
      window.BWHero && BWHero.init({ slides: heroSlides(), onSlide: onHeroSlide });
    } catch (err) {
      const grid = $('#grid');
      grid.textContent = '';
      grid.append(h('p', { class: 'grid-state' }, 'No pudimos cargar los bowls. Revisa tu conexión e inténtalo de nuevo. '),
        h('button', { type: 'button', class: 'btn-dark', onclick: () => location.reload() }, 'Reintentar'));
      window.BWHero && BWHero.init({ slides: [], onSlide: () => {} });
      $('#cta').disabled = true;
    }
    route();
    document.dispatchEvent(new CustomEvent('bw:ready'));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
