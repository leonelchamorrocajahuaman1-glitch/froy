'use strict';
// Own server / VM entry point. On Vercel the entry point is api/index.js.
const http = require('node:http');
const path = require('node:path');
const { openDb } = require('./src/db');
const { ensureOwner } = require('./src/auth');
const { createApp } = require('./src/app');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));

(async () => {
  const db = await openDb(DATA_DIR);
  await ensureOwner(db, DATA_DIR);

  const server = http.createServer(createApp(db, { dataDir: DATA_DIR }));
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.listen(PORT, HOST, () => {
    console.log(`Berrywell listo en http://localhost:${PORT} (${db.kind === 'pg' ? 'Postgres' : `datos en ${DATA_DIR}`})`);
  });

  const shutdown = () => {
    server.close(async () => {
      try { await db.close(); } catch { /* ignore */ }
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
})().catch(err => {
  console.error('No se pudo iniciar Berrywell:', err);
  process.exit(1);
});
