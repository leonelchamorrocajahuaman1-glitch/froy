'use strict';
// Product photos: Vercel Blob when BLOB_READ_WRITE_TOKEN is set, otherwise DATA_DIR/uploads on disk.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const LOCAL_RE = /^\/uploads\/[a-z0-9]{24}\.(jpg|png|webp|avif)$/;
const BLOB_RE = /^https:\/\/[a-z0-9]+\.public\.blob\.vercel-storage\.com\/products\/[a-z0-9]{24}\.(jpg|png|webp|avif)$/;
const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', avif: 'image/avif' };

function createStorage({ uploadsDir }) {
  const useBlob = Boolean(process.env.BLOB_READ_WRITE_TOKEN);
  return {
    kind: useBlob ? 'blob' : 'local',
    isValidUrl(url) { return typeof url === 'string' && (LOCAL_RE.test(url) || BLOB_RE.test(url)); },
    async save(buf, ext) {
      const name = `${crypto.randomBytes(12).toString('hex')}.${ext}`;
      if (useBlob) {
        const { put } = require('@vercel/blob');
        const out = await put(`products/${name}`, buf, {
          access: 'public', contentType: TYPES[ext], addRandomSuffix: false, cacheControlMaxAge: 31536000
        });
        return out.url;
      }
      if (!uploadsDir) {
        const { HttpError } = require('./http');
        throw new HttpError(503, 'El almacenamiento de fotos no está configurado. Conecta Vercel Blob al proyecto.');
      }
      fs.mkdirSync(uploadsDir, { recursive: true });
      fs.writeFileSync(path.join(uploadsDir, name), buf, { mode: 0o644 });
      return `/uploads/${name}`;
    },
    async remove(url) {
      try {
        if (BLOB_RE.test(url) && useBlob) {
          const { del } = require('@vercel/blob');
          await del(url);
        } else if (LOCAL_RE.test(url) && uploadsDir) {
          fs.rmSync(path.join(uploadsDir, path.basename(url)), { force: true });
        }
      } catch { /* a missing file is not an error */ }
    }
  };
}

module.exports = { createStorage, LOCAL_RE, BLOB_RE };
