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
    const actual = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, {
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

function createSession(db, adminId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const csrf = crypto.randomBytes(24).toString('base64url');
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
  db.prepare('INSERT INTO sessions (id, admin_id, csrf, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(sha256(token), adminId, csrf, now + SESSION_TTL_MS, now);
  return { token, csrf };
}

function getSession(db, token) {
  if (!token || typeof token !== 'string' || token.length > 100) return null;
  const row = db.prepare(`SELECT s.id, s.csrf, s.expires_at, a.id AS admin_id, a.email, a.name, a.role, a.active
    FROM sessions s JOIN admins a ON a.id = s.admin_id WHERE s.id = ?`).get(sha256(token));
  if (!row) return null;
  if (row.expires_at < Date.now() || !row.active) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(row.id);
    return null;
  }
  return { id: row.id, csrf: row.csrf, admin: { id: row.admin_id, email: row.email, name: row.name, role: row.role } };
}

function destroySession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE id = ?').run(sha256(token));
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

function createAdmin(db, { email, name = '', password, role = 'owner' }) {
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  return db.prepare('INSERT INTO admins (email, name, password_hash, role) VALUES (?, ?, ?, ?)')
    .run(String(email).trim().toLowerCase(), name, hashPassword(password), role).lastInsertRowid;
}

// First start: create the owner from ADMIN_EMAIL / ADMIN_PASSWORD, or generate a password once.
function ensureOwner(db, dataDir, log = console.log) {
  const count = db.prepare('SELECT COUNT(*) AS n FROM admins').get().n;
  if (count > 0) return null;
  const email = (process.env.ADMIN_EMAIL || 'admin@berrywell.pe').trim().toLowerCase();
  let password = process.env.ADMIN_PASSWORD;
  let generated = false;
  if (!password || passwordProblem(password)) {
    if (password) log(`ADMIN_PASSWORD no cumple la política (${passwordProblem(password)}). Se generó una contraseña nueva.`);
    password = crypto.randomBytes(9).toString('base64url') + '7a';
    generated = true;
  }
  createAdmin(db, { email, name: 'Administrador', password, role: 'owner' });
  if (generated) {
    const file = path.join(dataDir, 'ADMIN_CREDENTIALS.txt');
    fs.writeFileSync(file, `Acceso inicial al panel Berrywell\nCorreo: ${email}\nContraseña: ${password}\n\nCambia la contraseña desde Configuración y borra este archivo.\n`, { mode: 0o600 });
    log(`Administrador creado: ${email}. Contraseña inicial guardada en ${file}`);
  } else {
    log(`Administrador creado: ${email}`);
  }
  return { email, generated };
}

module.exports = {
  SESSION_COOKIE, SESSION_TTL_MS, hashPassword, verifyPassword, DUMMY_HASH, passwordProblem,
  createSession, getSession, destroySession, sessionCookie, safeEqual, createAdmin, ensureOwner
};
