'use strict';
// Fills the database with DEMO orders so the dashboard can be tried out. Do not run it on the real store.
// Usage: npm run seed:demo -- --yes
const path = require('node:path');
const { openDb } = require('../src/db');
const { newOrderCode, itemLabel } = require('../src/orders');

(async () => {
  if (!process.argv.includes('--yes')) {
    throw new Error('Esto agrega 60 pedidos de prueba con clientes ficticios. Vuelve a ejecutarlo con --yes para continuar.');
  }
  const db = await openDb(path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data')));
  const products = await db.all('SELECT * FROM products WHERE active = 1');
  if (!products.length) throw new Error('No hay productos activos.');

  const names = ['Cliente Demo Uno', 'Cliente Demo Dos', 'Cliente Demo Tres', 'Cliente Demo Cuatro', 'Cliente Demo Cinco', 'Cliente Demo Seis', 'Cliente Demo Siete', 'Cliente Demo Ocho'];
  const statuses = ['entregado', 'entregado', 'entregado', 'entregado', 'enviado', 'preparando', 'confirmado', 'pendiente', 'cancelado'];
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const pick = a => a[Math.floor(rnd() * a.length)];

  await db.tx(async t => {
    for (let i = 0; i < 60; i++) {
      const n = Math.floor(rnd() * names.length);
      const phone = `5190000000${n}`;
      let c = await t.get('SELECT id FROM customers WHERE phone = ?', phone);
      if (!c) c = await t.get('INSERT INTO customers (name, phone) VALUES (?, ?) RETURNING id', names[n], phone);
      const when = new Date(Date.now() - Math.floor(rnd() * 60 * 86400000)).toISOString();
      const lines = [];
      const count = 1 + Math.floor(rnd() * 3);
      for (let j = 0; j < count; j++) {
        const p = pick(products);
        if (!lines.some(l => l.p.id === p.id)) lines.push({ p, qty: 1 + Math.floor(rnd() * 3) });
      }
      const subtotal = lines.reduce((a, l) => a + l.p.price_cents * l.qty, 0);
      const status = i < 3 ? 'pendiente' : pick(statuses);
      const delivery = rnd() > 0.4 ? 'delivery' : 'recojo';
      const { id } = await t.get(`INSERT INTO orders (code, customer_id, customer_name, phone, delivery, address, payment, status,
        subtotal_cents, delivery_cents, total_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'efectivo', ?, ?, 0, ?, ?, ?) RETURNING id`,
      newOrderCode(), c.id, names[n], phone, delivery, delivery === 'delivery' ? 'Dirección de prueba 123' : '', status, subtotal, subtotal, when, when);
      for (const l of lines) {
        await t.run('INSERT INTO order_items (order_id, product_id, name, emoji, unit_price_cents, qty) VALUES (?, ?, ?, ?, ?, ?)',
          id, l.p.id, itemLabel(l.p.name, l.p.flavor), l.p.emoji, l.p.price_cents, l.qty);
      }
      await t.run('INSERT INTO order_events (order_id, status, created_at) VALUES (?, ?, ?)', id, 'pendiente', when);
      if (status !== 'pendiente') await t.run('INSERT INTO order_events (order_id, status, created_at) VALUES (?, ?, ?)', id, status, when);
    }
  });
  console.log('Se agregaron 60 pedidos de prueba.');
  await db.close();
})().catch(err => { console.error(err.message); process.exit(1); });
