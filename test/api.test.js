'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openDb } = require('../src/db');
const { createAdmin } = require('../src/auth');
const { createApp } = require('../src/app');

let server, base, db, dir;
const OWNER = { email: 'owner@test.pe', password: 'ClaveSegura123' };
const STAFF = { email: 'staff@test.pe', password: 'OtraClave456' };

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-test-'));
  const url = process.env.TEST_DATABASE_URL || null;
  if (url) {
    // Fresh schema on a throwaway local Postgres (never point this at the real store).
    const { Client } = require('pg');
    const c = new Client({ connectionString: url });
    await c.connect();
    await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await c.end();
  }
  db = await openDb(dir, { url });
  await createAdmin(db, { ...OWNER, role: 'owner' });
  await createAdmin(db, { ...STAFF, role: 'staff' });
  server = http.createServer(createApp(db, { dataDir: dir, log: () => {}, orderLimit: 1000 }));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

async function req(method, url, { body, cookie, csrf, headers = {} } = {}) {
  const h = { ...headers };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (cookie) h.Cookie = cookie;
  if (csrf) h['X-CSRF-Token'] = csrf;
  const res = await fetch(base + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
  let data = null;
  const text = await res.text();
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}
async function login(who) {
  const r = await req('POST', '/api/admin/login', { body: who });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return { cookie: r.headers.get('set-cookie').split(';')[0], csrf: r.data.csrf };
}

test('la tienda pública expone productos y el WhatsApp correcto', async () => {
  const r = await req('GET', '/api/store');
  assert.equal(r.status, 200);
  assert.equal(r.data.products.length, 6);
  assert.equal(r.data.settings.whatsapp, '51951722824');
  assert.ok(r.data.settings.whatsapp_url.startsWith('https://wa.me/51951722824?text='));
  assert.equal(decodeURIComponent(r.data.settings.whatsapp_url.split('text=')[1]),
    '¡Hola! 👋 Me interesa conocer los productos de Berrywell. ¿Podrían brindarme más información?');
});

test('las rutas de administración están protegidas', async () => {
  assert.equal((await req('GET', '/api/admin/stats')).status, 401);
  assert.equal((await req('GET', '/api/admin/orders')).status, 401);
  const page = await req('GET', '/admin');
  assert.equal(page.status, 302);
  assert.equal(page.headers.get('location'), '/admin/login');
  assert.equal((await req('GET', '/admin/index.html')).status, 302);
});

test('el login rechaza credenciales incorrectas y exige token CSRF', async () => {
  assert.equal((await req('POST', '/api/admin/login', { body: { email: OWNER.email, password: 'mala-clave-1' } })).status, 401);
  const s = await login(OWNER);
  assert.equal((await req('GET', '/api/admin/stats', { cookie: s.cookie })).status, 200);
  const noCsrf = await req('PUT', '/api/admin/settings', { cookie: s.cookie, body: {} });
  assert.equal(noCsrf.status, 403);
  const crossOrigin = await req('POST', '/api/orders', { headers: { Origin: 'https://evil.example' }, body: {} });
  assert.equal(crossOrigin.status, 403);
});

test('las contraseñas no se guardan en texto plano', async () => {
  const row = (await db.get('SELECT password_hash FROM admins WHERE email = ?', OWNER.email));
  assert.ok(row.password_hash.startsWith('scrypt$'));
  assert.ok(!row.password_hash.includes(OWNER.password));
});

test('un pedido genera el mensaje de WhatsApp completo y descuenta stock', async () => {
  const before = (await db.get('SELECT stock FROM products WHERE id = 1')).stock;
  const r = await req('POST', '/api/orders', {
    body: { name: 'Ana Torres', phone: '951 000 111', delivery: 'delivery', address: 'Jr. Lima 123, Huánuco', payment: 'yape', items: [{ id: 1, qty: 2 }, { id: 2, qty: 1 }] }
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const m = r.data.message;
  assert.match(m, /^Hola, quiero realizar el siguiente pedido:/);
  assert.match(m, /Cliente: Ana Torres/);
  assert.match(m, /🥣 Berry Bowl Ruby x2 — S\/29\.90 \(S\/14\.95 c\/u\)/);
  assert.match(m, /🥭 Peach Bowl Mango x1 — S\/15\.90 \(S\/15\.90 c\/u\)/);
  assert.match(m, /Total: S\/45\.80/);
  assert.match(m, /Por favor, confirmen mi pedido\./);
  assert.ok(r.data.whatsapp_url.startsWith('https://wa.me/51951722824?text='));
  assert.equal(decodeURIComponent(r.data.whatsapp_url.split('text=')[1]), m);
  assert.equal((await db.get('SELECT stock FROM products WHERE id = 1')).stock, before - 2);
  // tracking hides personal data
  const t = await req('GET', `/api/orders/${r.data.order.code}`);
  assert.equal(t.status, 200);
  assert.equal(t.data.order.status, 'pendiente');
  assert.equal(t.data.order.phone, undefined);
  assert.equal(t.data.order.address, undefined);
  // customer registered with normalised phone
  assert.equal((await db.get('SELECT phone FROM customers WHERE name = ?', 'Ana Torres')).phone, '51951000111');
});

test('el servidor valida los datos del pedido', async () => {
  const noName = await req('POST', '/api/orders', { body: { phone: '951000111', delivery: 'recojo', items: [{ id: 1, qty: 1 }] } });
  assert.equal(noName.status, 400);
  assert.equal(noName.data.field, 'name');
  const noAddress = await req('POST', '/api/orders', { body: { name: 'Luis', phone: '951000111', delivery: 'delivery', items: [{ id: 1, qty: 1 }] } });
  assert.equal(noAddress.data.field, 'address');
  const badPhone = await req('POST', '/api/orders', { body: { name: 'Luis', phone: '12', delivery: 'recojo', items: [{ id: 1, qty: 1 }] } });
  assert.equal(badPhone.data.field, 'phone');
  const empty = await req('POST', '/api/orders', { body: { name: 'Luis', phone: '951000111', delivery: 'recojo', items: [] } });
  assert.equal(empty.status, 400);
  await db.run('UPDATE products SET stock = 1 WHERE id = 3');
  const tooMany = await req('POST', '/api/orders', { body: { name: 'Luis', phone: '951000111', delivery: 'recojo', items: [{ id: 3, qty: 2 }] } });
  assert.equal(tooMany.status, 409);
  await db.run('UPDATE products SET stock = 40 WHERE id = 3');
});

test('cambiar el estado del pedido registra el historial y cancelar devuelve stock', async () => {
  const s = await login(OWNER);
  const o = await req('POST', '/api/orders', { body: { name: 'Rosa', phone: '987654321', delivery: 'recojo', items: [{ id: 4, qty: 3 }] } });
  const id = (await db.get('SELECT id FROM orders WHERE code = ?', o.data.order.code)).id;
  const stockAfterOrder = (await db.get('SELECT stock FROM products WHERE id = 4')).stock;
  for (const st of ['confirmado', 'preparando', 'enviado']) {
    const r = await req('PATCH', `/api/admin/orders/${id}`, { ...s, body: { status: st } });
    assert.equal(r.status, 200);
    assert.equal(r.data.order.status, st);
  }
  const c = await req('PATCH', `/api/admin/orders/${id}`, { ...s, body: { status: 'cancelado', note: 'Cliente desistió' } });
  assert.equal(c.data.order.events.length, 5);
  assert.equal((await db.get('SELECT stock FROM products WHERE id = 4')).stock, stockAfterOrder + 3);
  const bad = await req('PATCH', `/api/admin/orders/${id}`, { ...s, body: { status: 'perdido' } });
  assert.equal(bad.status, 400);
});

test('gestión de productos: crear, editar, desactivar y eliminar', async () => {
  const s = await login(OWNER);
  const created = await req('POST', '/api/admin/products', { ...s, body: { name: 'Green Bowl', flavor: 'Kiwi', price: '13,50', stock: 12, category_id: 1, tags: 'Vegano, Verde', emoji: '🥝', sprite_col: null } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const p = created.data.product;
  assert.equal(p.price_cents, 1350);
  assert.deepEqual(p.tags, ['Vegano', 'Verde']);
  assert.equal(p.slug, 'green-bowl-kiwi');
  let store = await req('GET', '/api/store');
  assert.ok(store.data.products.some(x => x.id === p.id));
  const off = await req('PATCH', `/api/admin/products/${p.id}`, { ...s, body: { active: false, price: '14.00' } });
  assert.equal(off.data.product.active, false);
  assert.equal(off.data.product.price_cents, 1400);
  store = await req('GET', '/api/store');
  assert.ok(!store.data.products.some(x => x.id === p.id));
  const invalid = await req('PUT', `/api/admin/products/${p.id}`, { ...s, body: { name: 'X', price: 'abc', stock: 1 } });
  assert.equal(invalid.status, 400);
  assert.equal((await req('DELETE', `/api/admin/products/${p.id}`, s)).status, 200);
  assert.equal((await req('DELETE', `/api/admin/products/${p.id}`, s)).status, 404);
});

test('el personal no puede cambiar precios, productos ni configuración', async () => {
  const s = await login(STAFF);
  assert.equal((await req('GET', '/api/admin/orders', s)).status, 200);
  assert.equal((await req('POST', '/api/admin/products', { ...s, body: { name: 'Nope', price: 1, stock: 1 } })).status, 403);
  assert.equal((await req('PATCH', '/api/admin/products/1', { ...s, body: { price: '1.00' } })).status, 403);
  assert.equal((await req('PATCH', '/api/admin/products/1', { ...s, body: { stock: 33 } })).status, 200);
  assert.equal((await req('PUT', '/api/admin/settings', { ...s, body: {} })).status, 403);
  assert.equal((await req('GET', '/api/admin/users', s)).status, 403);
});

test('la configuración normaliza el WhatsApp y se refleja en la tienda', async () => {
  const s = await login(OWNER);
  const cur = (await req('GET', '/api/admin/settings', s)).data.settings;
  const r = await req('PUT', '/api/admin/settings', { ...s, body: { ...cur, whatsapp: '951 722 824', delivery_fee: '5' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.settings.whatsapp, '51951722824');
  const store = await req('GET', '/api/store');
  assert.equal(store.data.settings.delivery_fee_cents, 500);
  const o = await req('POST', '/api/orders', { body: { name: 'Pedro', phone: '900111222', delivery: 'delivery', address: 'Av. Siempre Viva 742', items: [{ id: 1, qty: 1 }] } });
  assert.match(o.data.message, /Delivery: S\/5\.00/);
  assert.match(o.data.message, /Total: S\/19\.95/);
  await req('PUT', '/api/admin/settings', { ...s, body: { ...cur, delivery_fee: '0' } });
});

test('las estadísticas cuentan pedidos, clientes e ingresos', async () => {
  const s = await login(OWNER);
  const st = (await req('GET', '/api/admin/stats', s)).data;
  assert.ok(st.orders.total >= 3);
  assert.ok(st.customers >= 3);
  assert.ok(st.revenue.today > 0);
  assert.equal(st.daily.length, 30);
  assert.equal(st.monthly.length, 12);
  assert.ok(st.top.length > 0);
  const customers = (await req('GET', '/api/admin/customers', s)).data.customers;
  const ana = customers.find(c => c.name === 'Ana Torres');
  assert.equal(ana.orders, 1);
  assert.equal(ana.total_cents, 4580);
});

test('los archivos fuera de /public no se pueden leer', async () => {
  for (const p of ['/../server.js', '/%2e%2e/server.js', '/..%2Fsrc%2Fdb.js', '/data/berrywell.db', '/admin/../../package.json']) {
    const r = await req('GET', p);
    assert.notEqual(r.status, 200, p);
  }
  const page = await req('GET', '/producto/berry-bowl-ruby');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
});

test('el login se bloquea tras varios intentos fallidos', async () => {
  for (let i = 0; i < 5; i++) await req('POST', '/api/admin/login', { body: { email: 'nadie@test.pe', password: 'incorrecta1' } });
  const r = await req('POST', '/api/admin/login', { body: { email: 'nadie@test.pe', password: 'incorrecta1' } });
  assert.equal(r.status, 429);
});
