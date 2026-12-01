'use strict';
// Vercel serverless entry point. Every request that is not a static file in /public lands here.
const { openDb } = require('../src/db');
const { ensureOwner } = require('../src/auth');
const { createApp } = require('../src/app');

let ready = null;
function boot() {
  if (!ready) {
    ready = (async () => {
      if (!process.env.DATABASE_URL && !process.env.POSTGRES_URL) {
        throw new Error('Falta DATABASE_URL: conecta una base de datos Postgres (Neon) al proyecto en Vercel.');
      }
      const db = await openDb(null);
      await ensureOwner(db, null);
      return createApp(db, { trustProxy: true });
    })().catch(err => { ready = null; throw err; });
  }
  return ready;
}

module.exports = async function handler(req, res) {
  try {
    const app = await boot();
    return await app(req, res);
  } catch (err) {
    console.error(err);
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'La tienda no está disponible en este momento. Inténtalo en unos minutos.' }));
  }
};
