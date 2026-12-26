#!/usr/bin/env node
import {
  closeSync,
  createReadStream,
  existsSync,
  fstatSync,
  openSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const DIST_DIR = resolve(ROOT, 'dist');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 4173);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

if (!existsSync(DIST_DIR)) {
  console.error(`Missing build directory: ${DIST_DIR}. Run "npm run build" first.`);
  process.exit(1);
}
const REAL_DIST_DIR = realpathSync(DIST_DIR);

const server = createServer((req, res) => {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  let pathname = '/';
  try {
    const parsed = new URL(req.url || '/', 'http://localhost');
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  let targetPath = resolve(DIST_DIR, relativePath);

  if (targetPath !== DIST_DIR && !targetPath.startsWith(DIST_DIR + sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  // Open first and serve from this descriptor so the path cannot be swapped for a
  // symlink between the containment check and the read. The path may disappear
  // (e.g. a rebuild clearing dist/); any failure is treated as "not found".
  let fd = null;
  let stat = null;
  try {
    fd = openSync(targetPath, 'r');
    stat = fstatSync(fd);
    if (stat.isDirectory()) {
      closeSync(fd);
      fd = null;
      targetPath = resolve(targetPath, 'index.html');
      fd = openSync(targetPath, 'r');
      stat = fstatSync(fd);
    }
    // Containment: the real path must be inside dist/ and must be the same inode we opened.
    const realPath = realpathSync(targetPath);
    const realStat = statSync(realPath);
    if (
      (realPath !== REAL_DIST_DIR && !realPath.startsWith(REAL_DIST_DIR + sep)) ||
      realStat.dev !== stat.dev ||
      realStat.ino !== stat.ino
    ) {
      stat = null;
    }
  } catch {
    stat = null;
  }

  if (!stat || !stat.isFile()) {
    if (fd !== null) closeSync(fd);
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = extname(targetPath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': 'no-store',
  });

  if (method === 'HEAD') {
    closeSync(fd);
    res.end();
    return;
  }

  // The stream owns the descriptor (autoClose). pipeline destroys the file stream when
  // the client aborts and destroys the response when the read fails (headers already sent).
  pipeline(createReadStream(null, { fd, autoClose: true }), res, () => {});
});

server.listen(PORT, HOST, () => {
  console.log(`Serving ${DIST_DIR} at http://${HOST}:${PORT}`);
});

function shutdown() {
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
