'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const {
  HttpError, readJson, sendJson, redirect, parseCookies, clientIp, isSecureRequest, createRouter, createLimiter
} = require('./http');
const v = require('./validate');
const auth = require('./auth');
const { transaction, getSettings, ORDER_STATUSES, DEFAULT_SETTINGS } = require('./db');
const { newOrderCode, itemLabel, buildOrderMessage, whatsappUrl } = require('./orders');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json'
};

const CSP = [
  "default-src 'self'", "img-src 'self' data: blob:", "style-src 'self' 'unsafe-inline'", "script-src 'self'",
  "font-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

const IMAGE_SIGNATURES = [
  { ext: 'jpg', test: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'png', test: b => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: 'webp', test: b => b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP' },
  { ext: 'avif', test: b => b.slice(4, 8).toString('latin1') === 'ftyp' && /avi[fs]/.test(b.slice(8, 12).toString('latin1')) }
];
const UPLOAD_RE = /^\/uploads\/[a-z0-9]{24}\.(jpg|png|webp|avif)$/;

function createApp(db, options = {}) {
  const dataDir = options.dataDir;
  const uploadsDir = path.join(dataDir, 'uploads');
  const trustProxy = options.trustProxy ?? process.env.TRUST_PROXY === '1';
  const log = options.log || console.log;
  const router = createRouter();

  const loginLimiter = createLimiter({ windowMs: 15 * 60 * 1000, max: 5 });
  const orderLimiter = createLimiter({ windowMs: 10 * 60 * 1000, max: options.orderLimit ?? 15 });
  const trackLimiter = createLimiter({ windowMs: 60 * 1000, max: 60 });

  // ---------- helpers ----------
  const settings = () => getSettings(db);
  const nowIso = () => new Date().toISOString();

  function parseTags(s) {
    try { const t = JSON.parse(s); return Array.isArray(t) ? t : []; } catch { return []; }
  }

  function productOut(p, { admin = false } = {}) {
    const out = {
      id: p.id, slug: p.slug, name: p.name, flavor: p.flavor, label: itemLabel(p.name, p.flavor),
      description: p.description, ingredients: p.ingredients, tags: parseTags(p.tags),
      price_cents: p.price_cents, stock: p.stock, featured: Boolean(p.featured),
      category_id: p.category_id, category: p.category_name || null, image: p.image || null,
      sprite: p.sprite_col === null || p.sprite_col === undefined ? null : { col: p.sprite_col, row: p.sprite_row || 'big' },
      color: p.color, accent: p.accent, emoji: p.emoji, sort: p.sort
    };
    if (admin) {
      out.active = Boolean(p.active);
      out.created_at = p.created_at;
      out.updated_at = p.updated_at;
      out.sold = p.sold ?? undefined;
    }
    return out;
  }

  function publicSettings(s) {
    const keys = ['store_name', 'tagline', 'hero_text', 'about', 'whatsapp', 'whatsapp_greeting', 'phone', 'email',
      'address', 'city', 'hours', 'maps_url', 'instagram', 'currency', 'delivery_fee_cents'];
    const out = {};
    for (const k of keys) out[k] = s[k];
    out.delivery_fee_cents = Number(s.delivery_fee_cents) || 0;
    out.whatsapp_url = whatsappUrl(s.whatsapp, s.whatsapp_greeting);
    return out;
  }

  function trackingOut(order, items, events) {
    return {
      code: order.code, status: order.status, created_at: order.created_at, updated_at: order.updated_at,
      delivery: order.delivery, customer_first_name: String(order.customer_name).split(' ')[0],
      subtotal_cents: order.subtotal_cents, delivery_cents: order.delivery_cents, total_cents: order.total_cents,
      items: items.map(i => ({ name: i.name, emoji: i.emoji, qty: i.qty, unit_price_cents: i.unit_price_cents })),
      events: events.map(e => ({ status: e.status, created_at: e.created_at }))
    };
  }

  function orderItems(orderId) {
    return db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(orderId);
  }
  function orderEvents(orderId) {
    return db.prepare(`SELECT e.status, e.note, e.created_at, a.name AS admin_name, a.email AS admin_email
      FROM order_events e LEFT JOIN admins a ON a.id = e.admin_id WHERE e.order_id = ? ORDER BY e.id`).all(orderId);
  }

  function uniqueSlug(base, excludeId = 0) {
    let slug = v.slugify(base);
    let n = 1;
    const q = db.prepare('SELECT id FROM products WHERE slug = ? AND id != ?');
    while (q.get(slug, excludeId)) { n += 1; slug = `${v.slugify(base)}-${n}`; }
    return slug;
  }

  function removeUploadIfUnused(url) {
    if (!url || !UPLOAD_RE.test(url)) return;
    const used = db.prepare('SELECT COUNT(*) AS n FROM products WHERE image = ?').get(url).n;
    if (used) return;
    fs.rm(path.join(uploadsDir, path.basename(url)), { force: true }, () => {});
  }

  // ---------- auth middleware ----------
  function sessionFrom(req) {
    const cookies = parseCookies(req.headers.cookie);
    return auth.getSession(db, cookies[auth.SESSION_COOKIE]);
  }

  function requireAdmin(req, { role } = {}) {
    const session = sessionFrom(req);
    if (!session) throw new HttpError(401, 'Tu sesión terminó. Vuelve a iniciar sesión.');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const token = req.headers['x-csrf-token'];
      if (!token || !auth.safeEqual(token, session.csrf)) throw new HttpError(403, 'La solicitud no se pudo verificar. Recarga la página e inténtalo de nuevo.');
    }
    if (role === 'owner' && session.admin.role !== 'owner') {
      throw new HttpError(403, 'Solo el propietario de la tienda puede hacer este cambio.');
    }
    return session;
  }

  // ---------- public API ----------
  router.add('GET', '/api/store', () => {
    const s = settings();
    const categories = db.prepare('SELECT id, name, slug FROM categories WHERE active = 1 ORDER BY sort, name').all();
    const products = db.prepare(`SELECT p.*, c.name AS category_name FROM products p
      LEFT JOIN categories c ON c.id = p.category_id
      WHERE p.active = 1 AND (p.category_id IS NULL OR c.active = 1)
      ORDER BY p.sort, p.id`).all().map(p => productOut(p));
    return { settings: publicSettings(s), categories, products };
  });

  router.add('POST', '/api/orders', async (req) => {
    const ip = clientIp(req, trustProxy);
    const limit = orderLimiter.check(ip);
    if (limit.limited) throw new HttpError(429, `Recibimos muchos pedidos desde tu conexión. Inténtalo en ${Math.ceil(limit.retryAfter / 60)} min o escríbenos por WhatsApp.`);
    const body = await readJson(req, 32 * 1024);
    const name = v.text(body, 'name', { label: 'Nombre', min: 2, max: 80, required: true });
    const phone = v.phone(body, 'phone', { label: 'Teléfono' });
    const delivery = v.oneOf(body, 'delivery', ['delivery', 'recojo'], { label: 'Tipo de entrega', def: 'delivery' });
    const address = delivery === 'delivery'
      ? v.text(body, 'address', { label: 'Dirección de entrega', min: 5, max: 200, required: true })
      : '';
    const payment = v.oneOf(body, 'payment', ['efectivo', 'yape', 'plin', 'tarjeta'], { label: 'Método de pago', def: 'efectivo' });
    const notes = v.text(body, 'notes', { label: 'Notas', max: 300, multiline: true });

    if (!Array.isArray(body.items) || body.items.length === 0) v.fail('items', 'Tu carrito está vacío.');
    if (body.items.length > 30) v.fail('items', 'El pedido tiene demasiados productos distintos.');
    const wanted = new Map();
    for (const raw of body.items) {
      if (!raw || typeof raw !== 'object') v.fail('items', 'Un producto del carrito no es válido.');
      const id = v.integer(raw, 'id', { label: 'Producto', min: 1 });
      const qty = v.integer(raw, 'qty', { label: 'Cantidad', min: 1, max: 50 });
      wanted.set(id, (wanted.get(id) || 0) + qty);
    }
    for (const qty of wanted.values()) if (qty > 50) v.fail('items', 'Para pedidos de más de 50 unidades escríbenos por WhatsApp.');

    const s = settings();
    const deliveryCents = delivery === 'delivery' ? (Number(s.delivery_fee_cents) || 0) : 0;

    const result = transaction(db, () => {
      const getProduct = db.prepare(`SELECT p.* FROM products p LEFT JOIN categories c ON c.id = p.category_id
        WHERE p.id = ? AND p.active = 1 AND (p.category_id IS NULL OR c.active = 1)`);
      const lines = [];
      for (const [id, qty] of wanted) {
        const p = getProduct.get(id);
        if (!p) throw new HttpError(409, 'Uno de los productos de tu carrito ya no está disponible. Revisa el carrito.', { product_id: id });
        if (p.stock < qty) {
          throw new HttpError(409, p.stock === 0
            ? `${itemLabel(p.name, p.flavor)} está agotado por ahora.`
            : `Solo quedan ${p.stock} unidades de ${itemLabel(p.name, p.flavor)}.`, { product_id: id, stock: p.stock });
        }
        lines.push({ p, qty });
      }
      const subtotal = lines.reduce((sum, l) => sum + l.p.price_cents * l.qty, 0);
      const total = subtotal + deliveryCents;
      const ts = nowIso();

      const existing = db.prepare('SELECT id FROM customers WHERE phone = ?').get(phone);
      let customerId;
      if (existing) {
        customerId = existing.id;
        db.prepare('UPDATE customers SET name = ?, updated_at = ? WHERE id = ?').run(name, ts, customerId);
      } else {
        customerId = Number(db.prepare('INSERT INTO customers (name, phone, created_at, updated_at) VALUES (?, ?, ?, ?)')
          .run(name, phone, ts, ts).lastInsertRowid);
      }

      let code = newOrderCode();
      while (db.prepare('SELECT 1 FROM orders WHERE code = ?').get(code)) code = newOrderCode();

      const orderId = Number(db.prepare(`INSERT INTO orders
        (code, customer_id, customer_name, phone, delivery, address, payment, notes, status,
         subtotal_cents, delivery_cents, total_cents, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pendiente', ?, ?, ?, ?, ?)`)
        .run(code, customerId, name, phone, delivery, address, payment, notes, subtotal, deliveryCents, total, ts, ts).lastInsertRowid);

      const addItem = db.prepare(`INSERT INTO order_items (order_id, product_id, name, emoji, unit_price_cents, qty)
        VALUES (?, ?, ?, ?, ?, ?)`);
      const takeStock = db.prepare('UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?');
      for (const { p, qty } of lines) {
        addItem.run(orderId, p.id, itemLabel(p.name, p.flavor), p.emoji, p.price_cents, qty);
        if (takeStock.run(qty, p.id, qty).changes !== 1) throw new HttpError(409, 'El stock cambió mientras hacías el pedido. Inténtalo de nuevo.');
      }
      db.prepare('INSERT INTO order_events (order_id, status, created_at) VALUES (?, ?, ?)').run(orderId, 'pendiente', ts);
      return orderId;
    });

    orderLimiter.hit(ip);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(result);
    const items = orderItems(result);
    const message = buildOrderMessage(order, items, s);
    return {
      status: 201,
      body: {
        order: trackingOut(order, items, orderEvents(result)),
        message,
        whatsapp_url: whatsappUrl(s.whatsapp, message)
      }
    };
  });

  router.add('GET', '/api/orders/:code', (req, params) => {
    const ip = clientIp(req, trustProxy);
    if (trackLimiter.check(ip).limited) throw new HttpError(429, 'Demasiadas consultas seguidas. Espera un minuto.');
    trackLimiter.hit(ip);
    const code = String(params.code).trim().toUpperCase();
    if (!/^BW-[2-9A-HJ-NP-Z]{8}$/.test(code)) throw new HttpError(404, 'No encontramos un pedido con ese código. Revisa que esté completo, por ejemplo BW-7K3M9QXA.');
    const order = db.prepare('SELECT * FROM orders WHERE code = ?').get(code);
    if (!order) throw new HttpError(404, 'No encontramos un pedido con ese código. Revisa que esté completo, por ejemplo BW-7K3M9QXA.');
    return { order: trackingOut(order, orderItems(order.id), orderEvents(order.id)) };
  });

  // ---------- admin: auth ----------
  router.add('POST', '/api/admin/login', async (req, _p, res) => {
    const ip = clientIp(req, trustProxy);
    const body = await readJson(req, 4 * 1024);
    const email = v.text(body, 'email', { label: 'Correo', max: 160, required: true }).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    const key = `${ip}|${email}`;
    const limit = loginLimiter.check(key);
    if (limit.limited) throw new HttpError(429, `Demasiados intentos fallidos. Inténtalo de nuevo en ${Math.ceil(limit.retryAfter / 60)} min.`);
    const admin = db.prepare('SELECT * FROM admins WHERE email = ?').get(email);
    const ok = auth.verifyPassword(password, admin ? admin.password_hash : auth.DUMMY_HASH) && admin && admin.active;
    if (!ok) {
      loginLimiter.hit(key);
      throw new HttpError(401, 'El correo o la contraseña no son correctos.');
    }
    loginLimiter.reset(key);
    const { token, csrf } = auth.createSession(db, admin.id);
    db.prepare('UPDATE admins SET last_login_at = ? WHERE id = ?').run(nowIso(), admin.id);
    res.setHeader('Set-Cookie', auth.sessionCookie(token, isSecureRequest(req, trustProxy)));
    return { admin: { id: admin.id, email: admin.email, name: admin.name, role: admin.role }, csrf };
  });

  router.add('POST', '/api/admin/logout', (req, _p, res) => {
    const cookies = parseCookies(req.headers.cookie);
    auth.destroySession(db, cookies[auth.SESSION_COOKIE]);
    res.setHeader('Set-Cookie', auth.sessionCookie('', isSecureRequest(req, trustProxy), 0));
    return { ok: true };
  });

  router.add('GET', '/api/admin/me', (req) => {
    const s = requireAdmin(req);
    const st = settings();
    return { admin: s.admin, csrf: s.csrf, store_name: st.store_name, currency: st.currency };
  });

  router.add('PUT', '/api/admin/password', async (req) => {
    const s = requireAdmin(req);
    const body = await readJson(req, 4 * 1024);
    const admin = db.prepare('SELECT * FROM admins WHERE id = ?').get(s.admin.id);
    if (!auth.verifyPassword(String(body.current || ''), admin.password_hash)) v.fail('current', 'La contraseña actual no es correcta.');
    const problem = auth.passwordProblem(body.password);
    if (problem) v.fail('password', problem);
    db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(auth.hashPassword(body.password), admin.id);
    db.prepare('DELETE FROM sessions WHERE admin_id = ? AND id != ?').run(admin.id, s.id);
    return { ok: true };
  });

  // ---------- admin: dashboard ----------
  router.add('GET', '/api/admin/stats', (req) => {
    requireAdmin(req);
    const s = settings();
    let tz = s.timezone || 'America/Lima';
    try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }); } catch { tz = 'America/Lima'; }
    const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    const keyOf = d => dayKey.format(d);
    const now = new Date();
    const todayKey = keyOf(now);

    const days = [];
    for (let i = 29; i >= 0; i--) days.push(keyOf(new Date(now.getTime() - i * 86400000)));
    const weekKeys = new Set(days.slice(-7));
    const months = [];
    {
      const [y, m] = todayKey.split('-').map(Number);
      for (let i = 11; i >= 0; i--) {
        const d = new Date(Date.UTC(y, m - 1 - i, 1));
        months.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
      }
    }
    const since = new Date(now.getTime() - 400 * 86400000).toISOString();
    const rows = db.prepare('SELECT total_cents, status, created_at FROM orders WHERE created_at >= ?').all(since);

    const daily = new Map(days.map(k => [k, { date: k, cents: 0, orders: 0 }]));
    const monthly = new Map(months.map(k => [k, { month: k, cents: 0, orders: 0 }]));
    const revenue = { today: 0, week: 0, month: 0 };
    const ordersIn = { today: 0, week: 0, month: 0 };
    const monthKey = todayKey.slice(0, 7);
    for (const r of rows) {
      if (r.status === 'cancelado') continue;
      const k = keyOf(new Date(r.created_at));
      if (daily.has(k)) { const d = daily.get(k); d.cents += r.total_cents; d.orders += 1; }
      const mk = k.slice(0, 7);
      if (monthly.has(mk)) { const m = monthly.get(mk); m.cents += r.total_cents; m.orders += 1; }
      if (k === todayKey) { revenue.today += r.total_cents; ordersIn.today += 1; }
      if (weekKeys.has(k)) { revenue.week += r.total_cents; ordersIn.week += 1; }
      if (mk === monthKey) { revenue.month += r.total_cents; ordersIn.month += 1; }
    }

    const byStatus = Object.fromEntries(ORDER_STATUSES.map(st => [st, 0]));
    for (const r of db.prepare('SELECT status, COUNT(*) AS n FROM orders GROUP BY status').all()) byStatus[r.status] = r.n;
    const totalOrders = Object.values(byStatus).reduce((a, b) => a + b, 0);
    const allRevenue = db.prepare("SELECT COALESCE(SUM(total_cents),0) AS c FROM orders WHERE status != 'cancelado'").get().c;

    const top = db.prepare(`SELECT oi.name, oi.emoji, SUM(oi.qty) AS qty, SUM(oi.qty * oi.unit_price_cents) AS cents
      FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status != 'cancelado'
      GROUP BY oi.name ORDER BY qty DESC, cents DESC LIMIT 5`).all();
    const recent = db.prepare(`SELECT id, code, customer_name, total_cents, status, created_at FROM orders
      ORDER BY created_at DESC LIMIT 6`).all();
    const lowStock = db.prepare(`SELECT id, name, flavor, stock FROM products WHERE active = 1 AND stock <= 5 ORDER BY stock, name`).all()
      .map(p => ({ id: p.id, label: itemLabel(p.name, p.flavor), stock: p.stock }));
    const customers = db.prepare('SELECT COUNT(*) AS n FROM customers').get().n;

    return {
      timezone: tz, currency: s.currency,
      orders: { total: totalOrders, by_status: byStatus, period: ordersIn },
      revenue: { ...revenue, all: allRevenue },
      average_cents: ordersIn.month ? Math.round(revenue.month / ordersIn.month) : 0,
      customers, daily: [...daily.values()], monthly: [...monthly.values()], top, recent, low_stock: lowStock
    };
  });

  // ---------- admin: products ----------
  function readProduct(body, existing) {
    const name = v.text(body, 'name', { label: 'Nombre', min: 2, max: 60, required: true });
    const flavor = v.text(body, 'flavor', { label: 'Variedad', max: 40 });
    const description = v.text(body, 'description', { label: 'Descripción', max: 600, multiline: true });
    const ingredients = v.text(body, 'ingredients', { label: 'Ingredientes', max: 120 });
    const tags = v.stringList(body, 'tags', { label: 'Etiquetas' });
    const price = v.money(body, 'price', { label: 'Precio', max: 10000 });
    const stock = v.integer(body, 'stock', { label: 'Stock', min: 0, max: 100000 });
    const active = v.bool(body, 'active', true);
    const featured = v.bool(body, 'featured', false);
    let categoryId = body.category_id === '' || body.category_id === null || body.category_id === undefined
      ? null : v.integer(body, 'category_id', { label: 'Categoría', min: 1 });
    if (categoryId && !db.prepare('SELECT id FROM categories WHERE id = ?').get(categoryId)) v.fail('category_id', 'La categoría elegida no existe.');
    let image = body.image === undefined ? (existing ? existing.image : null) : body.image;
    if (image === '' || image === null) image = null;
    else if (typeof image !== 'string' || !UPLOAD_RE.test(image)) v.fail('image', 'La foto no es válida. Súbela de nuevo.');
    let spriteCol = body.sprite_col === '' || body.sprite_col === null || body.sprite_col === undefined
      ? null : v.integer(body, 'sprite_col', { label: 'Ilustración', min: 0, max: 2 });
    const spriteRow = spriteCol === null ? null : v.oneOf(body, 'sprite_row', ['big', 'small'], { label: 'Tamaño de ilustración', def: 'big' });
    const color = v.hexColor(body, 'color', { label: 'Color', def: existing ? existing.color : '#C8577A' });
    const accent = v.hexColor(body, 'accent', { label: 'Color de acento', def: existing ? existing.accent : '#FFD3DF' });
    const emoji = v.text(body, 'emoji', { label: 'Emoji', max: 8 }) || '🥣';
    const sort = v.integer(body, 'sort', { label: 'Orden', min: 0, max: 10000, required: false, def: existing ? existing.sort : 0 });
    return { name, flavor, description, ingredients, tags, price, stock, active, featured, categoryId, image, spriteCol, spriteRow, color, accent, emoji, sort };
  }

  const productQuery = `SELECT p.*, c.name AS category_name,
      (SELECT COALESCE(SUM(oi.qty),0) FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE oi.product_id = p.id AND o.status != 'cancelado') AS sold
    FROM products p LEFT JOIN categories c ON c.id = p.category_id`;

  router.add('GET', '/api/admin/products', (req) => {
    requireAdmin(req);
    return { products: db.prepare(`${productQuery} ORDER BY p.sort, p.id`).all().map(p => productOut(p, { admin: true })) };
  });

  router.add('POST', '/api/admin/products', async (req) => {
    requireAdmin(req, { role: 'owner' });
    const d = readProduct(await readJson(req, 16 * 1024));
    const ts = nowIso();
    const id = db.prepare(`INSERT INTO products (slug, name, flavor, description, ingredients, tags, price_cents, stock, active,
      featured, category_id, image, sprite_col, sprite_row, color, accent, emoji, sort, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(uniqueSlug(`${d.name} ${d.flavor}`), d.name, d.flavor, d.description, d.ingredients, JSON.stringify(d.tags), d.price, d.stock,
        d.active ? 1 : 0, d.featured ? 1 : 0, d.categoryId, d.image, d.spriteCol, d.spriteRow, d.color, d.accent, d.emoji, d.sort, ts, ts).lastInsertRowid;
    return { status: 201, body: { product: productOut(db.prepare(`${productQuery} WHERE p.id = ?`).get(id), { admin: true }) } };
  });

  function findProduct(id) {
    const p = db.prepare('SELECT * FROM products WHERE id = ?').get(Number(id) || 0);
    if (!p) throw new HttpError(404, 'Ese producto ya no existe.');
    return p;
  }

  router.add('PUT', '/api/admin/products/:id', async (req, params) => {
    requireAdmin(req, { role: 'owner' });
    const existing = findProduct(params.id);
    const d = readProduct(await readJson(req, 16 * 1024), existing);
    const slug = (d.name !== existing.name || d.flavor !== existing.flavor) ? uniqueSlug(`${d.name} ${d.flavor}`, existing.id) : existing.slug;
    db.prepare(`UPDATE products SET slug = ?, name = ?, flavor = ?, description = ?, ingredients = ?, tags = ?, price_cents = ?, stock = ?,
      active = ?, featured = ?, category_id = ?, image = ?, sprite_col = ?, sprite_row = ?, color = ?, accent = ?, emoji = ?, sort = ?, updated_at = ?
      WHERE id = ?`)
      .run(slug, d.name, d.flavor, d.description, d.ingredients, JSON.stringify(d.tags), d.price, d.stock, d.active ? 1 : 0,
        d.featured ? 1 : 0, d.categoryId, d.image, d.spriteCol, d.spriteRow, d.color, d.accent, d.emoji, d.sort, nowIso(), existing.id);
    if (existing.image && existing.image !== d.image) removeUploadIfUnused(existing.image);
    return { product: productOut(db.prepare(`${productQuery} WHERE p.id = ?`).get(existing.id), { admin: true }) };
  });

  // Quick changes from the product list: active, featured, stock, price.
  router.add('PATCH', '/api/admin/products/:id', async (req, params) => {
    const session = requireAdmin(req);
    const existing = findProduct(params.id);
    const body = await readJson(req, 4 * 1024);
    const sets = [];
    const vals = [];
    const ownerOnly = ['active', 'featured', 'price'];
    if (session.admin.role !== 'owner' && ownerOnly.some(k => k in body)) throw new HttpError(403, 'Solo el propietario puede cambiar precios o publicar productos.');
    if ('active' in body) { sets.push('active = ?'); vals.push(v.bool(body, 'active') ? 1 : 0); }
    if ('featured' in body) { sets.push('featured = ?'); vals.push(v.bool(body, 'featured') ? 1 : 0); }
    if ('stock' in body) { sets.push('stock = ?'); vals.push(v.integer(body, 'stock', { label: 'Stock', min: 0, max: 100000 })); }
    if ('price' in body) { sets.push('price_cents = ?'); vals.push(v.money(body, 'price', { label: 'Precio', max: 10000 })); }
    if (!sets.length) v.fail('body', 'No hay cambios que guardar.');
    sets.push('updated_at = ?');
    vals.push(nowIso(), existing.id);
    db.prepare(`UPDATE products SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
    return { product: productOut(db.prepare(`${productQuery} WHERE p.id = ?`).get(existing.id), { admin: true }) };
  });

  router.add('DELETE', '/api/admin/products/:id', (req, params) => {
    requireAdmin(req, { role: 'owner' });
    const existing = findProduct(params.id);
    db.prepare('DELETE FROM products WHERE id = ?').run(existing.id);
    removeUploadIfUnused(existing.image);
    return { ok: true };
  });

  router.add('POST', '/api/admin/uploads', async (req) => {
    requireAdmin(req, { role: 'owner' });
    const body = await readJson(req, 8 * 1024 * 1024);
    if (typeof body.data !== 'string') v.fail('data', 'Elige una foto para subir.');
    const b64 = body.data.replace(/^data:[\w/+.-]+;base64,/, '');
    if (!/^[A-Za-z0-9+/=\s]+$/.test(b64)) v.fail('data', 'El archivo no se pudo leer.');
    const buf = Buffer.from(b64, 'base64');
    if (buf.length < 100) v.fail('data', 'El archivo está vacío o dañado.');
    if (buf.length > 5 * 1024 * 1024) v.fail('data', 'La foto pesa más de 5 MB. Redúcela e inténtalo de nuevo.');
    const sig = IMAGE_SIGNATURES.find(s => s.test(buf));
    if (!sig) v.fail('data', 'Formato no admitido. Usa JPG, PNG, WebP o AVIF.');
    const name = `${crypto.randomBytes(12).toString('hex')}.${sig.ext}`;
    fs.writeFileSync(path.join(uploadsDir, name), buf, { mode: 0o644 });
    return { status: 201, body: { url: `/uploads/${name}` } };
  });

  // ---------- admin: categories ----------
  router.add('GET', '/api/admin/categories', (req) => {
    requireAdmin(req);
    return {
      categories: db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS products
        FROM categories c ORDER BY c.sort, c.name`).all().map(c => ({ ...c, active: Boolean(c.active) }))
    };
  });

  function readCategory(body, excludeId = 0) {
    const name = v.text(body, 'name', { label: 'Nombre', min: 2, max: 40, required: true });
    const sort = v.integer(body, 'sort', { label: 'Orden', min: 0, max: 10000, required: false, def: 0 });
    const active = v.bool(body, 'active', true);
    const dup = db.prepare('SELECT id FROM categories WHERE (lower(name) = lower(?) OR slug = ?) AND id != ?').get(name, v.slugify(name), excludeId);
    if (dup) v.fail('name', 'Ya existe una categoría con ese nombre.');
    return { name, slug: v.slugify(name), sort, active };
  }

  router.add('POST', '/api/admin/categories', async (req) => {
    requireAdmin(req, { role: 'owner' });
    const c = readCategory(await readJson(req));
    const id = db.prepare('INSERT INTO categories (name, slug, sort, active) VALUES (?, ?, ?, ?)').run(c.name, c.slug, c.sort, c.active ? 1 : 0).lastInsertRowid;
    return { status: 201, body: { category: { id: Number(id), ...c } } };
  });

  router.add('PUT', '/api/admin/categories/:id', async (req, params) => {
    requireAdmin(req, { role: 'owner' });
    const id = Number(params.id) || 0;
    if (!db.prepare('SELECT id FROM categories WHERE id = ?').get(id)) throw new HttpError(404, 'Esa categoría ya no existe.');
    const c = readCategory(await readJson(req), id);
    db.prepare('UPDATE categories SET name = ?, slug = ?, sort = ?, active = ? WHERE id = ?').run(c.name, c.slug, c.sort, c.active ? 1 : 0, id);
    return { category: { id, ...c } };
  });

  router.add('DELETE', '/api/admin/categories/:id', (req, params) => {
    requireAdmin(req, { role: 'owner' });
    const id = Number(params.id) || 0;
    if (!db.prepare('DELETE FROM categories WHERE id = ?').run(id).changes) throw new HttpError(404, 'Esa categoría ya no existe.');
    return { ok: true };
  });

  // ---------- admin: orders ----------
  router.add('GET', '/api/admin/orders', (req, _p, _res, url) => {
    requireAdmin(req);
    const status = url.searchParams.get('status') || '';
    const q = (url.searchParams.get('q') || '').trim().slice(0, 60);
    const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
    const per = 25;
    const where = [];
    const vals = [];
    if (status) {
      if (!ORDER_STATUSES.includes(status)) v.fail('status', 'Estado no válido.');
      where.push('o.status = ?'); vals.push(status);
    }
    if (q) {
      where.push('(o.code LIKE ? OR o.customer_name LIKE ? OR o.phone LIKE ?)');
      const like = `%${q.replace(/[%_]/g, '')}%`;
      vals.push(like, like, `%${q.replace(/\D/g, '') || '§'}%`);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS n FROM orders o ${w}`).get(...vals).n;
    const orders = db.prepare(`SELECT o.id, o.code, o.customer_id, o.customer_name, o.phone, o.delivery, o.status, o.total_cents, o.created_at,
        (SELECT SUM(qty) FROM order_items WHERE order_id = o.id) AS units
      FROM orders o ${w} ORDER BY o.created_at DESC LIMIT ? OFFSET ?`).all(...vals, per, (page - 1) * per);
    return { orders, total, page, pages: Math.max(1, Math.ceil(total / per)) };
  });

  function findOrder(id) {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(id) || 0);
    if (!o) throw new HttpError(404, 'Ese pedido no existe.');
    return o;
  }

  function adminOrderOut(o) {
    const s = settings();
    const items = orderItems(o.id);
    const message = buildOrderMessage(o, items, s);
    return { order: { ...o, items, events: orderEvents(o.id) }, customer_whatsapp_url: whatsappUrl(o.phone, `Hola ${o.customer_name.split(' ')[0]}, te escribimos de ${s.store_name} sobre tu pedido ${o.code}.`), message };
  }

  router.add('GET', '/api/admin/orders/:id', (req, params) => {
    requireAdmin(req);
    return adminOrderOut(findOrder(params.id));
  });

  router.add('PATCH', '/api/admin/orders/:id', async (req, params) => {
    const session = requireAdmin(req);
    const body = await readJson(req, 4 * 1024);
    const status = v.oneOf(body, 'status', ORDER_STATUSES, { label: 'Estado' });
    const note = v.text(body, 'note', { label: 'Nota', max: 200 });
    const order = findOrder(params.id);
    if (order.status === status) return adminOrderOut(order);
    transaction(db, () => {
      const items = orderItems(order.id).filter(i => i.product_id);
      if (status === 'cancelado') {
        const give = db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?');
        for (const i of items) give.run(i.qty, i.product_id);
      } else if (order.status === 'cancelado') {
        const take = db.prepare('UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?');
        for (const i of items) {
          if (take.run(i.qty, i.product_id, i.qty).changes !== 1) {
            throw new HttpError(409, `No hay stock suficiente de ${i.name} para reactivar este pedido.`);
          }
        }
      }
      const ts = nowIso();
      db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?').run(status, ts, order.id);
      db.prepare('INSERT INTO order_events (order_id, status, note, admin_id, created_at) VALUES (?, ?, ?, ?, ?)').run(order.id, status, note, session.admin.id, ts);
    });
    return adminOrderOut(findOrder(order.id));
  });

  // ---------- admin: customers ----------
  router.add('GET', '/api/admin/customers', (req, _p, _res, url) => {
    requireAdmin(req);
    const q = (url.searchParams.get('q') || '').trim().slice(0, 60);
    const vals = [];
    let w = '';
    if (q) {
      w = 'WHERE c.name LIKE ? OR c.phone LIKE ?';
      vals.push(`%${q.replace(/[%_]/g, '')}%`, `%${q.replace(/\D/g, '') || '§'}%`);
    }
    const customers = db.prepare(`SELECT c.id, c.name, c.phone, c.created_at,
        COUNT(o.id) AS orders,
        COALESCE(SUM(CASE WHEN o.status != 'cancelado' THEN o.total_cents END), 0) AS total_cents,
        MAX(o.created_at) AS last_order_at
      FROM customers c LEFT JOIN orders o ON o.customer_id = c.id ${w}
      GROUP BY c.id ORDER BY last_order_at DESC LIMIT 500`).all(...vals);
    return { customers };
  });

  router.add('GET', '/api/admin/customers/:id', (req, params) => {
    requireAdmin(req);
    const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(params.id) || 0);
    if (!c) throw new HttpError(404, 'Ese cliente no existe.');
    const orders = db.prepare(`SELECT o.id, o.code, o.status, o.total_cents, o.created_at,
        (SELECT SUM(qty) FROM order_items WHERE order_id = o.id) AS units
      FROM orders o WHERE o.customer_id = ? ORDER BY o.created_at DESC`).all(c.id);
    const total = orders.filter(o => o.status !== 'cancelado').reduce((a, o) => a + o.total_cents, 0);
    const favorite = db.prepare(`SELECT oi.name, SUM(oi.qty) AS qty FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.customer_id = ? AND o.status != 'cancelado' GROUP BY oi.name ORDER BY qty DESC LIMIT 1`).get(c.id);
    return { customer: c, orders, total_cents: total, favorite: favorite || null, whatsapp_url: whatsappUrl(c.phone, `Hola ${c.name.split(' ')[0]}`) };
  });

  // ---------- admin: settings ----------
  router.add('GET', '/api/admin/settings', (req) => {
    requireAdmin(req);
    const s = settings();
    return { settings: { ...s, delivery_fee: (Number(s.delivery_fee_cents) / 100).toFixed(2) } };
  });

  router.add('PUT', '/api/admin/settings', async (req) => {
    requireAdmin(req, { role: 'owner' });
    const body = await readJson(req, 16 * 1024);
    const out = {
      store_name: v.text(body, 'store_name', { label: 'Nombre de la tienda', min: 2, max: 40, required: true }),
      tagline: v.text(body, 'tagline', { label: 'Lema', max: 80 }),
      hero_text: v.text(body, 'hero_text', { label: 'Texto de portada', max: 220 }),
      about: v.text(body, 'about', { label: 'Historia', max: 800, multiline: true }),
      whatsapp: v.phone(body, 'whatsapp', { label: 'Número de WhatsApp' }),
      whatsapp_greeting: v.text(body, 'whatsapp_greeting', { label: 'Mensaje inicial de WhatsApp', min: 5, max: 300, required: true }),
      order_closing: v.text(body, 'order_closing', { label: 'Cierre del mensaje de pedido', max: 160 }),
      phone: v.text(body, 'phone', { label: 'Teléfono visible', max: 30 }),
      email: v.email(body, 'email', { label: 'Correo de contacto' }),
      address: v.text(body, 'address', { label: 'Dirección', max: 160 }),
      city: v.text(body, 'city', { label: 'Ciudad', max: 80 }),
      hours: v.text(body, 'hours', { label: 'Horario', max: 120 }),
      maps_url: v.text(body, 'maps_url', { label: 'Enlace de Google Maps', max: 400 }),
      instagram: v.text(body, 'instagram', { label: 'Instagram', max: 60 }).replace(/^@/, ''),
      currency: v.text(body, 'currency', { label: 'Moneda', min: 1, max: 4, required: true }),
      delivery_fee_cents: String(v.money(body, 'delivery_fee', { label: 'Costo de delivery', max: 1000, required: false, def: 0 })),
      timezone: v.text(body, 'timezone', { label: 'Zona horaria', max: 60 }) || DEFAULT_SETTINGS.timezone
    };
    if (out.maps_url && !/^https:\/\/[^\s]+$/.test(out.maps_url)) v.fail('maps_url', 'El enlace de Google Maps debe empezar con https://');
    if (out.instagram && !/^[A-Za-z0-9._]{1,30}$/.test(out.instagram)) v.fail('instagram', 'Escribe solo el usuario de Instagram, sin espacios.');
    try { new Intl.DateTimeFormat('en-CA', { timeZone: out.timezone }); } catch { v.fail('timezone', 'La zona horaria no es válida, por ejemplo America/Lima.'); }
    transaction(db, () => {
      const up = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
      for (const [k, val] of Object.entries(out)) up.run(k, val);
    });
    const s = settings();
    return { settings: { ...s, delivery_fee: (Number(s.delivery_fee_cents) / 100).toFixed(2) } };
  });

  // ---------- admin: users ----------
  router.add('GET', '/api/admin/users', (req) => {
    requireAdmin(req, { role: 'owner' });
    return { users: db.prepare('SELECT id, email, name, role, active, created_at, last_login_at FROM admins ORDER BY id').all().map(u => ({ ...u, active: Boolean(u.active) })) };
  });

  router.add('POST', '/api/admin/users', async (req) => {
    requireAdmin(req, { role: 'owner' });
    const body = await readJson(req, 4 * 1024);
    const email = v.email(body, 'email', { label: 'Correo', required: true });
    const name = v.text(body, 'name', { label: 'Nombre', max: 60 });
    const role = v.oneOf(body, 'role', ['owner', 'staff'], { label: 'Rol', def: 'staff' });
    const problem = auth.passwordProblem(body.password);
    if (problem) v.fail('password', problem);
    if (db.prepare('SELECT id FROM admins WHERE email = ?').get(email)) v.fail('email', 'Ya existe un usuario con ese correo.');
    const id = auth.createAdmin(db, { email, name, password: body.password, role });
    return { status: 201, body: { user: { id: Number(id), email, name, role, active: true } } };
  });

  function ownersLeft(excludeId) {
    return db.prepare("SELECT COUNT(*) AS n FROM admins WHERE role = 'owner' AND active = 1 AND id != ?").get(excludeId).n;
  }

  router.add('PATCH', '/api/admin/users/:id', async (req, params) => {
    const session = requireAdmin(req, { role: 'owner' });
    const id = Number(params.id) || 0;
    const user = db.prepare('SELECT * FROM admins WHERE id = ?').get(id);
    if (!user) throw new HttpError(404, 'Ese usuario no existe.');
    const body = await readJson(req, 4 * 1024);
    const active = v.bool(body, 'active', Boolean(user.active));
    const role = v.oneOf(body, 'role', ['owner', 'staff'], { label: 'Rol', def: user.role });
    if (id === session.admin.id && (!active || role !== 'owner')) v.fail('role', 'No puedes quitarte el acceso de propietario a ti mismo.');
    if (user.role === 'owner' && (role !== 'owner' || !active) && ownersLeft(id) === 0) v.fail('role', 'La tienda necesita al menos un propietario activo.');
    let hash = user.password_hash;
    if (body.password) {
      const problem = auth.passwordProblem(body.password);
      if (problem) v.fail('password', problem);
      hash = auth.hashPassword(body.password);
    }
    db.prepare('UPDATE admins SET active = ?, role = ?, password_hash = ? WHERE id = ?').run(active ? 1 : 0, role, hash, id);
    if (!active || body.password) db.prepare('DELETE FROM sessions WHERE admin_id = ?').run(id);
    return { ok: true };
  });

  router.add('DELETE', '/api/admin/users/:id', (req, params) => {
    const session = requireAdmin(req, { role: 'owner' });
    const id = Number(params.id) || 0;
    if (id === session.admin.id) v.fail('id', 'No puedes eliminar tu propio usuario.');
    const user = db.prepare('SELECT * FROM admins WHERE id = ?').get(id);
    if (!user) throw new HttpError(404, 'Ese usuario no existe.');
    if (user.role === 'owner' && ownersLeft(id) === 0) v.fail('id', 'La tienda necesita al menos un propietario activo.');
    db.prepare('DELETE FROM admins WHERE id = ?').run(id);
    return { ok: true };
  });

  // ---------- static files & pages ----------
  function serveFile(req, res, file, { cache = 'no-cache', status = 200 } = {}) {
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) return notFound(req, res);
      const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
      const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
      if (req.headers['if-none-match'] === etag && status === 200) {
        res.writeHead(304, { ETag: etag, 'Cache-Control': cache });
        return res.end();
      }
      res.writeHead(status, { 'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': cache, ETag: etag });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    });
  }

  function notFound(req, res) {
    if (req.url.startsWith('/api/')) return sendJson(res, 404, { error: 'Ruta no encontrada.' });
    serveFile(req, res, path.join(PUBLIC_DIR, '404.html'), { status: 404 });
  }

  const STORE_PAGES = [/^\/$/, /^\/producto\/[a-z0-9-]{1,80}\/?$/, /^\/pedido(\/[A-Za-z0-9-]{1,20})?\/?$/, /^\/carrito\/?$/];

  function handlePage(req, res, pathname) {
    if (STORE_PAGES.some(re => re.test(pathname))) {
      return serveFile(req, res, path.join(PUBLIC_DIR, 'index.html'));
    }
    if (pathname === '/admin/login' || pathname === '/admin/login/') {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      if (sessionFrom(req)) return redirect(res, '/admin');
      return serveFile(req, res, path.join(PUBLIC_DIR, 'admin', 'login.html'));
    }
    if (pathname === '/admin' || pathname === '/admin/' || pathname === '/admin/index.html' || pathname === '/admin/login.html') {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      if (!sessionFrom(req)) return redirect(res, '/admin/login');
      if (pathname !== '/admin') return redirect(res, '/admin');
      return serveFile(req, res, path.join(PUBLIC_DIR, 'admin', 'index.html'));
    }
    if (pathname.startsWith('/uploads/')) {
      const name = path.basename(pathname);
      if (!/^[a-z0-9]{24}\.(jpg|png|webp|avif)$/.test(name)) return notFound(req, res);
      return serveFile(req, res, path.join(uploadsDir, name), { cache: 'public, max-age=31536000, immutable' });
    }
    // Static assets from /public.
    let rel;
    try { rel = decodeURIComponent(pathname); } catch { return notFound(req, res); }
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep) || rel.includes('\0') || path.basename(file).startsWith('.')) return notFound(req, res);
    if (file.endsWith('.html')) return notFound(req, res);
    const longCache = /\/(fonts|assets)\//.test(rel);
    return serveFile(req, res, file, { cache: longCache ? 'public, max-age=604800' : 'no-cache' });
  }

  function securityHeaders(req, res) {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    if (isSecureRequest(req, trustProxy)) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  function sameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    try { return new URL(origin).host === req.headers.host; } catch { return false; }
  }

  return async function handler(req, res) {
    securityHeaders(req, res);
    let url;
    try { url = new URL(req.url, 'http://local'); } catch { return sendJson(res, 400, { error: 'Dirección no válida.' }); }
    const pathname = url.pathname;
    try {
      if (pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) throw new HttpError(403, 'Origen no permitido.');
        const m = router.match(req.method, pathname);
        if (!m) throw new HttpError(404, 'Ruta no encontrada.');
        if (m.methodNotAllowed) throw new HttpError(405, 'Método no permitido.');
        const result = await m.handler(req, m.params, res, url);
        if (res.headersSent) return;
        if (result && result.status && result.body) return sendJson(res, result.status, result.body);
        return sendJson(res, 200, result ?? { ok: true });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Método no permitido.');
      return handlePage(req, res, pathname);
    } catch (err) {
      if (res.headersSent) { res.end(); return; }
      if (err instanceof HttpError) {
        const headers = err.status === 429 ? { 'Retry-After': '60' } : {};
        return sendJson(res, err.status, { error: err.message, ...err.extra }, headers);
      }
      log('Error inesperado:', err);
      return sendJson(res, 500, { error: 'Algo falló en el servidor. Inténtalo de nuevo en unos segundos.' });
    }
  };
}

module.exports = { createApp };
