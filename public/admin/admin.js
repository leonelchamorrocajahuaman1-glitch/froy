/* Berrywell admin panel. Hash routes: #resumen, #pedidos[/id], #productos[/id|nuevo], #categorias, #clientes[/id], #configuracion */
(() => {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const view = $('#view');

  const SPRITE = {
    big: ['6.30% 13.19%', '49.62% 13.32%', '93.09% 13.32%'],
    small: ['6.68% 87.50%', '49.46% 87.50%', '93.01% 87.77%']
  };
  const SPRITE_NAMES = ['Ruby (frambuesa)', 'Peach (durazno)', 'Ube (lila)'];
  const STATUSES = ['pendiente', 'confirmado', 'preparando', 'enviado', 'entregado', 'cancelado'];
  const STATUS_LABEL = { pendiente: 'Pendiente', confirmado: 'Confirmado', preparando: 'Preparando', enviado: 'Enviado', entregado: 'Entregado', cancelado: 'Cancelado' };
  const PAYMENT = { efectivo: 'Efectivo', yape: 'Yape', plin: 'Plin', tarjeta: 'Tarjeta (POS)' };

  const app = { me: null, csrf: '', currency: 'S/', isOwner: false };

  // ---------- helpers ----------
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
  const svg = (d, w = 17) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', '1.9'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
    s.setAttribute('aria-hidden', 'true'); s.style.width = s.style.height = `${w}px`;
    for (const p of [].concat(d)) { const e = document.createElementNS('http://www.w3.org/2000/svg', 'path'); e.setAttribute('d', p); s.append(e); }
    return s;
  };
  const I = {
    plus: () => svg('M12 5v14M5 12h14'), back: () => svg('M15 6l-6 6 6 6'), search: () => svg(['M20 20l-4.2-4.2', 'M11 17.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13']),
    edit: () => svg(['M4 20h4L19 9l-4-4L4 16z', 'M13.5 6.5l4 4']), trash: () => svg(['M4 7h16', 'M9 7V5h6v2', 'M6.5 7l1 12.5h9l1-12.5'])
  };
  const money = c => `${app.currency}${(Number(c || 0) / 100).toFixed(2)}`;
  const dtFmt = new Intl.DateTimeFormat('es-PE', { dateStyle: 'medium', timeStyle: 'short' });
  const dFmt = new Intl.DateTimeFormat('es-PE', { day: 'numeric', month: 'short' });
  const fmtDate = s => s ? dtFmt.format(new Date(s)) : '—';
  const phoneFmt = p => {
    const d = String(p || '');
    if (d.length === 11 && d.startsWith('51')) return `+51 ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8)}`;
    return d ? `+${d}` : '—';
  };
  const statusPill = s => h('span', { class: `pill s-${s}` }, STATUS_LABEL[s] || s);

  async function api(path, { method = 'GET', body } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET') headers['X-CSRF-Token'] = app.csrf;
    const res = await fetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
    let data = {};
    try { data = await res.json(); } catch { /* empty body */ }
    if (res.status === 401) { location.replace('/admin/login'); throw new Error(data.error || 'Sesión terminada'); }
    if (!res.ok) { const e = new Error(data.error || 'No se pudo completar la acción.'); e.status = res.status; e.data = data; throw e; }
    return data;
  }

  let toastTimer = 0;
  function toast(msg, bad = false) {
    $$('.toast').forEach(t => t.remove());
    const t = h('div', { class: `toast${bad ? ' bad' : ''}`, role: 'status' }, msg);
    document.body.append(t);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.remove(), bad ? 5000 : 2800);
  }

  function confirmDialog({ title, text, confirm = 'Eliminar', danger = true }) {
    return new Promise(resolve => {
      const prev = document.activeElement;
      const close = v => { back.remove(); document.removeEventListener('keydown', onKey); if (prev) prev.focus(); resolve(v); };
      const onKey = e => { if (e.key === 'Escape') close(false); };
      const ok = h('button', { type: 'button', class: `btn ${danger ? 'danger solid' : 'primary'}`, onclick: () => close(true) }, confirm);
      const back = h('div', { class: 'modal-back', onclick: e => { if (e.target === back) close(false); } },
        h('div', { class: 'modal', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'mTitle' },
          h('h2', { id: 'mTitle' }, title), h('p', {}, text),
          h('div', { class: 'btn-row' }, h('button', { type: 'button', class: 'btn', onclick: () => close(false) }, 'Cancelar'), ok)));
      document.body.append(back);
      document.addEventListener('keydown', onKey);
      ok.focus();
    });
  }

  function pageHead(title, sub, actions, crumb) {
    return h('div', { class: 'page-head' },
      h('div', {}, crumb ? h('a', { class: 'crumb', href: crumb.href }, I.back(), crumb.label) : null, h('h1', {}, title), sub ? h('p', {}, sub) : null),
      actions ? h('div', { class: 'btn-row' }, actions) : null);
  }

  function setView(...nodes) {
    view.textContent = '';
    view.append(...nodes);
  }

  function formErrors(form) {
    return {
      clear() { $$('[data-err]', form).forEach(e => { e.textContent = ''; }); $$('.invalid', form).forEach(e => e.classList.remove('invalid')); },
      show(err) {
        const field = err.data && err.data.field;
        const slot = (field && $(`[data-err="${field}"]`, form)) || $('[data-err="form"]', form);
        if (slot) slot.textContent = err.message; else toast(err.message, true);
        const input = field && form.elements[field];
        if (input && input.classList) { input.classList.add('invalid'); input.focus(); }
      }
    };
  }
  const field = (label, input, { hint, name, full } = {}) => h('div', { class: `field${full ? ' full' : ''}` },
    h('label', { for: input.id }, label), input, hint ? h('p', { class: 'hint' }, hint) : null, h('p', { class: 'err', 'data-err': name || input.name }));
  const input = (name, value = '', attrs = {}) => h('input', { class: 'input', id: `f_${name}`, name, value: value ?? '', ...attrs });
  const textarea = (name, value = '', attrs = {}) => { const t = h('textarea', { class: 'input', id: `f_${name}`, name, ...attrs }); t.value = value ?? ''; return t; };
  const select = (name, options, value, attrs = {}) => {
    const s = h('select', { class: 'input', id: `f_${name}`, name, ...attrs }, options.map(([v, l]) => h('option', { value: v }, l)));
    s.value = value ?? ''; return s;
  };
  const switchEl = (checked, onchange, label, disabled) => h('label', { class: 'switch', title: label },
    h('input', { type: 'checkbox', checked: Boolean(checked), 'aria-label': label, disabled, onchange }), h('span'));

  // Resizes photos to at most 1600 px and re-encodes them as WebP so uploads stay small (the server accepts up to 3 MB).
  async function shrinkImage(file) {
    if (!/^image\/(jpeg|png|webp|avif)$/.test(file.type)) return file;
    try {
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      if (scale === 1 && file.size <= 1.5 * 1024 * 1024) return file;
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bmp.width * scale);
      canvas.height = Math.round(bmp.height * scale);
      canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
      const out = await new Promise(r => canvas.toBlob(r, 'image/webp', 0.86));
      return out && out.size < file.size ? out : file;
    } catch {
      return file;
    }
  }

  function thumbOf(p, cls = 'thumb') {
    const el = h('div', { class: cls, role: 'img', 'aria-label': p.label || p.name || '' });
    if (p.sprite) { el.style.backgroundImage = 'url("/assets/bowls-sheet.webp")'; el.style.backgroundPosition = SPRITE[p.sprite.row][p.sprite.col]; }
    else if (p.image) { el.classList.add('photo'); el.style.backgroundImage = `url("${p.image}")`; }
    else { el.textContent = p.emoji || '🥣'; }
    return el;
  }

  // ---------- charts ----------
  function niceMax(v) {
    if (v <= 0) return 100;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
    return 10 * p;
  }
  function barChart(rows, { value, label, tip, every = 1 }) {
    const W = 720, H = 240, L = 54, R = 8, T = 12, B = 28;
    const max = niceMax(Math.max(...rows.map(value), 0));
    const wrap = h('div', { class: 'chart' });
    const ns = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(ns, 'svg');
    s.setAttribute('viewBox', `0 0 ${W} ${H}`);
    s.setAttribute('role', 'img');
    const el = (n, a) => { const e = document.createElementNS(ns, n); for (const k in a) e.setAttribute(k, a[k]); return e; };
    const y = v => T + (H - T - B) * (1 - v / max);
    for (let i = 0; i <= 4; i++) {
      const v = (max / 4) * i;
      s.append(el('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'grid-line' }));
      const t = el('text', { x: L - 8, y: y(v) + 4, 'text-anchor': 'end', class: 'axis-label' });
      t.textContent = v >= 100000 ? `${Math.round(v / 100000)}k` : `${Math.round(v / 100)}`;
      s.append(t);
    }
    const band = (W - L - R) / rows.length;
    const bw = Math.max(4, Math.min(28, band - 6));
    const tipEl = h('div', { class: 'tip', hidden: true });
    rows.forEach((r, i) => {
      const x = L + band * i + (band - bw) / 2;
      const v = value(r);
      const top = y(v);
      const hgt = Math.max(0, H - B - top);
      const g = el('g', {});
      const hit = el('rect', { x: L + band * i, y: T, width: band, height: H - T - B, class: 'hit' });
      const r2 = Math.min(4, bw / 2, hgt);
      const bar = el('path', {
        class: `bar${v ? '' : ' dim'}`,
        d: hgt > 0
          ? `M${x},${H - B} V${top + r2} Q${x},${top} ${x + r2},${top} H${x + bw - r2} Q${x + bw},${top} ${x + bw},${top + r2} V${H - B} Z`
          : `M${x},${H - B - 1} h${bw} v1 h-${bw} Z`
      });
      const show = () => {
        tipEl.textContent = '';
        tipEl.append(h('b', {}, tip(r).title), tip(r).sub);
        tipEl.hidden = false;
        const box = s.getBoundingClientRect();
        tipEl.style.left = `${((x + bw / 2) / W) * box.width}px`;
        tipEl.style.top = `${(top / H) * box.height}px`;
        bar.classList.add('on');
      };
      const hide = () => { tipEl.hidden = true; bar.classList.remove('on'); };
      hit.addEventListener('mouseenter', show); hit.addEventListener('mouseleave', hide);
      hit.addEventListener('touchstart', show, { passive: true });
      g.append(hit, bar);
      s.append(g);
      if (i % every === 0 || i === rows.length - 1) {
        const t = el('text', { x: x + bw / 2, y: H - 8, 'text-anchor': 'middle', class: 'axis-label' });
        t.textContent = label(r);
        s.append(t);
      }
    });
    wrap.append(s, tipEl);
    return wrap;
  }
  function hbars(rows, { cls = () => '' } = {}) {
    const max = Math.max(1, ...rows.map(r => r.value));
    return h('div', { class: 'hbars' }, rows.map(r => h('div', { class: 'hbar' },
      h('span', { class: 'nm' }, r.name), h('span', { class: 'vl' }, r.display),
      h('div', { class: 'track' }, h('div', { class: `fill ${cls(r)}`, style: `width:${(r.value / max) * 100}%` })))));
  }

  // ---------- views ----------
  async function viewResumen() {
    const s = await api('/api/admin/stats');
    app.currency = s.currency || app.currency;
    updatePending(s.orders.by_status.pendiente);
    const kpi = (label, val, sub, cls = '') => h('div', { class: `card kpi ${cls}` }, h('span', { class: 'lbl' }, label), h('span', { class: 'val' }, val), sub ? h('span', { class: 'sub' }, sub) : null);
    const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;

    const chartBox = h('div');
    let mode = 'daily';
    const monthName = new Intl.DateTimeFormat('es-PE', { month: 'short', timeZone: 'UTC' });
    const drawChart = () => {
      chartBox.textContent = '';
      if (mode === 'daily') {
        chartBox.append(barChart(s.daily, {
          value: r => r.cents, every: 5,
          label: r => dFmt.format(new Date(`${r.date}T12:00:00`)),
          tip: r => ({ title: money(r.cents), sub: `${dFmt.format(new Date(`${r.date}T12:00:00`))} · ${plural(r.orders, 'pedido', 'pedidos')}` })
        }));
      } else {
        chartBox.append(barChart(s.monthly, {
          value: r => r.cents,
          label: r => monthName.format(new Date(`${r.month}-15T12:00:00Z`)),
          tip: r => ({ title: money(r.cents), sub: `${monthName.format(new Date(`${r.month}-15T12:00:00Z`))} ${r.month.slice(0, 4)} · ${plural(r.orders, 'pedido', 'pedidos')}` })
        }));
      }
    };
    const modeTabs = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Periodo del gráfico' },
      [['daily', '30 días'], ['monthly', '12 meses']].map(([k, l]) => h('button', {
        type: 'button', class: 'tab', 'aria-pressed': String(k === mode),
        onclick: ev => { mode = k; $$('.tab', modeTabs).forEach(b => b.setAttribute('aria-pressed', String(b === ev.currentTarget))); drawChart(); }
      }, l)));
    drawChart();

    const statusRows = STATUSES.map(st => ({ name: STATUS_LABEL[st], value: s.orders.by_status[st] || 0, display: String(s.orders.by_status[st] || 0), st }));
    const top = s.top.length
      ? hbars(s.top.map(t => ({ name: `${t.emoji} ${t.name}`, value: t.qty, display: `${t.qty} u · ${money(t.cents)}` })))
      : h('p', { class: 'muted' }, 'Aún no hay ventas registradas.');

    const recent = s.recent.length
      ? h('ul', { class: 'list' }, s.recent.map(o => h('li', {},
        h('a', { href: `#pedidos/${o.id}` }, h('div', { class: 'cell-main' }, o.customer_name), h('div', { class: 'cell-sub' }, `${o.code} · ${fmtDate(o.created_at)}`)),
        h('div', { style: 'text-align:right' }, h('div', { class: 'cell-main' }, money(o.total_cents)), statusPill(o.status)))))
      : h('p', { class: 'muted' }, 'Los pedidos de la tienda aparecerán aquí.');

    const low = s.low_stock.length
      ? h('ul', { class: 'list' }, s.low_stock.map(p => h('li', {}, h('a', { href: `#productos/${p.id}` }, h('span', { class: 'cell-main' }, p.label)),
        h('span', { class: p.stock === 0 ? 'stock-out' : 'stock-low' }, p.stock === 0 ? 'Agotado' : `${p.stock} en stock`))))
      : h('p', { class: 'muted' }, 'Todo el catálogo tiene más de 5 unidades.');

    setView(
      pageHead('Resumen', `Ventas sin pedidos cancelados · zona horaria ${s.timezone}`, h('a', { class: 'btn', href: '#pedidos' }, 'Ver pedidos')),
      h('div', { class: 'grid g-kpi' },
        kpi('Ventas de hoy', money(s.revenue.today), plural(s.orders.period.today, 'pedido', 'pedidos'), 'accent'),
        kpi('Últimos 7 días', money(s.revenue.week), plural(s.orders.period.week, 'pedido', 'pedidos')),
        kpi('Este mes', money(s.revenue.month), plural(s.orders.period.month, 'pedido', 'pedidos')),
        kpi('Ticket promedio del mes', money(s.average_cents), 'Por pedido')),
      h('div', { class: 'grid g-kpi mt' },
        kpi('Pedidos recibidos', String(s.orders.total), `Ventas totales ${money(s.revenue.all)}`),
        kpi('Pendientes', String(s.orders.by_status.pendiente), 'Por confirmar'),
        kpi('Confirmados', String(s.orders.by_status.confirmado + s.orders.by_status.preparando + s.orders.by_status.enviado), 'Incluye preparando y enviados'),
        kpi('Entregados', String(s.orders.by_status.entregado), `${s.orders.by_status.cancelado} cancelados`),
        kpi('Clientes registrados', String(s.customers), 'Con al menos un pedido')),
      h('div', { class: 'grid g-2 mt' },
        h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Ventas'), modeTabs), chartBox),
        h('div', { class: 'card' }, h('h2', {}, 'Pedidos por estado'), h('div', { class: 'status-bars' }, hbars(statusRows, { cls: r => `s-${r.st}` })))),
      h('div', { class: 'grid g-2e mt' },
        h('div', { class: 'card' }, h('h2', {}, 'Productos más vendidos'), top),
        h('div', { class: 'card' }, h('h2', {}, 'Últimos pedidos'), recent)),
      h('div', { class: 'card mt' }, h('h2', {}, 'Stock bajo'), low)
    );
  }

  // ----- orders -----
  async function viewPedidos(params) {
    const status = params.get('estado') || '';
    const q = params.get('q') || '';
    const page = Number(params.get('p')) || 1;
    const qs = new URLSearchParams();
    if (status) qs.set('status', status);
    if (q) qs.set('q', q);
    qs.set('page', page);
    const [data, stats] = await Promise.all([api(`/api/admin/orders?${qs}`), api('/api/admin/stats')]);
    updatePending(stats.orders.by_status.pendiente);
    const go = (patch) => {
      const next = new URLSearchParams({ estado: status, q, p: '1', ...patch });
      for (const [k, v] of [...next]) if (!v || (k === 'p' && v === '1')) next.delete(k);
      location.hash = `#pedidos${next.toString() ? '?' + next : ''}`;
    };
    const tabs = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Filtrar por estado' },
      [['', 'Todos', stats.orders.total], ...STATUSES.map(s => [s, STATUS_LABEL[s], stats.orders.by_status[s]])].map(([k, l, n]) =>
        h('button', { type: 'button', class: 'tab', 'aria-pressed': String(k === status), onclick: () => go({ estado: k }) }, l, h('span', { class: 'n' }, n))));
    const search = h('input', { class: 'input', type: 'search', placeholder: 'Código, cliente o teléfono', value: q, 'aria-label': 'Buscar pedidos' });
    let t = 0;
    search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => go({ q: search.value.trim() }), 350); });

    const rows = data.orders.map(o => h('tr', { class: 'link', tabindex: '0', onclick: () => { location.hash = `#pedidos/${o.id}`; }, onkeydown: e => { if (e.key === 'Enter') location.hash = `#pedidos/${o.id}`; } },
      h('td', {}, h('span', { class: 'code' }, o.code)),
      h('td', { class: 'nowrap' }, fmtDate(o.created_at)),
      h('td', {}, h('div', { class: 'cell-main' }, o.customer_name), h('div', { class: 'cell-sub' }, phoneFmt(o.phone))),
      h('td', {}, o.delivery === 'delivery' ? 'Delivery' : 'Recojo'),
      h('td', { class: 'num' }, o.units || 0),
      h('td', { class: 'num' }, money(o.total_cents)),
      h('td', {}, statusPill(o.status))));

    setView(
      pageHead('Pedidos', `${data.total} ${data.total === 1 ? 'pedido' : 'pedidos'}${status ? ' ' + STATUS_LABEL[status].toLowerCase() + 's' : ''}`),
      h('div', { class: 'toolbar' }, tabs, h('label', { class: 'search' }, I.search(), search)),
      data.orders.length
        ? h('div', { class: 'table-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Código', 'Fecha y hora', 'Cliente', 'Entrega'].map(t => h('th', {}, t)), h('th', { class: 'num' }, 'Unid.'), h('th', { class: 'num' }, 'Total'), h('th', {}, 'Estado'))),
          h('tbody', {}, rows)))
        : h('div', { class: 'card empty' }, h('b', {}, q || status ? 'No hay pedidos con estos filtros.' : 'Todavía no hay pedidos.'), q || status ? 'Prueba con otro estado o búsqueda.' : 'Cuando un cliente compre en la tienda, el pedido aparecerá aquí.'),
      data.pages > 1 ? h('div', { class: 'pager' }, `Página ${data.page} de ${data.pages}`,
        h('button', { class: 'btn sm', disabled: data.page <= 1, onclick: () => go({ p: String(data.page - 1) }) }, 'Anterior'),
        h('button', { class: 'btn sm', disabled: data.page >= data.pages, onclick: () => go({ p: String(data.page + 1) }) }, 'Siguiente')) : null
    );
    if (q) { search.focus(); search.setSelectionRange(q.length, q.length); }
  }

  async function viewPedido(id) {
    const data = await api(`/api/admin/orders/${id}`);
    const o = data.order;
    const picker = h('div', { class: 'status-picker', role: 'radiogroup', 'aria-label': 'Estado del pedido' },
      STATUSES.map(s => h('label', {}, h('input', { type: 'radio', name: 'status', value: s, checked: s === o.status }), statusPill(s))));
    const note = h('input', { class: 'input', name: 'note', maxlength: '200', placeholder: 'Nota interna (opcional)', 'aria-label': 'Nota' });
    const save = h('button', { type: 'submit', class: 'btn primary' }, 'Guardar estado');
    const errP = h('p', { class: 'err form-err', role: 'alert' });
    const form = h('form', { class: 'stack', onsubmit: async ev => {
      ev.preventDefault();
      const status = (form.querySelector('input[name="status"]:checked') || {}).value;
      if (status === o.status && !note.value) { toast('El pedido ya tiene ese estado.'); return; }
      if (status === 'cancelado' && !(await confirmDialog({ title: '¿Cancelar este pedido?', text: 'Las unidades volverán al stock. Puedes reactivarlo después si hay stock disponible.', confirm: 'Cancelar pedido' }))) return;
      save.disabled = true; errP.textContent = '';
      try {
        await api(`/api/admin/orders/${o.id}`, { method: 'PATCH', body: { status, note: note.value } });
        toast(`Pedido ${STATUS_LABEL[status].toLowerCase()}.`);
        viewPedido(id);
      } catch (e) { errP.textContent = e.message; save.disabled = false; }
    } }, picker, note, errP, h('div', { class: 'btn-row' }, save));

    const items = h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Producto'), h('th', { class: 'num' }, 'Cant.'), h('th', { class: 'num' }, 'Precio'), h('th', { class: 'num' }, 'Subtotal'))),
      h('tbody', {}, o.items.map(i => h('tr', {}, h('td', {}, `${i.emoji} ${i.name}`), h('td', { class: 'num' }, i.qty), h('td', { class: 'num' }, money(i.unit_price_cents)), h('td', { class: 'num' }, money(i.qty * i.unit_price_cents)))))));
    const totals = h('dl', { class: 'totals' },
      h('dt', {}, 'Subtotal'), h('dd', {}, money(o.subtotal_cents)),
      o.delivery === 'delivery' ? [h('dt', {}, 'Delivery'), h('dd', {}, o.delivery_cents ? money(o.delivery_cents) : 'Sin costo')] : null,
      h('dt', { class: 'grand' }, 'Total'), h('dd', { class: 'grand' }, money(o.total_cents)));

    const events = h('ol', { class: 'events' }, o.events.map(e => h('li', {}, statusPill(e.status),
      h('span', { class: 'muted' }, e.admin_name || e.admin_email ? `por ${e.admin_name || e.admin_email}` : 'por el cliente'),
      h('time', { datetime: e.created_at }, fmtDate(e.created_at)), e.note ? h('p', { class: 'note' }, e.note) : null)));

    setView(
      pageHead(o.code, `Recibido el ${fmtDate(o.created_at)}`, [statusPill(o.status)], { href: '#pedidos', label: 'Pedidos' }),
      h('div', { class: 'grid g-2' },
        h('div', { class: 'stack' },
          h('div', { class: 'card' }, h('h2', {}, 'Cambiar estado'), form),
          h('div', { class: 'card' }, h('h2', {}, 'Productos'), items, totals),
          h('div', { class: 'card' }, h('h2', {}, 'Historial'), events)),
        h('div', { class: 'stack' },
          h('div', { class: 'card' }, h('h2', {}, 'Cliente'),
            h('dl', { class: 'dl' },
              h('dt', {}, 'Nombre'), h('dd', {}, o.customer_id ? h('a', { href: `#clientes/${o.customer_id}` }, o.customer_name) : o.customer_name),
              h('dt', {}, 'Teléfono'), h('dd', {}, phoneFmt(o.phone)),
              h('dt', {}, 'Entrega'), h('dd', {}, o.delivery === 'delivery' ? 'Delivery' : 'Recojo en tienda'),
              o.delivery === 'delivery' ? [h('dt', {}, 'Dirección'), h('dd', {}, o.address)] : null,
              h('dt', {}, 'Pago'), h('dd', {}, PAYMENT[o.payment] || o.payment),
              o.notes ? [h('dt', {}, 'Notas'), h('dd', {}, o.notes)] : null),
            h('div', { class: 'btn-row mt' }, h('a', { class: 'btn wa', href: data.customer_whatsapp_url, target: '_blank', rel: 'noopener noreferrer' }, 'Escribir al cliente'))),
          h('div', { class: 'card' }, h('h2', {}, 'Mensaje de WhatsApp del pedido'), h('pre', { class: 'msg' }, data.message))))
    );
  }

  // ----- products -----
  async function viewProductos() {
    const [{ products }, { categories }] = await Promise.all([api('/api/admin/products'), api('/api/admin/categories')]);
    let q = '';
    const tbody = h('tbody');
    const render = () => {
      tbody.textContent = '';
      const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
      const list = products.filter(p => !q || norm(`${p.label} ${p.category} ${p.ingredients}`).includes(norm(q)));
      if (!list.length) { tbody.append(h('tr', {}, h('td', { colspan: '8', class: 'empty' }, 'No hay productos que coincidan.'))); return; }
      for (const p of list) {
        const stock = h('input', { class: 'input stock-input', type: 'number', min: '0', max: '100000', value: p.stock, 'aria-label': `Stock de ${p.label}` });
        stock.addEventListener('change', async () => {
          const val = Number(stock.value);
          if (!Number.isInteger(val) || val < 0) { stock.value = p.stock; toast('El stock debe ser un número entero mayor o igual a 0.', true); return; }
          try { const r = await api(`/api/admin/products/${p.id}`, { method: 'PATCH', body: { stock: val } }); p.stock = r.product.stock; toast(`Stock de ${p.label}: ${p.stock}`); }
          catch (e) { stock.value = p.stock; toast(e.message, true); }
        });
        const toggle = (key, label) => switchEl(p[key], async ev => {
          const val = ev.target.checked;
          try { await api(`/api/admin/products/${p.id}`, { method: 'PATCH', body: { [key]: val } }); p[key] = val; toast(`${p.label}: ${label.toLowerCase()} ${val ? 'sí' : 'no'}`); }
          catch (e) { ev.target.checked = !val; toast(e.message, true); }
        }, `${label}: ${p.label}`, !app.isOwner);
        tbody.append(h('tr', {},
          h('td', {}, h('div', { class: 'prod-cell' }, thumbOf(p), h('div', {}, h('div', { class: 'cell-main' }, p.label), h('div', { class: 'cell-sub' }, p.ingredients || '—')))),
          h('td', {}, p.category || h('span', { class: 'muted' }, 'Sin categoría')),
          h('td', { class: 'num' }, money(p.price_cents)),
          h('td', { class: 'num' }, stock),
          h('td', { class: 'num' }, p.sold || 0),
          h('td', {}, toggle('active', 'Visible')),
          h('td', {}, toggle('featured', 'En portada')),
          h('td', { class: 'nowrap' }, h('div', { class: 'btn-row', style: 'flex-wrap:nowrap' },
            h('a', { class: 'btn sm', href: `#productos/${p.id}` }, I.edit(), app.isOwner ? 'Editar' : 'Ver'),
            app.isOwner ? h('button', { type: 'button', class: 'btn sm danger icon', 'aria-label': `Eliminar ${p.label}`, onclick: async () => {
              if (!(await confirmDialog({ title: `¿Eliminar ${p.label}?`, text: 'Se quitará de la tienda. Los pedidos anteriores conservan su nombre y precio.' }))) return;
              try { await api(`/api/admin/products/${p.id}`, { method: 'DELETE' }); products.splice(products.indexOf(p), 1); render(); toast('Producto eliminado.'); }
              catch (e) { toast(e.message, true); }
            } }, I.trash()) : null))));
      }
    };
    const search = h('input', { class: 'input', type: 'search', placeholder: 'Buscar producto', 'aria-label': 'Buscar producto', oninput: e => { q = e.target.value; render(); } });
    render();
    setView(
      pageHead('Productos', `${products.length} productos · ${products.filter(p => p.active).length} visibles en la tienda · ${categories.length} categorías`,
        app.isOwner ? h('a', { class: 'btn primary', href: '#productos/nuevo' }, I.plus(), 'Nuevo producto') : null),
      h('div', { class: 'toolbar' }, h('label', { class: 'search' }, I.search(), search), h('p', { class: 'muted', style: 'margin:0;font-size:13px' }, 'El stock se guarda al salir del campo.')),
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Producto'), h('th', {}, 'Categoría'), h('th', { class: 'num' }, 'Precio'), h('th', { class: 'num' }, 'Stock'), h('th', { class: 'num' }, 'Vendidos'), h('th', {}, 'Visible'), h('th', {}, 'Portada'), h('th', {}, ''))),
        tbody))
    );
  }

  async function viewProducto(id) {
    const isNew = id === 'nuevo';
    const [{ categories }, list] = await Promise.all([api('/api/admin/categories'), isNew ? Promise.resolve(null) : api('/api/admin/products')]);
    const p = isNew
      ? { name: '', flavor: '', description: '', ingredients: '', tags: [], price_cents: 0, stock: 20, active: true, featured: false, category_id: categories[0] ? categories[0].id : null, image: null, sprite: { col: 0, row: 'big' }, color: '#C8577A', accent: '#FFD3DF', emoji: '🥣', sort: 0 }
      : list.products.find(x => String(x.id) === String(id));
    if (!p) { setView(pageHead('Producto no encontrado', 'Puede que se haya eliminado.', null, { href: '#productos', label: 'Productos' })); return; }
    const ro = !app.isOwner;
    let image = p.image;
    let artMode = p.sprite ? 'sprite' : p.image ? 'photo' : 'none';

    const f = h('form', { class: 'stack', novalidate: true });
    const priceIn = input('price', (p.price_cents / 100).toFixed(2), { inputmode: 'decimal', required: true, disabled: ro });
    const els = {
      name: input('name', p.name, { maxlength: '60', required: true, disabled: ro }),
      flavor: input('flavor', p.flavor, { maxlength: '40', disabled: ro, placeholder: 'Ruby, Mango…' }),
      category_id: select('category_id', [['', 'Sin categoría'], ...categories.map(c => [String(c.id), c.name])], p.category_id ? String(p.category_id) : '', { disabled: ro }),
      price: priceIn,
      stock: input('stock', String(p.stock), { type: 'number', min: '0', max: '100000', required: true, disabled: ro }),
      ingredients: input('ingredients', p.ingredients, { maxlength: '120', disabled: ro, placeholder: 'Frambuesa + Açaí + Plátano' }),
      description: textarea('description', p.description, { maxlength: '600', rows: '4', disabled: ro }),
      tags: input('tags', p.tags.join(', '), { maxlength: '160', disabled: ro, placeholder: 'Vegano, Sin gluten' }),
      emoji: input('emoji', p.emoji, { maxlength: '8', disabled: ro, style: 'max-width:90px' }),
      sort: input('sort', String(p.sort || 0), { type: 'number', min: '0', max: '10000', disabled: ro })
    };
    const color = h('input', { type: 'color', id: 'f_color', name: 'color', value: p.color, disabled: ro, 'aria-label': 'Color principal' });
    const accent = h('input', { type: 'color', id: 'f_accent', name: 'accent', value: p.accent, disabled: ro, 'aria-label': 'Color de acento' });
    const active = h('input', { type: 'checkbox', name: 'active', checked: p.active, disabled: ro });
    const featured = h('input', { type: 'checkbox', name: 'featured', checked: p.featured, disabled: ro });

    // artwork
    let spriteCol = p.sprite ? p.sprite.col : 0;
    let spriteRow = p.sprite ? p.sprite.row : 'big';
    const modeSeg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Imagen del producto' },
      [['sprite', 'Ilustración Berrywell'], ['photo', 'Foto propia'], ['none', 'Solo emoji']].map(([k, l]) => h('label', {},
        h('input', { type: 'radio', name: 'artMode', value: k, checked: artMode === k, disabled: ro, onchange: () => { artMode = k; syncArt(); } }), h('span', {}, l))));
    const spritePick = h('div', { class: 'stack' },
      h('div', { class: 'art-pick' }, [0, 1, 2].map(c => {
        const t = h('div', { class: 'thumb' }); t.style.backgroundImage = 'url("/assets/bowls-sheet.webp")'; t.style.backgroundPosition = SPRITE.big[c];
        return h('label', {}, h('input', { type: 'radio', name: 'spriteCol', value: String(c), checked: c === spriteCol, disabled: ro, onchange: () => { spriteCol = c; preview(); } }), t, SPRITE_NAMES[c]);
      })),
      h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Tamaño del bowl' },
        [['big', 'Bowl grande'], ['small', 'Bowl pequeño']].map(([k, l]) => h('label', {},
          h('input', { type: 'radio', name: 'spriteRow', value: k, checked: spriteRow === k, disabled: ro, onchange: () => { spriteRow = k; preview(); } }), h('span', {}, l)))));
    const photoPrev = h('div', { class: 'preview' });
    const fileIn = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,image/avif', id: 'f_file', disabled: ro, class: 'sr' });
    const upErr = h('p', { class: 'err', 'data-err': 'image' });
    const upBtn = h('label', { class: 'btn', for: 'f_file', tabindex: ro ? null : '0', onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileIn.click(); } } }, 'Subir foto');
    fileIn.addEventListener('change', async () => {
      const file = fileIn.files[0];
      upErr.textContent = '';
      if (!file) return;
      if (file.size > 20 * 1024 * 1024) { upErr.textContent = 'La foto pesa más de 20 MB. Elige una más liviana.'; return; }
      upBtn.textContent = 'Subiendo…';
      try {
        const blob = await shrinkImage(file);
        const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('No se pudo leer el archivo.')); r.readAsDataURL(blob); });
        const out = await api('/api/admin/uploads', { method: 'POST', body: { data } });
        image = out.url; preview(); toast('Foto subida. Guarda el producto para aplicarla.');
      } catch (e) { upErr.textContent = e.message; }
      finally { upBtn.textContent = 'Cambiar foto'; fileIn.value = ''; }
    });
    const photoPick = h('div', { class: 'stack' }, h('div', { class: 'upload' }, photoPrev, upBtn, fileIn),
      h('p', { class: 'hint muted', style: 'margin:0;font-size:12.5px' }, 'JPG, PNG, WebP o AVIF. Las fotos grandes se reducen solas antes de subirlas. Se recomienda una foto cuadrada.'), upErr);

    const pv = h('div', { class: 'preview-card' });
    function preview() {
      pv.textContent = '';
      pv.style.background = `color-mix(in srgb, ${color.value} 18%, #fff)`;
      const big = h('div', { class: 'big' });
      if (artMode === 'sprite') { big.style.backgroundImage = 'url("/assets/bowls-sheet.webp")'; big.style.backgroundPosition = SPRITE[spriteRow][spriteCol]; }
      else if (artMode === 'photo' && image) { big.classList.add('photo'); big.style.backgroundImage = `url("${image}")`; }
      else { big.classList.add('none'); big.textContent = els.emoji.value || '🥣'; }
      photoPrev.style.backgroundImage = image ? `url("${image}")` : 'none';
      const priceVal = Number(String(priceIn.value).replace(',', '.'));
      pv.append(big, h('b', {}, `${els.name.value || 'Nombre del producto'} ${els.flavor.value}`.trim()), h('span', { class: 'muted' }, els.ingredients.value || 'Ingredientes'),
        h('span', { style: 'font-weight:800;font-size:18px' }, Number.isFinite(priceVal) ? money(Math.round(priceVal * 100)) : '—'));
    }
    function syncArt() { spritePick.hidden = artMode !== 'sprite'; photoPick.hidden = artMode !== 'photo'; preview(); }
    f.addEventListener('input', preview);

    const errs = formErrors(f);
    const saveBtn = h('button', { type: 'submit', class: 'btn primary' }, isNew ? 'Crear producto' : 'Guardar cambios');
    f.addEventListener('submit', async ev => {
      ev.preventDefault();
      errs.clear();
      if (artMode === 'photo' && !image) { upErr.textContent = 'Sube una foto o elige otra opción de imagen.'; return; }
      const body = {
        name: els.name.value, flavor: els.flavor.value, category_id: els.category_id.value || null, price: els.price.value,
        stock: els.stock.value, ingredients: els.ingredients.value, description: els.description.value,
        tags: els.tags.value.split(',').map(s => s.trim()).filter(Boolean), emoji: els.emoji.value, sort: els.sort.value || 0,
        color: color.value, accent: accent.value, active: active.checked, featured: featured.checked,
        image: artMode === 'photo' ? image : null,
        sprite_col: artMode === 'sprite' ? spriteCol : null, sprite_row: artMode === 'sprite' ? spriteRow : null
      };
      saveBtn.disabled = true;
      try {
        const r = await api(isNew ? '/api/admin/products' : `/api/admin/products/${p.id}`, { method: isNew ? 'POST' : 'PUT', body });
        toast(isNew ? 'Producto creado.' : 'Cambios guardados.');
        if (isNew) location.hash = `#productos/${r.product.id}`; else viewProducto(p.id);
      } catch (e) { errs.show(e); }
      finally { saveBtn.disabled = false; }
    });

    f.append(
      h('div', { class: 'card' }, h('h2', {}, 'Información'), h('div', { class: 'form-grid' },
        field('Nombre', els.name), field('Variedad o sabor', els.flavor, { hint: 'Se muestra junto al nombre, por ejemplo “Ruby”.' }),
        field('Categoría', els.category_id), field('Emoji del pedido', els.emoji, { hint: 'Aparece en el mensaje de WhatsApp.' }),
        field('Ingredientes destacados', els.ingredients, { full: true }),
        field('Descripción', els.description, { full: true }),
        field('Etiquetas', els.tags, { full: true, hint: 'Sepáralas con comas. Máximo 6.' }))),
      h('div', { class: 'card' }, h('h2', {}, 'Precio y stock'), h('div', { class: 'form-grid' },
        field(`Precio (${app.currency})`, els.price), field('Stock disponible', els.stock),
        h('label', { class: 'check' }, active, 'Visible en la tienda'), h('label', { class: 'check' }, featured, 'Mostrar en la portada (slider)'))),
      h('div', { class: 'card' }, h('h2', {}, 'Imagen y colores'), h('div', { class: 'stack' }, modeSeg, spritePick, photoPick,
        h('div', { class: 'form-grid' },
          h('div', { class: 'field' }, h('span', { class: 'label' }, 'Color de fondo'), h('div', { class: 'color-row' }, color, h('span', { class: 'muted' }, 'Fondo del slider y de la ficha')), h('p', { class: 'err', 'data-err': 'color' })),
          h('div', { class: 'field' }, h('span', { class: 'label' }, 'Color del texto destacado'), h('div', { class: 'color-row' }, accent, h('span', { class: 'muted' }, 'Párrafo de la portada')), h('p', { class: 'err', 'data-err': 'accent' })),
          field('Orden en el catálogo', els.sort, { hint: 'Los números menores aparecen primero.' })))),
      h('p', { class: 'err form-err', 'data-err': 'form', role: 'alert' }),
      ro ? h('p', { class: 'muted' }, 'Solo el propietario puede editar productos. Puedes actualizar el stock desde la lista.') :
        h('div', { class: 'btn-row' }, saveBtn, h('a', { class: 'btn', href: '#productos' }, 'Cancelar'))
    );
    syncArt();

    setView(
      pageHead(isNew ? 'Nuevo producto' : p.label, isNew ? 'Completa los datos y guarda para publicarlo.' : `Creado el ${fmtDate(p.created_at)} · ${p.sold || 0} vendidos`, null, { href: '#productos', label: 'Productos' }),
      h('div', { class: 'grid g-2' }, f, h('div', {}, h('div', { class: 'card sticky' }, h('h2', {}, 'Vista previa'), pv)))
    );
    els.name.focus();
  }

  // ----- categories -----
  async function viewCategorias() {
    const { categories } = await api('/api/admin/categories');
    const name = h('input', { class: 'input', name: 'name', maxlength: '40', placeholder: 'Nombre de la categoría', 'aria-label': 'Nombre de la nueva categoría', disabled: !app.isOwner });
    const err = h('p', { class: 'err' });
    const add = h('form', { class: 'btn-row', style: 'align-items:flex-start', onsubmit: async ev => {
      ev.preventDefault(); err.textContent = '';
      try { await api('/api/admin/categories', { method: 'POST', body: { name: name.value, sort: categories.length + 1 } }); toast('Categoría creada.'); viewCategorias(); }
      catch (e) { err.textContent = e.message; name.focus(); }
    } }, h('div', { style: 'flex:1 1 260px;display:grid;gap:6px' }, name, err), h('button', { class: 'btn primary', type: 'submit', disabled: !app.isOwner }, I.plus(), 'Agregar'));

    const rows = categories.map(c => {
      const nm = h('input', { class: 'input', value: c.name, maxlength: '40', 'aria-label': `Nombre de ${c.name}`, disabled: !app.isOwner, style: 'min-width:180px' });
      const sort = h('input', { class: 'input stock-input', type: 'number', min: '0', value: c.sort, 'aria-label': `Orden de ${c.name}`, disabled: !app.isOwner });
      const save = async (patch = {}) => {
        try { await api(`/api/admin/categories/${c.id}`, { method: 'PUT', body: { name: nm.value, sort: sort.value, active: c.active, ...patch } }); Object.assign(c, patch, { name: nm.value.trim(), sort: Number(sort.value) }); toast('Categoría actualizada.'); }
        catch (e) { toast(e.message, true); nm.value = c.name; sort.value = c.sort; }
      };
      nm.addEventListener('change', () => save()); sort.addEventListener('change', () => save());
      return h('tr', {},
        h('td', {}, nm), h('td', { class: 'num' }, c.products), h('td', { class: 'num' }, sort),
        h('td', {}, switchEl(c.active, async ev => { const v = ev.target.checked; await save({ active: v }); }, `Categoría visible: ${c.name}`, !app.isOwner)),
        h('td', {}, app.isOwner ? h('button', { type: 'button', class: 'btn sm danger icon', 'aria-label': `Eliminar ${c.name}`, onclick: async () => {
          if (!(await confirmDialog({ title: `¿Eliminar “${c.name}”?`, text: c.products ? `Sus ${c.products} productos quedarán sin categoría, pero seguirán en la tienda.` : 'La categoría no tiene productos.' }))) return;
          try { await api(`/api/admin/categories/${c.id}`, { method: 'DELETE' }); toast('Categoría eliminada.'); viewCategorias(); } catch (e) { toast(e.message, true); }
        } }, I.trash()) : null));
    });
    setView(
      pageHead('Categorías', 'Organizan los filtros del catálogo. Una categoría oculta esconde sus productos de la tienda.'),
      h('div', { class: 'card' }, h('h2', {}, 'Nueva categoría'), add),
      h('div', { class: 'table-wrap mt' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Nombre'), h('th', { class: 'num' }, 'Productos'), h('th', { class: 'num' }, 'Orden'), h('th', {}, 'Visible'), h('th', {}, ''))),
        h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colspan: '5', class: 'empty' }, 'Aún no hay categorías.')))))
    );
  }

  // ----- customers -----
  async function viewClientes(params) {
    const q = params.get('q') || '';
    const { customers } = await api(`/api/admin/customers${q ? '?q=' + encodeURIComponent(q) : ''}`);
    const search = h('input', { class: 'input', type: 'search', placeholder: 'Nombre o teléfono', value: q, 'aria-label': 'Buscar clientes' });
    let t = 0;
    search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { location.hash = search.value.trim() ? `#clientes?q=${encodeURIComponent(search.value.trim())}` : '#clientes'; }, 350); });
    setView(
      pageHead('Clientes', `${customers.length} ${customers.length === 1 ? 'cliente' : 'clientes'} · se registran al hacer su primer pedido`),
      h('div', { class: 'toolbar' }, h('label', { class: 'search' }, I.search(), search)),
      customers.length ? h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Cliente'), h('th', {}, 'Teléfono'), h('th', { class: 'num' }, 'Pedidos'), h('th', { class: 'num' }, 'Total comprado'), h('th', {}, 'Último pedido'))),
        h('tbody', {}, customers.map(c => h('tr', { class: 'link', tabindex: '0', onclick: () => { location.hash = `#clientes/${c.id}`; }, onkeydown: e => { if (e.key === 'Enter') location.hash = `#clientes/${c.id}`; } },
          h('td', { class: 'cell-main' }, c.name), h('td', { class: 'nowrap' }, phoneFmt(c.phone)), h('td', { class: 'num' }, c.orders),
          h('td', { class: 'num' }, money(c.total_cents)), h('td', { class: 'nowrap' }, fmtDate(c.last_order_at)))))))
        : h('div', { class: 'card empty' }, h('b', {}, q ? 'Ningún cliente coincide con la búsqueda.' : 'Todavía no hay clientes.'), q ? '' : 'Cada persona que hace un pedido se registra aquí con su nombre y teléfono.')
    );
    if (q) { search.focus(); search.setSelectionRange(q.length, q.length); }
  }

  async function viewCliente(id) {
    const d = await api(`/api/admin/customers/${id}`);
    const c = d.customer;
    setView(
      pageHead(c.name, `Cliente desde ${fmtDate(c.created_at)}`, h('a', { class: 'btn wa', href: d.whatsapp_url, target: '_blank', rel: 'noopener noreferrer' }, 'Escribir por WhatsApp'), { href: '#clientes', label: 'Clientes' }),
      h('div', { class: 'grid g-kpi' },
        h('div', { class: 'card kpi accent' }, h('span', { class: 'lbl' }, 'Total comprado'), h('span', { class: 'val' }, money(d.total_cents)), h('span', { class: 'sub' }, 'Sin pedidos cancelados')),
        h('div', { class: 'card kpi' }, h('span', { class: 'lbl' }, 'Pedidos'), h('span', { class: 'val' }, String(d.orders.length))),
        h('div', { class: 'card kpi' }, h('span', { class: 'lbl' }, 'Teléfono'), h('span', { class: 'val', style: 'font-size:22px' }, phoneFmt(c.phone))),
        h('div', { class: 'card kpi' }, h('span', { class: 'lbl' }, 'Su favorito'), h('span', { class: 'val', style: 'font-size:20px' }, d.favorite ? d.favorite.name : '—'), d.favorite ? h('span', { class: 'sub' }, `${d.favorite.qty} unidades`) : null)),
      h('h2', { style: 'margin:28px 0 12px;font-size:16px' }, 'Historial de pedidos'),
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Código'), h('th', {}, 'Fecha y hora'), h('th', { class: 'num' }, 'Unid.'), h('th', { class: 'num' }, 'Total'), h('th', {}, 'Estado'))),
        h('tbody', {}, d.orders.map(o => h('tr', { class: 'link', tabindex: '0', onclick: () => { location.hash = `#pedidos/${o.id}`; }, onkeydown: e => { if (e.key === 'Enter') location.hash = `#pedidos/${o.id}`; } },
          h('td', {}, h('span', { class: 'code' }, o.code)), h('td', { class: 'nowrap' }, fmtDate(o.created_at)), h('td', { class: 'num' }, o.units), h('td', { class: 'num' }, money(o.total_cents)), h('td', {}, statusPill(o.status)))))))
    );
  }

  // ----- settings -----
  async function viewConfiguracion() {
    const { settings: s } = await api('/api/admin/settings');
    const ro = !app.isOwner;
    const f = h('form', { class: 'stack', novalidate: true });
    const els = {
      store_name: input('store_name', s.store_name, { maxlength: '40', required: true, disabled: ro }),
      tagline: input('tagline', s.tagline, { maxlength: '80', disabled: ro }),
      hero_text: textarea('hero_text', s.hero_text, { maxlength: '220', rows: '3', disabled: ro }),
      about: textarea('about', s.about, { maxlength: '800', rows: '5', disabled: ro }),
      whatsapp: input('whatsapp', s.whatsapp, { inputmode: 'tel', maxlength: '24', required: true, disabled: ro }),
      whatsapp_greeting: textarea('whatsapp_greeting', s.whatsapp_greeting, { maxlength: '300', rows: '3', disabled: ro }),
      order_closing: input('order_closing', s.order_closing, { maxlength: '160', disabled: ro }),
      phone: input('phone', s.phone, { maxlength: '30', disabled: ro }),
      email: input('email', s.email, { type: 'email', maxlength: '160', disabled: ro }),
      address: input('address', s.address, { maxlength: '160', disabled: ro }),
      city: input('city', s.city, { maxlength: '80', disabled: ro }),
      hours: input('hours', s.hours, { maxlength: '120', disabled: ro }),
      maps_url: input('maps_url', s.maps_url, { type: 'url', maxlength: '400', placeholder: 'https://maps.app.goo.gl/…', disabled: ro }),
      instagram: input('instagram', s.instagram, { maxlength: '60', placeholder: 'usuario sin @', disabled: ro }),
      currency: input('currency', s.currency, { maxlength: '4', required: true, disabled: ro, style: 'max-width:100px' }),
      delivery_fee: input('delivery_fee', s.delivery_fee, { inputmode: 'decimal', disabled: ro }),
      timezone: input('timezone', s.timezone, { maxlength: '60', disabled: ro })
    };
    const waLink = h('a', { class: 'btn wa sm', target: '_blank', rel: 'noopener noreferrer' }, 'Probar enlace');
    const waUrl = h('code', { style: 'font-size:12.5px;overflow-wrap:anywhere;color:var(--muted)' });
    const syncWa = () => {
      let d = els.whatsapp.value.replace(/\D/g, '');
      if (d.length === 9 && d.startsWith('9')) d = '51' + d;
      const url = `https://wa.me/${d}?text=${encodeURIComponent(els.whatsapp_greeting.value)}`;
      waLink.href = url; waUrl.textContent = `https://wa.me/${d}`;
    };
    els.whatsapp.addEventListener('input', syncWa); els.whatsapp_greeting.addEventListener('input', syncWa); syncWa();
    const errs = formErrors(f);
    const save = h('button', { type: 'submit', class: 'btn primary' }, 'Guardar configuración');
    f.addEventListener('submit', async ev => {
      ev.preventDefault(); errs.clear(); save.disabled = true;
      const body = Object.fromEntries(Object.entries(els).map(([k, el]) => [k, el.value]));
      try {
        const r = await api('/api/admin/settings', { method: 'PUT', body });
        app.currency = r.settings.currency; $('#brandName').textContent = r.settings.store_name;
        els.whatsapp.value = r.settings.whatsapp; syncWa();
        toast('Configuración guardada. La tienda ya muestra los cambios.');
      } catch (e) { errs.show(e); }
      finally { save.disabled = false; }
    });
    f.append(
      h('div', { class: 'card' }, h('h2', {}, 'Tienda'), h('div', { class: 'form-grid' },
        field('Nombre de la tienda', els.store_name), field('Lema', els.tagline),
        field('Texto de la portada', els.hero_text, { full: true, hint: 'Párrafo bajo el logo en la portada.' }),
        field('Historia', els.about, { full: true }),
        field('Moneda', els.currency, { hint: 'Símbolo que se muestra en precios, por ejemplo S/.' }),
        field(`Costo de delivery (${s.currency})`, els.delivery_fee, { hint: 'Usa 0 si el delivery no tiene costo.' }))),
      h('div', { class: 'card' }, h('h2', {}, 'WhatsApp'), h('div', { class: 'form-grid' },
        field('Número de WhatsApp', els.whatsapp, { hint: 'Con código de país. Un número de 9 dígitos se guarda con +51.' }),
        h('div', { class: 'field' }, h('span', { class: 'label' }, 'Enlace generado'), h('div', { class: 'btn-row' }, waLink, waUrl)),
        field('Mensaje del botón flotante', els.whatsapp_greeting, { full: true }),
        field('Cierre del mensaje de pedido', els.order_closing, { full: true, hint: 'Última línea del pedido que envía el cliente.' }))),
      h('div', { class: 'card' }, h('h2', {}, 'Contacto y ubicación'), h('div', { class: 'form-grid' },
        field('Teléfono visible', els.phone), field('Correo', els.email),
        field('Dirección', els.address), field('Ciudad', els.city),
        field('Horario', els.hours), field('Enlace de Google Maps', els.maps_url),
        field('Instagram', els.instagram), field('Zona horaria', els.timezone, { hint: 'Para los reportes diarios. Ej.: America/Lima.' }))),
      h('p', { class: 'err form-err', 'data-err': 'form', role: 'alert' }),
      ro ? h('p', { class: 'muted' }, 'Solo el propietario puede cambiar la configuración.') : h('div', { class: 'btn-row' }, save)
    );

    // password
    const pf = h('form', { class: 'form-grid', novalidate: true });
    const cur = input('current', '', { type: 'password', autocomplete: 'current-password', maxlength: '200' });
    const nw = input('password', '', { type: 'password', autocomplete: 'new-password', maxlength: '200' });
    const perr = formErrors(pf);
    pf.append(field('Contraseña actual', cur), field('Nueva contraseña', nw, { hint: 'Mínimo 10 caracteres, con letras y números.' }),
      h('p', { class: 'err form-err full', 'data-err': 'form', role: 'alert' }), h('div', { class: 'btn-row full' }, h('button', { class: 'btn dark', type: 'submit' }, 'Cambiar contraseña')));
    pf.addEventListener('submit', async ev => {
      ev.preventDefault(); perr.clear();
      try { await api('/api/admin/password', { method: 'PUT', body: { current: cur.value, password: nw.value } }); cur.value = nw.value = ''; toast('Contraseña actualizada. Se cerraron tus otras sesiones.'); }
      catch (e) { perr.show(e); }
    });

    const nodes = [pageHead('Configuración', 'Datos del negocio, WhatsApp y accesos al panel.'), f,
      h('div', { class: 'card mt' }, h('h2', {}, 'Tu contraseña'), pf)];
    if (app.isOwner) nodes.push(await usersCard());
    setView(...nodes);
  }

  async function usersCard() {
    const { users } = await api('/api/admin/users');
    const card = h('div', { class: 'card mt' }, h('h2', {}, 'Usuarios del panel'),
      h('p', { class: 'muted', style: 'margin:-6px 0 14px;font-size:14px' }, 'Propietario: acceso completo. Personal: pedidos, clientes, resumen y stock; no puede cambiar precios, productos ni configuración.'));
    const tbody = h('tbody', {}, users.map(u => h('tr', {},
      h('td', {}, h('div', { class: 'cell-main' }, u.name || u.email), h('div', { class: 'cell-sub' }, u.email)),
      h('td', {}, select(`role_${u.id}`, [['owner', 'Propietario'], ['staff', 'Personal']], u.role, { disabled: u.id === app.me.id, 'aria-label': `Rol de ${u.email}`, style: 'height:36px;width:auto',
        onchange: async ev => { try { await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: { role: ev.target.value, active: u.active } }); u.role = ev.target.value; toast('Rol actualizado.'); } catch (e) { ev.target.value = u.role; toast(e.message, true); } } })),
      h('td', {}, switchEl(u.active, async ev => {
        const v = ev.target.checked;
        try { await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: { active: v, role: u.role } }); u.active = v; toast(v ? 'Acceso activado.' : 'Acceso desactivado.'); } catch (e) { ev.target.checked = !v; toast(e.message, true); }
      }, `Acceso de ${u.email}`, u.id === app.me.id)),
      h('td', { class: 'nowrap' }, u.last_login_at ? fmtDate(u.last_login_at) : h('span', { class: 'muted' }, 'Nunca')),
      h('td', {}, u.id === app.me.id ? h('span', { class: 'tag star' }, 'Tú') : h('button', { type: 'button', class: 'btn sm danger icon', 'aria-label': `Eliminar ${u.email}`, onclick: async () => {
        if (!(await confirmDialog({ title: `¿Eliminar a ${u.email}?`, text: 'Perderá el acceso al panel de inmediato.' }))) return;
        try { await api(`/api/admin/users/${u.id}`, { method: 'DELETE' }); toast('Usuario eliminado.'); viewConfiguracion(); } catch (e) { toast(e.message, true); }
      } }, I.trash())))));
    const nf = h('form', { class: 'form-grid mt', novalidate: true });
    const ne = input('email', '', { type: 'email', maxlength: '160', placeholder: 'correo@ejemplo.com' });
    const nn = input('name', '', { maxlength: '60' });
    const np = input('password', '', { type: 'password', autocomplete: 'new-password', maxlength: '200', id: 'f_newuserpw' });
    const nr = select('role', [['staff', 'Personal'], ['owner', 'Propietario']], 'staff');
    const nerr = formErrors(nf);
    nf.append(field('Correo', ne), field('Nombre', nn), field('Contraseña inicial', np, { hint: 'Mínimo 10 caracteres, con letras y números.' }), field('Rol', nr),
      h('p', { class: 'err form-err full', 'data-err': 'form', role: 'alert' }), h('div', { class: 'btn-row full' }, h('button', { class: 'btn primary', type: 'submit' }, I.plus(), 'Agregar usuario')));
    nf.addEventListener('submit', async ev => {
      ev.preventDefault(); nerr.clear();
      try { await api('/api/admin/users', { method: 'POST', body: { email: ne.value, name: nn.value, password: np.value, role: nr.value } }); toast('Usuario creado.'); viewConfiguracion(); }
      catch (e) { nerr.show(e); }
    });
    card.append(h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Usuario'), h('th', {}, 'Rol'), h('th', {}, 'Activo'), h('th', {}, 'Último acceso'), h('th', {}, ''))), tbody)),
      h('h3', { style: 'margin:22px 0 0;font-size:15px' }, 'Nuevo usuario'), nf);
    return card;
  }

  // ---------- router ----------
  function updatePending(n) {
    const b = $('#pendingCount');
    b.textContent = n; b.hidden = !n;
    document.title = n ? `(${n}) Panel ${$('#brandName').textContent}` : `Panel ${$('#brandName').textContent}`;
  }

  async function render() {
    const raw = location.hash.replace(/^#/, '') || 'resumen';
    const [pathPart, query = ''] = raw.split('?');
    const [name, id] = pathPart.split('/');
    const params = new URLSearchParams(query);
    $$('#nav a').forEach(a => {
      if (a.dataset.view === name) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    view.setAttribute('aria-busy', 'true');
    try {
      if (name === 'resumen') await viewResumen();
      else if (name === 'pedidos') await (id ? viewPedido(id) : viewPedidos(params));
      else if (name === 'productos') await (id ? viewProducto(id) : viewProductos());
      else if (name === 'categorias') await viewCategorias();
      else if (name === 'clientes') await (id ? viewCliente(id) : viewClientes(params));
      else if (name === 'configuracion') await viewConfiguracion();
      else { location.hash = '#resumen'; return; }
    } catch (e) {
      setView(pageHead('No se pudo cargar', e.message), h('button', { class: 'btn', onclick: render }, 'Reintentar'));
    } finally {
      view.removeAttribute('aria-busy');
    }
    if (!view.contains(document.activeElement) || document.activeElement === document.body) view.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  async function boot() {
    try {
      const me = await api('/api/admin/me');
      app.me = me.admin; app.csrf = me.csrf; app.isOwner = me.admin.role === 'owner';
      app.currency = me.currency || app.currency;
      $('#brandName').textContent = me.store_name;
      $('#who').append(h('b', {}, me.admin.name || 'Administrador'), h('small', {}, `${me.admin.email} · ${app.isOwner ? 'Propietario' : 'Personal'}`));
    } catch { return; }
    $('#logout').addEventListener('click', async () => {
      try { await api('/api/admin/logout', { method: 'POST', body: {} }); } catch { /* ignore */ }
      location.replace('/admin/login');
    });
    window.addEventListener('hashchange', render);
    render();
    // keep the pending badge fresh
    setInterval(() => { if (!document.hidden) api('/api/admin/stats').then(s => updatePending(s.orders.by_status.pendiente)).catch(() => {}); }, 60000);
  }
  boot();
})();
