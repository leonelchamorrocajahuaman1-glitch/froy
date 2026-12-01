'use strict';
const crypto = require('node:crypto');

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function newOrderCode() {
  const bytes = crypto.randomBytes(8);
  let s = '';
  for (const b of bytes) s += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return 'BW-' + s;
}

function formatMoney(cents, currency = 'S/') {
  return `${currency}${(cents / 100).toFixed(2)}`;
}

function itemLabel(name, flavor) {
  return [name, flavor].filter(Boolean).join(' ').trim();
}

const PAYMENT_LABELS = { efectivo: 'Efectivo', yape: 'Yape', plin: 'Plin', tarjeta: 'Tarjeta (POS al recibir)' };

// Text the customer sends to the store on WhatsApp. Nothing is sent automatically.
function buildOrderMessage(order, items, settings) {
  const cur = settings.currency || 'S/';
  const lines = ['Hola, quiero realizar el siguiente pedido:', ''];
  lines.push(`Pedido: ${order.code}`);
  lines.push(`Cliente: ${order.customer_name}`);
  lines.push('');
  for (const it of items) {
    const line = it.unit_price_cents * it.qty;
    lines.push(`${it.emoji || '🥣'} ${it.name} x${it.qty} — ${formatMoney(line, cur)} (${formatMoney(it.unit_price_cents, cur)} c/u)`);
  }
  lines.push('');
  if (order.delivery_cents > 0) {
    lines.push(`Subtotal: ${formatMoney(order.subtotal_cents, cur)}`);
    lines.push(`Delivery: ${formatMoney(order.delivery_cents, cur)}`);
  }
  lines.push(`Total: ${formatMoney(order.total_cents, cur)}`);
  lines.push('');
  lines.push(order.delivery === 'delivery' ? `Entrega: Delivery a ${order.address}` : 'Entrega: Recojo en tienda');
  lines.push(`Pago: ${PAYMENT_LABELS[order.payment] || order.payment}`);
  if (order.notes) lines.push(`Notas: ${order.notes}`);
  lines.push('');
  lines.push(settings.order_closing || 'Por favor, confirmen mi pedido.');
  return lines.join('\n');
}

function whatsappUrl(number, text) {
  const digits = String(number || '').replace(/\D/g, '');
  return `https://wa.me/${digits}${text ? '?text=' + encodeURIComponent(text) : ''}`;
}

module.exports = { newOrderCode, formatMoney, itemLabel, buildOrderMessage, whatsappUrl, PAYMENT_LABELS };
