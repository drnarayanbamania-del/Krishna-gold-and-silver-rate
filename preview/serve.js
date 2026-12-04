#!/usr/bin/env node
/**
 * Serves the static UI preview in this folder (preview/index.html and its assets)
 * on 127.0.0.1 — no dependencies, no build step.
 *
 *   node preview/serve.js               → http://127.0.0.1:5173/
 *   node preview/serve.js --port 8080
 *   PORT=8080 node preview/serve.js
 *
 * The preview is a mirror of MainActivity.kt with sample numbers; it does not read
 * Firestore. The real app is the Android APK.
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const HOST = '127.0.0.1';
/** Port from --port <n>, then PORT, then 5173; ignores empty or invalid values. */
function readPort() {
  const args = process.argv.slice(2);
  const flag = args.indexOf('--port');
  const raw = flag >= 0 ? args[flag + 1] : args[0] !== undefined ? args[0] : process.env.PORT;
  const port = Number(raw);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : 5173;
}

const PORT = readPort();

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

/** Resolves a URL path to a file inside ROOT, or null if it escapes ROOT. */
function resolve(urlPath) {
  let clean;
  try {
    clean = decodeURIComponent(urlPath.split('?')[0].split('#')[0]);
  } catch {
    return null;
  }
  if (clean === '/' || clean === '') clean = '/index.html';
  const file = path.resolve(ROOT, '.' + path.posix.normalize(clean));
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) return null;
  return file;
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('method not allowed\n');
    return;
  }

  const file = resolve(req.url || '/');
  if (!file) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('forbidden\n');
    return;
  }

  fs.readFile(file, (error, data) => {
    if (error) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`not found: ${path.relative(ROOT, file)}\n`);
      return;
    }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': data.length,
      // Always show the current file while editing the preview.
      'Cache-Control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Try: PORT=5174 node preview/serve.js`);
    process.exit(1);
  }
  throw error;
});

server.listen(PORT, HOST, () => {
  console.log(`KRISHNA UI preview → http://${HOST}:${PORT}/  (Ctrl+C to stop)`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
