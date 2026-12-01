'use strict';
const { HttpError } = require('./http');

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function fail(field, message) {
  throw new HttpError(400, message, { field });
}

function text(obj, key, { label = key, min = 0, max = 200, required = false, multiline = false } = {}) {
  let v = obj[key];
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string' && typeof v !== 'number') fail(key, `${label}: el valor no es válido.`);
  v = String(v).replace(/\r\n?/g, '\n').replace(CONTROL, '');
  v = multiline ? v.trim().replace(/\n{3,}/g, '\n\n') : v.replace(/\s+/g, ' ').trim();
  if (required && !v) fail(key, `${label} es obligatorio.`);
  if (v && v.length < min) fail(key, `${label} debe tener al menos ${min} caracteres.`);
  if (v.length > max) fail(key, `${label} admite como máximo ${max} caracteres.`);
  return v;
}

function integer(obj, key, { label = key, min = -Infinity, max = Infinity, required = true, def } = {}) {
  let v = obj[key];
  if (v === undefined || v === null || v === '') {
    if (!required) return def;
    fail(key, `${label} es obligatorio.`);
  }
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) v = Number(v.trim());
  if (typeof v !== 'number' || !Number.isInteger(v)) fail(key, `${label} debe ser un número entero.`);
  if (v < min || v > max) fail(key, `${label} debe estar entre ${min} y ${max}.`);
  return v;
}

// Accepts 14.95, "14.95" or "14,95" and returns cents.
function money(obj, key, { label = key, max = 100000, required = true, def } = {}) {
  let v = obj[key];
  if (v === undefined || v === null || v === '') {
    if (!required) return def;
    fail(key, `${label} es obligatorio.`);
  }
  const s = String(v).trim().replace(',', '.');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(s)) fail(key, `${label} debe ser un monto válido, por ejemplo 14.90.`);
  const cents = Math.round(Number(s) * 100);
  if (cents > max * 100) fail(key, `${label} no puede superar ${max}.`);
  return cents;
}

function bool(obj, key, def = false) {
  const v = obj[key];
  if (v === undefined || v === null) return def;
  if (typeof v === 'boolean') return v;
  if (v === 1 || v === '1' || v === 'true') return true;
  if (v === 0 || v === '0' || v === 'false') return false;
  fail(key, `${key}: el valor debe ser verdadero o falso.`);
}

// Normalises a phone to digits. 9-digit Peruvian mobiles get the 51 prefix.
function phone(obj, key, { label = 'Teléfono', required = true } = {}) {
  const raw = obj[key];
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    if (!required) return '';
    fail(key, `${label} es obligatorio.`);
  }
  if (typeof raw !== 'string' && typeof raw !== 'number') fail(key, `${label} no es válido.`);
  const s = String(raw).trim();
  if (!/^[+\d\s().-]{6,24}$/.test(s)) fail(key, `${label} solo puede tener números, espacios y el signo +.`);
  let d = s.replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 9 && d.startsWith('9')) d = '51' + d;
  if (d.length < 8 || d.length > 15) fail(key, `${label} debe tener entre 8 y 15 dígitos (por ejemplo 951 722 824).`);
  return d;
}

function email(obj, key, { label = 'Correo', required = false } = {}) {
  const v = text(obj, key, { label, max: 160, required });
  if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) fail(key, `${label} no tiene un formato válido.`);
  return v.toLowerCase();
}

function oneOf(obj, key, list, { label = key, def } = {}) {
  const v = obj[key] === undefined || obj[key] === null || obj[key] === '' ? def : obj[key];
  if (!list.includes(v)) fail(key, `${label}: elige una opción válida.`);
  return v;
}

function hexColor(obj, key, { label = key, def } = {}) {
  const v = obj[key] === undefined || obj[key] === '' ? def : obj[key];
  if (typeof v !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(v)) fail(key, `${label} debe ser un color como #C8577A.`);
  return v.toUpperCase();
}

function stringList(obj, key, { label = key, maxItems = 6, maxLen = 24 } = {}) {
  let v = obj[key];
  if (v === undefined || v === null || v === '') return [];
  if (typeof v === 'string') v = v.split(',');
  if (!Array.isArray(v)) fail(key, `${label} no es válido.`);
  const out = [];
  for (const item of v) {
    const s = String(item).replace(CONTROL, '').replace(/\s+/g, ' ').trim();
    if (!s) continue;
    if (s.length > maxLen) fail(key, `Cada etiqueta admite como máximo ${maxLen} caracteres.`);
    if (!out.includes(s)) out.push(s);
  }
  if (out.length > maxItems) fail(key, `${label} admite como máximo ${maxItems} elementos.`);
  return out;
}

function slugify(s) {
  return String(s)
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'item';
}

module.exports = { fail, text, integer, money, bool, phone, email, oneOf, hexColor, stringList, slugify };
