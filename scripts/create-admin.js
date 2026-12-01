'use strict';
// Creates an admin user, or resets the password of an existing one.
// Usage: npm run create-admin -- --email tu@correo.com --password "UnaClaveSegura123" [--role owner|staff] [--name "Nombre"]
// Uses DATABASE_URL (Postgres) when set, otherwise the SQLite file in DATA_DIR.
const path = require('node:path');
const { openDb } = require('../src/db');
const { hashPassword, passwordProblem, createAdmin } = require('../src/auth');

const args = process.argv.slice(2);
const get = k => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const email = (get('email') || process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const password = get('password') || process.env.ADMIN_PASSWORD || '';
const role = get('role') || 'owner';
const name = get('name') || '';

(async () => {
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new Error('Indica un correo válido con --email.');
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  if (!['owner', 'staff'].includes(role)) throw new Error('El rol debe ser owner o staff.');
  const db = await openDb(path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data')));
  const existing = await db.get('SELECT id FROM admins WHERE email = ?', email);
  if (existing) {
    await db.run('UPDATE admins SET password_hash = ?, role = ?, active = 1 WHERE id = ?', hashPassword(password), role, existing.id);
    await db.run('DELETE FROM sessions WHERE admin_id = ?', existing.id);
    console.log(`Contraseña actualizada para ${email} (${role}).`);
  } else {
    await createAdmin(db, { email, name, password, role });
    console.log(`Usuario creado: ${email} (${role}).`);
  }
  await db.close();
})().catch(err => { console.error(err.message); process.exit(1); });
