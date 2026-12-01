'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const ORDER_STATUSES = ['pendiente', 'confirmado', 'preparando', 'enviado', 'entregado', 'cancelado'];

const DEFAULT_SETTINGS = {
  store_name: 'Berrywell',
  tagline: 'Smoothie bowls con fruta de verdad',
  hero_text: 'Preparamos bowls nutritivos con fruta de verdad, superalimentos y sabor intenso, porque la buena energía también se disfruta.',
  about: 'Berrywell nació de una idea simple: que comer bien sea lo más rico del día. Cada bowl se prepara al momento con fruta fresca, bases cremosas sin azúcar añadida y toppings crocantes que horneamos nosotros mismos.',
  whatsapp: '51951722824',
  whatsapp_greeting: '¡Hola! 👋 Me interesa conocer los productos de Berrywell. ¿Podrían brindarme más información?',
  order_closing: 'Por favor, confirmen mi pedido.',
  phone: '951 722 824',
  email: '',
  address: '',
  city: '',
  hours: 'Lunes a domingo · 8:00 a 20:00',
  maps_url: '',
  instagram: '',
  currency: 'S/',
  delivery_fee_cents: '0',
  timezone: 'America/Lima'
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS categories (
  id     INTEGER PRIMARY KEY,
  name   TEXT NOT NULL UNIQUE,
  slug   TEXT NOT NULL UNIQUE,
  sort   INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS products (
  id          INTEGER PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  flavor      TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  ingredients TEXT NOT NULL DEFAULT '',
  tags        TEXT NOT NULL DEFAULT '[]',
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  stock       INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  active      INTEGER NOT NULL DEFAULT 1,
  featured    INTEGER NOT NULL DEFAULT 0,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  image       TEXT,
  sprite_col  INTEGER CHECK (sprite_col IS NULL OR sprite_col BETWEEN 0 AND 2),
  sprite_row  TEXT CHECK (sprite_row IS NULL OR sprite_row IN ('big','small')),
  color       TEXT NOT NULL DEFAULT '#C8577A',
  accent      TEXT NOT NULL DEFAULT '#FFD3DF',
  emoji       TEXT NOT NULL DEFAULT '🥣',
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS customers (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  phone      TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS orders (
  id             INTEGER PRIMARY KEY,
  code           TEXT NOT NULL UNIQUE,
  customer_id    INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  customer_name  TEXT NOT NULL,
  phone          TEXT NOT NULL,
  delivery       TEXT NOT NULL CHECK (delivery IN ('delivery','recojo')),
  address        TEXT NOT NULL DEFAULT '',
  payment        TEXT NOT NULL DEFAULT 'efectivo',
  notes          TEXT NOT NULL DEFAULT '',
  status         TEXT NOT NULL DEFAULT 'pendiente'
                 CHECK (status IN ('pendiente','confirmado','preparando','enviado','entregado','cancelado')),
  subtotal_cents INTEGER NOT NULL,
  delivery_cents INTEGER NOT NULL DEFAULT 0,
  total_cents    INTEGER NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS orders_created ON orders(created_at);
CREATE INDEX IF NOT EXISTS orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS orders_customer ON orders(customer_id);
CREATE TABLE IF NOT EXISTS order_items (
  id               INTEGER PRIMARY KEY,
  order_id         INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id       INTEGER REFERENCES products(id) ON DELETE SET NULL,
  name             TEXT NOT NULL,
  emoji            TEXT NOT NULL DEFAULT '🥣',
  unit_price_cents INTEGER NOT NULL,
  qty              INTEGER NOT NULL CHECK (qty > 0)
);
CREATE INDEX IF NOT EXISTS order_items_order ON order_items(order_id);
CREATE TABLE IF NOT EXISTS order_events (
  id         INTEGER PRIMARY KEY,
  order_id   INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status     TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  admin_id   INTEGER REFERENCES admins(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS order_events_order ON order_events(order_id);
CREATE TABLE IF NOT EXISTS admins (
  id            INTEGER PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('owner','staff')),
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  admin_id   INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  csrf       TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
`;

const SEED_CATEGORIES = [
  { name: 'Bowls', slug: 'bowls', sort: 1 },
  { name: 'Mini bowls', slug: 'mini-bowls', sort: 2 }
];

const SEED_PRODUCTS = [
  {
    slug: 'berry-bowl-ruby', name: 'Berry Bowl', flavor: 'Ruby', category: 'bowls', emoji: '🥣',
    description: 'Base cremosa de açaí y frambuesa, coronada con frambuesas frescas, arándanos, plátano, coco en hojuelas y nuestra granola horneada en casa.',
    ingredients: 'Frambuesa + Açaí + Plátano + Granola', tags: ['Vegano', 'Fruta fresca'],
    price: 1495, stock: 40, featured: 1, sprite_col: 0, sprite_row: 'big', color: '#C8577A', accent: '#FFD3DF', sort: 1
  },
  {
    slug: 'peach-bowl-mango', name: 'Peach Bowl', flavor: 'Mango', category: 'bowls', emoji: '🥭',
    description: 'Durazno y mango batidos con un toque de maracuyá, con láminas de durazno, cubos de mango, coco tostado y granola de nueces.',
    ingredients: 'Durazno + Mango + Maracuyá + Coco', tags: ['Vegano', 'Tropical'],
    price: 1590, stock: 40, featured: 1, sprite_col: 1, sprite_row: 'big', color: '#E8A07A', accent: '#FFF4EA', sort: 2
  },
  {
    slug: 'ube-bowl-lilac', name: 'Ube Bowl', flavor: 'Lilac', category: 'bowls', emoji: '🫐',
    description: 'Ube cremoso con moras y arándanos, plátano en rodajas, granola crocante y flores comestibles.',
    ingredients: 'Ube + Moras + Arándanos + Plátano', tags: ['Sin gluten', 'Antioxidante'],
    price: 1690, stock: 40, featured: 1, sprite_col: 2, sprite_row: 'big', color: '#9C84C8', accent: '#F3ECFF', sort: 3
  },
  {
    slug: 'mini-ruby', name: 'Mini Bowl', flavor: 'Ruby', category: 'mini-bowls', emoji: '🍓',
    description: 'La versión pequeña de nuestro Berry Bowl: açaí, frambuesas, arándanos y granola. Ideal para media mañana.',
    ingredients: 'Frambuesa + Açaí + Granola', tags: ['Vegano'],
    price: 990, stock: 30, featured: 0, sprite_col: 0, sprite_row: 'small', color: '#C8577A', accent: '#FFD3DF', sort: 4
  },
  {
    slug: 'mini-peach', name: 'Mini Bowl', flavor: 'Peach', category: 'mini-bowls', emoji: '🍑',
    description: 'Durazno y mango en porción pequeña, con coco tostado y granola.',
    ingredients: 'Durazno + Mango + Coco', tags: ['Vegano'],
    price: 1050, stock: 30, featured: 0, sprite_col: 1, sprite_row: 'small', color: '#E8A07A', accent: '#FFF4EA', sort: 5
  },
  {
    slug: 'mini-ube', name: 'Mini Bowl', flavor: 'Ube', category: 'mini-bowls', emoji: '🍇',
    description: 'Ube con moras y plátano en porción pequeña, con granola y flores comestibles.',
    ingredients: 'Ube + Moras + Plátano', tags: ['Sin gluten'],
    price: 1090, stock: 30, featured: 0, sprite_col: 2, sprite_row: 'small', color: '#9C84C8', accent: '#F3ECFF', sort: 6
  }
];

function openDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'berrywell.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  seed(db);
  return db;
}

function seed(db) {
  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insertSetting.run(k, v);

  const hasProducts = db.prepare('SELECT COUNT(*) AS n FROM products').get().n > 0;
  const hasCategories = db.prepare('SELECT COUNT(*) AS n FROM categories').get().n > 0;
  if (hasProducts || hasCategories) return;

  transaction(db, () => {
    const cat = db.prepare('INSERT INTO categories (name, slug, sort) VALUES (?, ?, ?)');
    const ids = {};
    for (const c of SEED_CATEGORIES) ids[c.slug] = Number(cat.run(c.name, c.slug, c.sort).lastInsertRowid);
    const prod = db.prepare(`INSERT INTO products
      (slug, name, flavor, description, ingredients, tags, price_cents, stock, active, featured, category_id,
       sprite_col, sprite_row, color, accent, emoji, sort)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const p of SEED_PRODUCTS) {
      prod.run(p.slug, p.name, p.flavor, p.description, p.ingredients, JSON.stringify(p.tags), p.price, p.stock,
        p.featured, ids[p.category], p.sprite_col, p.sprite_row, p.color, p.accent, p.emoji, p.sort);
    }
  });
}

function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
}

function getSettings(db) {
  const out = { ...DEFAULT_SETTINGS };
  for (const row of db.prepare('SELECT key, value FROM settings').all()) out[row.key] = row.value;
  return out;
}

module.exports = { openDb, transaction, getSettings, ORDER_STATUSES, DEFAULT_SETTINGS };
