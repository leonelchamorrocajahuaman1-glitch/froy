'use strict';
const fs = require('node:fs');
const path = require('node:path');

const {
  HttpError, readJson, sendJson, redirect, parseCookies, clientIp, isSecureRequest, createRouter, createLimiter
} = require('./http');
const v = require('./validate');
const auth = require('./auth');
const { getSettings, ORDER_STATUSES, DEFAULT_SETTINGS } = require('./db');
const { newOrderCode, itemLabel, buildOrderMessage, whatsappUrl } = require('./orders');
const { createStorage } = require('./storage');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const VIEWS_DIR = path.join(__dirname, '..', 'views');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json'
};

const CSP = [
  "default-src 'self'", "img-src 'self' data: blob: https://*.public.blob.vercel-storage.com",
  "style-src 'self' 'unsafe-inline'", "script-src 'self'", "font-src 'self'", "connect-src 'self'",
  "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"
].join('; ');

const IMAGE_SIGNATURES = [
  { ext: 'jpg', test: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'png', test: b => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: 'webp', test: b => b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP' },
  { ext: 'avif', test: b => b.slice(4, 8).toString('latin1') === 'ftyp' && /avi[fs]/.test(b.slice(8, 12).toString('latin1')) }
];
const MAX_UPLOAD = 3 * 1024 * 1024;

function createApp(db, options = {}) {
  const dataDir = options.dataDir || null;
  const uploadsDir = dataDir ? path.join(dataDir, 'uploads') : null;
  const trustProxy = options.trustProxy ?? process.env.TRUST_PROXY === '1';
  const log = options.log || console.log;
  const storage = createStorage({ uploadsDir });
  const router = createRouter();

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
      out.sold = p.sold ?? 0;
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

  const orderItems = (orderId, q = db) => q.all('SELECT * FROM order_items WHERE order_id = ? ORDER BY id', orderId);
  const orderEvents = (orderId) => db.all(`SELECT e.status, e.note, e.created_at, a.name AS admin_name, a.email AS admin_email
      FROM order_events e LEFT JOIN admins a ON a.id = e.admin_id WHERE e.order_id = ? ORDER BY e.id`, orderId);

  async function uniqueSlug(base, excludeId = 0) {
    let slug = v.slugify(base);
    let n = 1;
    while (await db.get('SELECT id FROM products WHERE slug = ? AND id != ?', slug, excludeId)) {
      n += 1;
      slug = `${v.slugify(base)}-${n}`;
    }
    return slug;
  }

  async function removeUploadIfUnused(url) {
    if (!url || !storage.isValidUrl(url)) return;
    const used = (await db.get('SELECT COUNT(*) AS n FROM products WHERE image = ?', url)).n;
    if (!used) await storage.remove(url);
  }

  // ---------- auth middleware ----------
  function sessionFrom(req) {
    const cookies = parseCookies(req.headers.cookie);
    return auth.getSession(db, cookies[auth.SESSION_COOKIE]);
  }

  async function requireAdmin(req, { role } = {}) {
    const session = await sessionFrom(req);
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
  router.add('GET', '/api/store', async () => {
    const s = await settings();
    const categories = await db.all('SELECT id, name, slug FROM categories WHERE active = 1 ORDER BY sort, name');
    const products = (await db.all(`SELECT p.*, c.name AS category_name FROM products p
      LEFT JOIN categories c ON c.id = p.category_id
      WHERE p.active = 1 AND (p.category_id IS NULL OR c.active = 1)
      ORDER BY p.sort, p.id`)).map(p => productOut(p));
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
      const id = v.integer(raw, 'id', { label: 'Producto', min: 1, max: 2147483647 });
      const qty = v.integer(raw, 'qty', { label: 'Cantidad', min: 1, max: 50 });
      wanted.set(id, (wanted.get(id) || 0) + qty);
    }
    for (const qty of wanted.values()) if (qty > 50) v.fail('items', 'Para pedidos de más de 50 unidades escríbenos por WhatsApp.');

    const s = await settings();
    const deliveryCents = delivery === 'delivery' ? (Number(s.delivery_fee_cents) || 0) : 0;

    const orderId = await db.tx(async t => {
      const lines = [];
      for (const [id, qty] of wanted) {
        const p = await t.get(`SELECT p.* FROM products p LEFT JOIN categories c ON c.id = p.category_id
          WHERE p.id = ? AND p.active = 1 AND (p.category_id IS NULL OR c.active = 1)`, id);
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

      const existing = await t.get('SELECT id FROM customers WHERE phone = ?', phone);
      let customerId;
      if (existing) {
        customerId = existing.id;
        await t.run('UPDATE customers SET name = ?, updated_at = ? WHERE id = ?', name, ts, customerId);
      } else {
        customerId = (await t.get('INSERT INTO customers (name, phone, created_at, updated_at) VALUES (?, ?, ?, ?) RETURNING id',
          name, phone, ts, ts)).id;
      }

      let code = newOrderCode();
      while (await t.get('SELECT 1 AS x FROM orders WHERE code = ?', code)) code = newOrderCode();

      const id = (await t.get(`INSERT INTO orders
        (code, customer_id, customer_name, phone, delivery, address, payment, notes, status,
         subtotal_cents, delivery_cents, total_cents, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pendiente', ?, ?, ?, ?, ?) RETURNING id`,
      code, customerId, name, phone, delivery, address, payment, notes, subtotal, deliveryCents, total, ts, ts)).id;

      for (const { p, qty } of lines) {
        await t.run(`INSERT INTO order_items (order_id, product_id, name, emoji, unit_price_cents, qty)
          VALUES (?, ?, ?, ?, ?, ?)`, id, p.id, itemLabel(p.name, p.flavor), p.emoji, p.price_cents, qty);
        const r = await t.run('UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?', qty, p.id, qty);
        if (r.changes !== 1) throw new HttpError(409, 'El stock cambió mientras hacías el pedido. Inténtalo de nuevo.');
      }
      await t.run('INSERT INTO order_events (order_id, status, created_at) VALUES (?, ?, ?)', id, 'pendiente', ts);
      return id;
    });

    orderLimiter.hit(ip);
    const order = await db.get('SELECT * FROM orders WHERE id = ?', orderId);
    const items = await orderItems(orderId);
    const message = buildOrderMessage(order, items, s);
    return {
      status: 201,
      body: {
        order: trackingOut(order, items, await orderEvents(orderId)),
        message,
        whatsapp_url: whatsappUrl(s.whatsapp, message)
      }
    };
  });

  router.add('GET', '/api/orders/:code', async (req, params) => {
    const ip = clientIp(req, trustProxy);
    if (trackLimiter.check(ip).limited) throw new HttpError(429, 'Demasiadas consultas seguidas. Espera un minuto.');
    trackLimiter.hit(ip);
    const code = String(params.code).trim().toUpperCase();
    const notFound = 'No encontramos un pedido con ese código. Revisa que esté completo, por ejemplo BW-7K3M9QXA.';
    if (!/^BW-[2-9A-HJ-NP-Z]{8}$/.test(code)) throw new HttpError(404, notFound);
    const order = await db.get('SELECT * FROM orders WHERE code = ?', code);
    if (!order) throw new HttpError(404, notFound);
    return { order: trackingOut(order, await orderItems(order.id), await orderEvents(order.id)) };
  });

  // ---------- admin: auth ----------
  router.add('POST', '/api/admin/login', async (req, _p, res) => {
    const ip = clientIp(req, trustProxy);
    const body = await readJson(req, 4 * 1024);
    const email = v.text(body, 'email', { label: 'Correo', max: 160, required: true }).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    const key = `${ip}|${email}`;
    const wait = await auth.loginBlocked(db, key);
    if (wait) throw new HttpError(429, `Demasiados intentos fallidos. Inténtalo de nuevo en ${Math.ceil(wait / 60)} min.`);
    const admin = await db.get('SELECT * FROM admins WHERE email = ?', email);
    const ok = auth.verifyPassword(password, admin ? admin.password_hash : auth.DUMMY_HASH) && admin && admin.active;
    if (!ok) {
      await auth.loginFailed(db, key);
      throw new HttpError(401, 'El correo o la contraseña no son correctos.');
    }
    await auth.loginSucceeded(db, key);
    const { token, csrf } = await auth.createSession(db, admin.id);
    await db.run('UPDATE admins SET last_login_at = ? WHERE id = ?', nowIso(), admin.id);
    res.setHeader('Set-Cookie', auth.sessionCookie(token, isSecureRequest(req, trustProxy)));
    return { admin: { id: admin.id, email: admin.email, name: admin.name, role: admin.role }, csrf };
  });

  router.add('POST', '/api/admin/logout', async (req, _p, res) => {
    const cookies = parseCookies(req.headers.cookie);
    await auth.destroySession(db, cookies[auth.SESSION_COOKIE]);
    res.setHeader('Set-Cookie', auth.sessionCookie('', isSecureRequest(req, trustProxy), 0));
    return { ok: true };
  });

  router.add('GET', '/api/admin/me', async (req) => {
    const s = await requireAdmin(req);
    const st = await settings();
    return { admin: s.admin, csrf: s.csrf, store_name: st.store_name, currency: st.currency };
  });

  router.add('PUT', '/api/admin/password', async (req) => {
    const s = await requireAdmin(req);
    const body = await readJson(req, 4 * 1024);
    const admin = await db.get('SELECT * FROM admins WHERE id = ?', s.admin.id);
    if (!auth.verifyPassword(String(body.current || ''), admin.password_hash)) v.fail('current', 'La contraseña actual no es correcta.');
    const problem = auth.passwordProblem(body.password);
    if (problem) v.fail('password', problem);
    await db.run('UPDATE admins SET password_hash = ? WHERE id = ?', auth.hashPassword(body.password), admin.id);
    await db.run('DELETE FROM sessions WHERE admin_id = ? AND id != ?', admin.id, s.id);
    return { ok: true };
  });

  // ---------- admin: dashboard ----------
  router.add('GET', '/api/admin/stats', async (req) => {
    await requireAdmin(req);
    const s = await settings();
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
    const rows = await db.all('SELECT total_cents, status, created_at FROM orders WHERE created_at >= ?', since);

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
    for (const r of await db.all('SELECT status, COUNT(*) AS n FROM orders GROUP BY status')) byStatus[r.status] = r.n;
    const totalOrders = Object.values(byStatus).reduce((a, b) => a + b, 0);
    const allRevenue = (await db.get("SELECT COALESCE(SUM(total_cents),0) AS c FROM orders WHERE status != 'cancelado'")).c;

    const top = await db.all(`SELECT oi.name, MAX(oi.emoji) AS emoji, SUM(oi.qty) AS qty, SUM(oi.qty * oi.unit_price_cents) AS cents
      FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status != 'cancelado'
      GROUP BY oi.name ORDER BY qty DESC, cents DESC LIMIT 5`);
    const recent = await db.all(`SELECT id, code, customer_name, total_cents, status, created_at FROM orders
      ORDER BY created_at DESC LIMIT 6`);
    const lowStock = (await db.all('SELECT id, name, flavor, stock FROM products WHERE active = 1 AND stock <= 5 ORDER BY stock, name'))
      .map(p => ({ id: p.id, label: itemLabel(p.name, p.flavor), stock: p.stock }));
    const customers = (await db.get('SELECT COUNT(*) AS n FROM customers')).n;

    return {
      timezone: tz, currency: s.currency,
      orders: { total: totalOrders, by_status: byStatus, period: ordersIn },
      revenue: { ...revenue, all: allRevenue },
      average_cents: ordersIn.month ? Math.round(revenue.month / ordersIn.month) : 0,
      customers, daily: [...daily.values()], monthly: [...monthly.values()], top, recent, low_stock: lowStock
    };
  });

  // ---------- admin: products ----------
  async function readProduct(body, existing) {
    const name = v.text(body, 'name', { label: 'Nombre', min: 2, max: 60, required: true });
    const flavor = v.text(body, 'flavor', { label: 'Variedad', max: 40 });
    const description = v.text(body, 'description', { label: 'Descripción', max: 600, multiline: true });
    const ingredients = v.text(body, 'ingredients', { label: 'Ingredientes', max: 120 });
    const tags = v.stringList(body, 'tags', { label: 'Etiquetas' });
    const price = v.money(body, 'price', { label: 'Precio', max: 10000 });
    const stock = v.integer(body, 'stock', { label: 'Stock', min: 0, max: 100000 });
    const active = v.bool(body, 'active', true);
    const featured = v.bool(body, 'featured', false);
    const categoryId = body.category_id === '' || body.category_id === null || body.category_id === undefined
      ? null : v.integer(body, 'category_id', { label: 'Categoría', min: 1, max: 2147483647 });
    if (categoryId && !(await db.get('SELECT id FROM categories WHERE id = ?', categoryId))) v.fail('category_id', 'La categoría elegida no existe.');
    let image = body.image === undefined ? (existing ? existing.image : null) : body.image;
    if (image === '' || image === null) image = null;
    else if (!storage.isValidUrl(image)) v.fail('image', 'La foto no es válida. Súbela de nuevo.');
    const spriteCol = body.sprite_col === '' || body.sprite_col === null || body.sprite_col === undefined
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
  const productById = async id => productOut(await db.get(`${productQuery} WHERE p.id = ?`, id), { admin: true });

  router.add('GET', '/api/admin/products', async (req) => {
    await requireAdmin(req);
    return { products: (await db.all(`${productQuery} ORDER BY p.sort, p.id`)).map(p => productOut(p, { admin: true })) };
  });

  router.add('POST', '/api/admin/products', async (req) => {
    await requireAdmin(req, { role: 'owner' });
    const d = await readProduct(await readJson(req, 16 * 1024));
    const ts = nowIso();
    const { id } = await db.get(`INSERT INTO products (slug, name, flavor, description, ingredients, tags, price_cents, stock, active,
      featured, category_id, image, sprite_col, sprite_row, color, accent, emoji, sort, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    await uniqueSlug(`${d.name} ${d.flavor}`), d.name, d.flavor, d.description, d.ingredients, JSON.stringify(d.tags), d.price, d.stock,
    d.active ? 1 : 0, d.featured ? 1 : 0, d.categoryId, d.image, d.spriteCol, d.spriteRow, d.color, d.accent, d.emoji, d.sort, ts, ts);
    return { status: 201, body: { product: await productById(id) } };
  });

  async function findProduct(id) {
    const n = Number(id);
    const p = Number.isInteger(n) && n > 0 && n < 2147483648 ? await db.get('SELECT * FROM products WHERE id = ?', n) : null;
    if (!p) throw new HttpError(404, 'Ese producto ya no existe.');
    return p;
  }

  router.add('PUT', '/api/admin/products/:id', async (req, params) => {
    await requireAdmin(req, { role: 'owner' });
    const existing = await findProduct(params.id);
    const d = await readProduct(await readJson(req, 16 * 1024), existing);
    const slug = (d.name !== existing.name || d.flavor !== existing.flavor) ? await uniqueSlug(`${d.name} ${d.flavor}`, existing.id) : existing.slug;
    await db.run(`UPDATE products SET slug = ?, name = ?, flavor = ?, description = ?, ingredients = ?, tags = ?, price_cents = ?, stock = ?,
      active = ?, featured = ?, category_id = ?, image = ?, sprite_col = ?, sprite_row = ?, color = ?, accent = ?, emoji = ?, sort = ?, updated_at = ?
      WHERE id = ?`,
    slug, d.name, d.flavor, d.description, d.ingredients, JSON.stringify(d.tags), d.price, d.stock, d.active ? 1 : 0,
    d.featured ? 1 : 0, d.categoryId, d.image, d.spriteCol, d.spriteRow, d.color, d.accent, d.emoji, d.sort, nowIso(), existing.id);
    if (existing.image && existing.image !== d.image) await removeUploadIfUnused(existing.image);
    return { product: await productById(existing.id) };
  });

  // Quick changes from the product list: active, featured, stock, price.
  router.add('PATCH', '/api/admin/products/:id', async (req, params) => {
    const session = await requireAdmin(req);
    const existing = await findProduct(params.id);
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
    await db.run(`UPDATE products SET ${sets.join(', ')} WHERE id = ?`, ...vals);
    return { product: await productById(existing.id) };
  });

  router.add('DELETE', '/api/admin/products/:id', async (req, params) => {
    await requireAdmin(req, { role: 'owner' });
    const existing = await findProduct(params.id);
    await db.run('DELETE FROM products WHERE id = ?', existing.id);
    await removeUploadIfUnused(existing.image);
    return { ok: true };
  });

  router.add('POST', '/api/admin/uploads', async (req) => {
    await requireAdmin(req, { role: 'owner' });
    const body = await readJson(req, Math.ceil(MAX_UPLOAD * 1.4) + 1024);
    if (typeof body.data !== 'string') v.fail('data', 'Elige una foto para subir.');
    const b64 = body.data.replace(/^data:[\w/+.-]+;base64,/, '');
    if (!/^[A-Za-z0-9+/=\s]+$/.test(b64)) v.fail('data', 'El archivo no se pudo leer.');
    const buf = Buffer.from(b64, 'base64');
    if (buf.length < 100) v.fail('data', 'El archivo está vacío o dañado.');
    if (buf.length > MAX_UPLOAD) v.fail('data', 'La foto pesa más de 3 MB. Redúcela e inténtalo de nuevo.');
    const sig = IMAGE_SIGNATURES.find(s => s.test(buf));
    if (!sig) v.fail('data', 'Formato no admitido. Usa JPG, PNG, WebP o AVIF.');
    const url = await storage.save(buf, sig.ext);
    return { status: 201, body: { url } };
  });

  // ---------- admin: categories ----------
  router.add('GET', '/api/admin/categories', async (req) => {
    await requireAdmin(req);
    return {
      categories: (await db.all(`SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS products
        FROM categories c ORDER BY c.sort, c.name`)).map(c => ({ ...c, active: Boolean(c.active) }))
    };
  });

  async function readCategory(body, excludeId = 0) {
    const name = v.text(body, 'name', { label: 'Nombre', min: 2, max: 40, required: true });
    const sort = v.integer(body, 'sort', { label: 'Orden', min: 0, max: 10000, required: false, def: 0 });
    const active = v.bool(body, 'active', true);
    const dup = await db.get('SELECT id FROM categories WHERE (lower(name) = lower(?) OR slug = ?) AND id != ?', name, v.slugify(name), excludeId);
    if (dup) v.fail('name', 'Ya existe una categoría con ese nombre.');
    return { name, slug: v.slugify(name), sort, active };
  }

  router.add('POST', '/api/admin/categories', async (req) => {
    await requireAdmin(req, { role: 'owner' });
    const c = await readCategory(await readJson(req));
    const { id } = await db.get('INSERT INTO categories (name, slug, sort, active) VALUES (?, ?, ?, ?) RETURNING id', c.name, c.slug, c.sort, c.active ? 1 : 0);
    return { status: 201, body: { category: { id, ...c } } };
  });

  const catId = p => { const n = Number(p); return Number.isInteger(n) && n > 0 && n < 2147483648 ? n : 0; };

  router.add('PUT', '/api/admin/categories/:id', async (req, params) => {
    await requireAdmin(req, { role: 'owner' });
    const id = catId(params.id);
    if (!(await db.get('SELECT id FROM categories WHERE id = ?', id))) throw new HttpError(404, 'Esa categoría ya no existe.');
    const c = await readCategory(await readJson(req), id);
    await db.run('UPDATE categories SET name = ?, slug = ?, sort = ?, active = ? WHERE id = ?', c.name, c.slug, c.sort, c.active ? 1 : 0, id);
    return { category: { id, ...c } };
  });

  router.add('DELETE', '/api/admin/categories/:id', async (req, params) => {
    await requireAdmin(req, { role: 'owner' });
    const r = await db.run('DELETE FROM categories WHERE id = ?', catId(params.id));
    if (!r.changes) throw new HttpError(404, 'Esa categoría ya no existe.');
    return { ok: true };
  });

  // ---------- admin: orders ----------
  router.add('GET', '/api/admin/orders', async (req, _p, _res, url) => {
    await requireAdmin(req);
    const status = url.searchParams.get('status') || '';
    const q = (url.searchParams.get('q') || '').trim().slice(0, 60);
    const page = Math.min(10000, Math.max(1, Number(url.searchParams.get('page')) || 1));
    const per = 25;
    const where = [];
    const vals = [];
    if (status) {
      if (!ORDER_STATUSES.includes(status)) v.fail('status', 'Estado no válido.');
      where.push('o.status = ?'); vals.push(status);
    }
    if (q) {
      where.push('(o.code LIKE ? OR o.customer_name LIKE ? OR o.phone LIKE ?)');
      const like = `%${q.replace(/[%_\\]/g, '')}%`;
      vals.push(like, like, `%${q.replace(/\D/g, '') || '§'}%`);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (await db.get(`SELECT COUNT(*) AS n FROM orders o ${w}`, ...vals)).n;
    const orders = await db.all(`SELECT o.id, o.code, o.customer_id, o.customer_name, o.phone, o.delivery, o.status, o.total_cents, o.created_at,
        (SELECT SUM(qty) FROM order_items WHERE order_id = o.id) AS units
      FROM orders o ${w} ORDER BY o.created_at DESC LIMIT ? OFFSET ?`, ...vals, per, (page - 1) * per);
    return { orders, total, page, pages: Math.max(1, Math.ceil(total / per)) };
  });

  async function findOrder(id) {
    const n = Number(id);
    const o = Number.isInteger(n) && n > 0 && n < 2147483648 ? await db.get('SELECT * FROM orders WHERE id = ?', n) : null;
    if (!o) throw new HttpError(404, 'Ese pedido no existe.');
    return o;
  }

  async function adminOrderOut(o) {
    const s = await settings();
    const items = await orderItems(o.id);
    const message = buildOrderMessage(o, items, s);
    return {
      order: { ...o, items, events: await orderEvents(o.id) },
      customer_whatsapp_url: whatsappUrl(o.phone, `Hola ${o.customer_name.split(' ')[0]}, te escribimos de ${s.store_name} sobre tu pedido ${o.code}.`),
      message
    };
  }

  router.add('GET', '/api/admin/orders/:id', async (req, params) => {
    await requireAdmin(req);
    return adminOrderOut(await findOrder(params.id));
  });

  router.add('PATCH', '/api/admin/orders/:id', async (req, params) => {
    const session = await requireAdmin(req);
    const body = await readJson(req, 4 * 1024);
    const status = v.oneOf(body, 'status', ORDER_STATUSES, { label: 'Estado' });
    const note = v.text(body, 'note', { label: 'Nota', max: 200 });
    const order = await findOrder(params.id);
    if (order.status === status) return adminOrderOut(order);
    await db.tx(async t => {
      const current = await t.get('SELECT status FROM orders WHERE id = ?', order.id);
      const items = (await orderItems(order.id, t)).filter(i => i.product_id);
      if (status === 'cancelado' && current.status !== 'cancelado') {
        for (const i of items) await t.run('UPDATE products SET stock = stock + ? WHERE id = ?', i.qty, i.product_id);
      } else if (current.status === 'cancelado' && status !== 'cancelado') {
        for (const i of items) {
          const r = await t.run('UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?', i.qty, i.product_id, i.qty);
          if (r.changes !== 1) throw new HttpError(409, `No hay stock suficiente de ${i.name} para reactivar este pedido.`);
        }
      }
      const ts = nowIso();
      await t.run('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?', status, ts, order.id);
      await t.run('INSERT INTO order_events (order_id, status, note, admin_id, created_at) VALUES (?, ?, ?, ?, ?)', order.id, status, note, session.admin.id, ts);
    });
    return adminOrderOut(await findOrder(order.id));
  });

  // ---------- admin: customers ----------
  router.add('GET', '/api/admin/customers', async (req, _p, _res, url) => {
    await requireAdmin(req);
    const q = (url.searchParams.get('q') || '').trim().slice(0, 60);
    const vals = [];
    let w = '';
    if (q) {
      w = 'WHERE c.name LIKE ? OR c.phone LIKE ?';
      vals.push(`%${q.replace(/[%_\\]/g, '')}%`, `%${q.replace(/\D/g, '') || '§'}%`);
    }
    const customers = await db.all(`SELECT c.id, c.name, c.phone, c.created_at,
        COUNT(o.id) AS orders,
        COALESCE(SUM(CASE WHEN o.status != 'cancelado' THEN o.total_cents END), 0) AS total_cents,
        MAX(o.created_at) AS last_order_at
      FROM customers c LEFT JOIN orders o ON o.customer_id = c.id ${w}
      GROUP BY c.id, c.name, c.phone, c.created_at ORDER BY last_order_at DESC NULLS LAST LIMIT 500`, ...vals);
    return { customers };
  });

  router.add('GET', '/api/admin/customers/:id', async (req, params) => {
    await requireAdmin(req);
    const n = Number(params.id);
    const c = Number.isInteger(n) && n > 0 && n < 2147483648 ? await db.get('SELECT * FROM customers WHERE id = ?', n) : null;
    if (!c) throw new HttpError(404, 'Ese cliente no existe.');
    const orders = await db.all(`SELECT o.id, o.code, o.status, o.total_cents, o.created_at,
        (SELECT SUM(qty) FROM order_items WHERE order_id = o.id) AS units
      FROM orders o WHERE o.customer_id = ? ORDER BY o.created_at DESC`, c.id);
    const total = orders.filter(o => o.status !== 'cancelado').reduce((a, o) => a + o.total_cents, 0);
    const favorite = await db.get(`SELECT oi.name, SUM(oi.qty) AS qty FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.customer_id = ? AND o.status != 'cancelado' GROUP BY oi.name ORDER BY qty DESC LIMIT 1`, c.id);
    return { customer: c, orders, total_cents: total, favorite: favorite || null, whatsapp_url: whatsappUrl(c.phone, `Hola ${c.name.split(' ')[0]}`) };
  });

  // ---------- admin: settings ----------
  const settingsOut = s => ({ ...s, delivery_fee: (Number(s.delivery_fee_cents) / 100).toFixed(2) });

  router.add('GET', '/api/admin/settings', async (req) => {
    await requireAdmin(req);
    return { settings: settingsOut(await settings()) };
  });

  router.add('PUT', '/api/admin/settings', async (req) => {
    await requireAdmin(req, { role: 'owner' });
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
    await db.tx(async t => {
      for (const [k, val] of Object.entries(out)) {
        await t.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', k, val);
      }
    });
    return { settings: settingsOut(await settings()) };
  });

  // ---------- admin: users ----------
  router.add('GET', '/api/admin/users', async (req) => {
    await requireAdmin(req, { role: 'owner' });
    return { users: (await db.all('SELECT id, email, name, role, active, created_at, last_login_at FROM admins ORDER BY id')).map(u => ({ ...u, active: Boolean(u.active) })) };
  });

  router.add('POST', '/api/admin/users', async (req) => {
    await requireAdmin(req, { role: 'owner' });
    const body = await readJson(req, 4 * 1024);
    const email = v.email(body, 'email', { label: 'Correo', required: true });
    const name = v.text(body, 'name', { label: 'Nombre', max: 60 });
    const role = v.oneOf(body, 'role', ['owner', 'staff'], { label: 'Rol', def: 'staff' });
    const problem = auth.passwordProblem(body.password);
    if (problem) v.fail('password', problem);
    if (await db.get('SELECT id FROM admins WHERE email = ?', email)) v.fail('email', 'Ya existe un usuario con ese correo.');
    const id = await auth.createAdmin(db, { email, name, password: body.password, role });
    return { status: 201, body: { user: { id, email, name, role, active: true } } };
  });

  const ownersLeft = async excludeId => (await db.get("SELECT COUNT(*) AS n FROM admins WHERE role = 'owner' AND active = 1 AND id != ?", excludeId)).n;

  router.add('PATCH', '/api/admin/users/:id', async (req, params) => {
    const session = await requireAdmin(req, { role: 'owner' });
    const id = catId(params.id);
    const user = await db.get('SELECT * FROM admins WHERE id = ?', id);
    if (!user) throw new HttpError(404, 'Ese usuario no existe.');
    const body = await readJson(req, 4 * 1024);
    const active = v.bool(body, 'active', Boolean(user.active));
    const role = v.oneOf(body, 'role', ['owner', 'staff'], { label: 'Rol', def: user.role });
    if (id === session.admin.id && (!active || role !== 'owner')) v.fail('role', 'No puedes quitarte el acceso de propietario a ti mismo.');
    if (user.role === 'owner' && (role !== 'owner' || !active) && (await ownersLeft(id)) === 0) v.fail('role', 'La tienda necesita al menos un propietario activo.');
    let hash = user.password_hash;
    if (body.password) {
      const problem = auth.passwordProblem(body.password);
      if (problem) v.fail('password', problem);
      hash = auth.hashPassword(body.password);
    }
    await db.run('UPDATE admins SET active = ?, role = ?, password_hash = ? WHERE id = ?', active ? 1 : 0, role, hash, id);
    if (!active || body.password) await db.run('DELETE FROM sessions WHERE admin_id = ?', id);
    return { ok: true };
  });

  router.add('DELETE', '/api/admin/users/:id', async (req, params) => {
    const session = await requireAdmin(req, { role: 'owner' });
    const id = catId(params.id);
    if (id === session.admin.id) v.fail('id', 'No puedes eliminar tu propio usuario.');
    const user = await db.get('SELECT * FROM admins WHERE id = ?', id);
    if (!user) throw new HttpError(404, 'Ese usuario no existe.');
    if (user.role === 'owner' && (await ownersLeft(id)) === 0) v.fail('id', 'La tienda necesita al menos un propietario activo.');
    await db.run('DELETE FROM admins WHERE id = ?', id);
    return { ok: true };
  });

  // ---------- static files & pages ----------
  function serveFile(req, res, file, { cache = 'no-cache', status = 200 } = {}) {
    return new Promise(resolve => {
      fs.stat(file, (err, st) => {
        if (err || !st.isFile()) { notFound(req, res).then(resolve); return; }
        const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
        const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
        if (req.headers['if-none-match'] === etag && status === 200) {
          res.writeHead(304, { ETag: etag, 'Cache-Control': cache });
          res.end(); resolve(); return;
        }
        res.writeHead(status, { 'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': cache, ETag: etag });
        if (req.method === 'HEAD') { res.end(); resolve(); return; }
        const stream = fs.createReadStream(file);
        stream.on('end', resolve);
        stream.on('error', () => { res.destroy(); resolve(); });
        stream.pipe(res);
      });
    });
  }

  async function notFound(req, res) {
    if (req.url.startsWith('/api/')) return sendJson(res, 404, { error: 'Ruta no encontrada.' });
    return serveFile(req, res, path.join(VIEWS_DIR, '404.html'), { status: 404 });
  }

  const STORE_PAGES = [/^\/$/, /^\/index\.html$/, /^\/producto\/[a-z0-9-]{1,80}\/?$/, /^\/pedido(\/[A-Za-z0-9-]{1,20})?\/?$/, /^\/carrito\/?$/];

  async function handlePage(req, res, pathname) {
    if (STORE_PAGES.some(re => re.test(pathname))) {
      return serveFile(req, res, path.join(VIEWS_DIR, 'index.html'));
    }
    if (pathname === '/admin/login' || pathname === '/admin/login/') {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      if (await sessionFrom(req)) return redirect(res, '/admin');
      return serveFile(req, res, path.join(VIEWS_DIR, 'admin', 'login.html'));
    }
    if (pathname === '/admin' || pathname === '/admin/' || pathname === '/admin/index.html' || pathname === '/admin/login.html') {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      if (!(await sessionFrom(req))) return redirect(res, '/admin/login');
      if (pathname !== '/admin') return redirect(res, '/admin');
      return serveFile(req, res, path.join(VIEWS_DIR, 'admin', 'index.html'));
    }
    if (pathname.startsWith('/uploads/')) {
      const name = path.basename(pathname);
      if (!uploadsDir || !/^[a-z0-9]{24}\.(jpg|png|webp|avif)$/.test(name)) return notFound(req, res);
      return serveFile(req, res, path.join(uploadsDir, name), { cache: 'public, max-age=31536000, immutable' });
    }
    // Static assets from /public (Vercel serves these itself before reaching the function).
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
    const host = (trustProxy && req.headers['x-forwarded-host']) || req.headers.host;
    try { return new URL(origin).host === host; } catch { return false; }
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
      return await handlePage(req, res, pathname);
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
