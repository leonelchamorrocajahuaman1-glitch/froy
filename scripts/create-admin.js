'use strict';
// Creates an admin user, or resets the password of an existing one.
// Usage: npm run create-admin -- --email tu@correo.com --password "UnaClaveSegura123" [--role owner|staff] [--name "Nombre"]
const path = require('node:path');
const { openDb } = require('../src/db');
const { hashPassword, passwordProblem, createAdmin } = require('../src/auth');

const args = process.argv.slice(2);
const get = k => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const email = (get('email') || process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const password = get('password') || process.env.ADMIN_PASSWORD || '';
const role = get('role') || 'owner';
const name = get('name') || '';

if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { console.error('Indica un correo válido con --email.'); process.exit(1); }
const problem = passwordProblem(password);
if (problem) { console.error(problem); process.exit(1); }
if (!['owner', 'staff'].includes(role)) { console.error('El rol debe ser owner o staff.'); process.exit(1); }

const db = openDb(path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data')));
const existing = db.prepare('SELECT id FROM admins WHERE email = ?').get(email);
if (existing) {
  db.prepare('UPDATE admins SET password_hash = ?, role = ?, active = 1 WHERE id = ?').run(hashPassword(password), role, existing.id);
  db.prepare('DELETE FROM sessions WHERE admin_id = ?').run(existing.id);
  console.log(`Contraseña actualizada para ${email} (${role}).`);
} else {
  createAdmin(db, { email, name, password, role });
  console.log(`Usuario creado: ${email} (${role}).`);
}
db.close();
