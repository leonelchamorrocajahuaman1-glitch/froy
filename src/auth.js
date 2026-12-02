'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
const SESSION_COOKIE = 'bw_admin';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MIN_PASSWORD = 10;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024 });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), hash.toString('base64')].join('$');
}

function verifyPassword(password, stored) {
  try {
    const [algo, N, r, p, saltB64, hashB64] = String(stored).split('$');
    if (algo !== 'scrypt') return false;
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(String(password), Buffer.from(saltB64, 'base64'), expected.length, {
      N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024
    });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

// Runs a hash anyway when the account does not exist, so timing does not reveal valid emails.
const DUMMY_HASH = hashPassword(crypto.randomBytes(12).toString('hex'));

function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < MIN_PASSWORD) return `La contraseña debe tener al menos ${MIN_PASSWORD} caracteres.`;
  if (pw.length > 200) return 'La contraseña es demasiado larga.';
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'La contraseña debe combinar letras y números.';
  return null;
}

const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');

async function createSession(db, adminId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const csrf = crypto.randomBytes(24).toString('base64url');
  const now = Date.now();
  await db.run('DELETE FROM sessions WHERE expires_at < ?', now);
  await db.run('INSERT INTO sessions (id, admin_id, csrf, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
    sha256(token), adminId, csrf, now + SESSION_TTL_MS, now);
  return { token, csrf };
}

async function getSession(db, token) {
  if (!token || typeof token !== 'string' || token.length > 100) return null;
  const row = await db.get(`SELECT s.id, s.csrf, s.expires_at, a.id AS admin_id, a.email, a.name, a.role, a.active
    FROM sessions s JOIN admins a ON a.id = s.admin_id WHERE s.id = ?`, sha256(token));
  if (!row) return null;
  if (Number(row.expires_at) < Date.now() || !row.active) {
    await db.run('DELETE FROM sessions WHERE id = ?', row.id);
    return null;
  }
  return { id: row.id, csrf: row.csrf, admin: { id: row.admin_id, email: row.email, name: row.name, role: row.role } };
}

async function destroySession(db, token) {
  if (token) await db.run('DELETE FROM sessions WHERE id = ?', sha256(token));
}

function sessionCookie(token, secure, maxAgeMs = SESSION_TTL_MS) {
  const parts = [`${SESSION_COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${Math.floor(maxAgeMs / 1000)}`];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

async function createAdmin(db, { email, name = '', password, role = 'owner' }) {
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const row = await db.get('INSERT INTO admins (email, name, password_hash, role) VALUES (?, ?, ?, ?) RETURNING id',
    String(email).trim().toLowerCase(), name, hashPassword(password), role);
  return row.id;
}

// Login throttling stored in the database, so it holds across serverless instances.
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX = 5;
async function loginBlocked(db, key) {
  const row = await db.get('SELECT count, reset_at FROM login_attempts WHERE key = ?', key);
  if (!row || Number(row.reset_at) <= Date.now()) return 0;
  return row.count >= LOGIN_MAX ? Math.ceil((Number(row.reset_at) - Date.now()) / 1000) : 0;
}
async function loginFailed(db, key) {
  const now = Date.now();
  const row = await db.get('SELECT count, reset_at FROM login_attempts WHERE key = ?', key);
  if (!row || Number(row.reset_at) <= now) {
    await db.run(`INSERT INTO login_attempts (key, count, reset_at) VALUES (?, 1, ?)
      ON CONFLICT (key) DO UPDATE SET count = 1, reset_at = excluded.reset_at`, key, now + LOGIN_WINDOW_MS);
  } else {
    await db.run('UPDATE login_attempts SET count = count + 1 WHERE key = ?', key);
  }
}
async function loginSucceeded(db, key) {
  await db.run('DELETE FROM login_attempts WHERE key = ? OR reset_at < ?', key, Date.now());
}

// First start: create the owner from ADMIN_EMAIL / ADMIN_PASSWORD.
// On a server with a writable disk a password is generated when none is given; on Vercel it must be set.
async function ensureOwner(db, dataDir, log = console.log) {
  // ADMIN_SYNC=1: one-off reset that makes ADMIN_EMAIL an active owner with ADMIN_PASSWORD. Remove the flag afterwards.
  if (process.env.ADMIN_SYNC === '1' && process.env.ADMIN_EMAIL && !passwordProblem(process.env.ADMIN_PASSWORD)) {
    const email = process.env.ADMIN_EMAIL.trim().toLowerCase();
    const hash = hashPassword(process.env.ADMIN_PASSWORD);
    const existing = await db.get('SELECT id FROM admins WHERE email = ?', email);
    if (existing) {
      await db.run("UPDATE admins SET password_hash = ?, role = 'owner', active = 1 WHERE id = ?", hash, existing.id);
      await db.run('DELETE FROM sessions WHERE admin_id = ?', existing.id);
    } else {
      await db.run("INSERT INTO admins (email, name, password_hash, role) VALUES (?, 'Administrador', ?, 'owner')", email, hash);
    }
    log(`ADMIN_SYNC: acceso del propietario ${email} actualizado.`);
  }
  const count = (await db.get('SELECT COUNT(*) AS n FROM admins')).n;
  if (count > 0) return null;
  const email = (process.env.ADMIN_EMAIL || 'admin@berrywell.pe').trim().toLowerCase();
  let password = process.env.ADMIN_PASSWORD;
  if (password && passwordProblem(password)) {
    log(`ADMIN_PASSWORD no cumple la política: ${passwordProblem(password)}`);
    password = '';
  }
  if (!password) {
    if (!dataDir || process.env.VERCEL) {
      log('No hay usuario del panel: define ADMIN_EMAIL y ADMIN_PASSWORD en las variables de entorno y vuelve a desplegar.');
      return null;
    }
    password = crypto.randomBytes(9).toString('base64url') + '7a';
    await createAdmin(db, { email, name: 'Administrador', password, role: 'owner' });
    const file = path.join(dataDir, 'ADMIN_CREDENTIALS.txt');
    fs.writeFileSync(file, `Acceso inicial al panel Berrywell\nCorreo: ${email}\nContraseña: ${password}\n\nCambia la contraseña desde Configuración y borra este archivo.\n`, { mode: 0o600 });
    log(`Administrador creado: ${email}. Contraseña inicial guardada en ${file}`);
    return { email, generated: true };
  }
  try {
    await createAdmin(db, { email, name: 'Administrador', password, role: 'owner' });
  } catch (err) {
    // Another instance may have created it at the same time.
    if (!/unique|UNIQUE/.test(String(err.message))) throw err;
  }
  log(`Administrador creado: ${email}`);
  return { email, generated: false };
}

module.exports = {
  SESSION_COOKIE, SESSION_TTL_MS, hashPassword, verifyPassword, DUMMY_HASH, passwordProblem,
  createSession, getSession, destroySession, sessionCookie, safeEqual, createAdmin, ensureOwner,
  loginBlocked, loginFailed, loginSucceeded, LOGIN_MAX
};
