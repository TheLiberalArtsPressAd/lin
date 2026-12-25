// Zero-dependency overlay server for LinWeb-Fast.
//
// Lookup order for every static request:
//   1. LinWeb-Fast/overlay/  (our replacement modules and local engine)
//   2. ../奇岩版天堂/website/ (unmodified mirror: all assets, data, world/hud/...)
//
// The mirror is only ever read from; nothing is copied into this project.

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OVERLAY_ROOT = path.join(HERE, 'overlay');
const SITE_ROOT = path.resolve(HERE, '..', '奇岩版天堂', 'website');
// Some map collision region files (e.g. the town regions of m0) are present
// in the mirror's captured ingame files but were not copied into website/.
// Read them in place as a last-resort read-only fallback; nothing is copied.
const EXTRA_ROOTS = [
  path.resolve(HERE, '..', '奇岩版天堂', '.mirror-work', 'ingame', 'capture-2026-12-22T14-01-05-139Z', 'files'),
];

const MIME_TYPES = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.wasm': 'application/wasm',
  '.bin': 'application/octet-stream',
  '.dat': 'application/octet-stream',
}));

const IMMUTABLE_PREFIXES = [
  '/gfx/',
  '/data/maps/',
  '/assets/',
  '/item-icons/',
  '/icon/',
  '/state-icons/',
  '/start-land/',
  '/public-assets/',
  '/honor-card/',
  '/fonts/',
  '/vendor/',
  '/cursor/',
  '/data/bgm35/',
  '/data/snd35/',
  '/data/sfx-wav/',
];
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const REVALIDATE_CACHE_CONTROL = 'no-cache';

function parseArgs(argv) {
  const out = {
    port: Number(process.env.PORT) || 8080,
    host: process.env.HOST || '127.0.0.1',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' || arg === '-p') {
      out.port = Number(argv[++i]);
    } else if (arg.startsWith('--port=')) {
      out.port = Number(arg.slice('--port='.length));
    } else if (arg === '--host') {
      out.host = argv[++i];
    } else if (arg.startsWith('--host=')) {
      out.host = arg.slice('--host='.length);
    } else if (arg === '--help' || arg === '-h') {
      out.help = true;
    }
  }
  if (!Number.isInteger(out.port) || out.port < 0 || out.port > 65535) {
    out.port = 8080;
  }
  return out;
}

function contentTypeFor(filePath) {
  return MIME_TYPES.get(path.extname(filePath).toLowerCase()) || 'application/octet-stream';
}

function cacheControlFor(urlPath) {
  for (const prefix of IMMUTABLE_PREFIXES) {
    if (urlPath.startsWith(prefix)) return IMMUTABLE_CACHE_CONTROL;
  }
  return REVALIDATE_CACHE_CONTROL;
}

const COMPRESSIBLE_TYPE = /^(?:text\/|application\/(?:javascript|json|xml|manifest\+json)|image\/svg\+xml)/;

function pickEncoding(req) {
  const accepted = String(req.headers['accept-encoding'] || '');
  if (/\bbr\b/.test(accepted)) return 'br';
  if (/\bgzip\b/.test(accepted)) return 'gzip';
  return null;
}

function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function candidatesFor(relPath) {
  const out = [
    { candidate: path.join(OVERLAY_ROOT, relPath), root: OVERLAY_ROOT },
    { candidate: path.join(SITE_ROOT, relPath), root: SITE_ROOT },
  ];
  for (const root of EXTRA_ROOTS) out.push({ candidate: path.join(root, relPath), root });
  return out;
}

async function statFile(filePath) {
  try {
    const stat = await fsp.stat(filePath);
    if (stat.isFile()) return stat;
    if (stat.isDirectory()) {
      const index = path.join(filePath, 'index.html');
      const indexStat = await fsp.stat(index);
      if (indexStat.isFile()) return { ...indexStat, resolvedPath: index };
    }
  } catch {
    /* missing */
  }
  return null;
}

// Resolve a URL pathname to a file. Returns { filePath, stat } or null.
async function resolveStatic(urlPath) {
  let rel = urlPath;
  try {
    rel = decodeURIComponent(urlPath);
  } catch {
    return { badRequest: true };
  }
  if (rel.includes('\0') || rel.includes('\\')) return { badRequest: true };
  // Normalize POSIX path and strip leading slashes so path.join stays inside roots.
  const normalizedRel = path.posix.normalize('/' + rel).replace(/^\/+/, '');
  if (normalizedRel.split('/').includes('..')) return { badRequest: true };

  // Directory-style request: try index.html (and "/" -> /index.html).
  const targetRels = [];
  if (rel.endsWith('/') || rel === '') {
    targetRels.push(path.posix.join(normalizedRel, 'index.html'));
  } else {
    targetRels.push(normalizedRel);
    if (!path.posix.extname(normalizedRel)) targetRels.push(path.posix.join(normalizedRel, 'index.html'));
  }

  for (const targetRel of targetRels) {
    for (const { candidate, root } of candidatesFor(targetRel)) {
      if (!isInside(root, candidate)) continue;
      const stat = await statFile(candidate);
      if (stat) {
        return { filePath: stat.resolvedPath || candidate, stat };
      }
    }
  }
  return null;
}

// Clean local stubs for every endpoint the mirror's page calls. They return
// 200/204 JSON (or 404 JSON for admin-only routes) so the client never sees a
// real 405/500, while diagnostics beacons stay quiet.
function apiStub(method, urlPath) {
  const clean = urlPath.split('?')[0];
  if (method === 'OPTIONS') return { status: 204 };
  if (clean === '/api/maint') return { status: 200, body: { maint: false, until: '' } };
  if (clean === '/api/packkey') return { status: 200, body: { k: [1, 1, 1, 1] } };
  if (clean === '/api/clientlog' || clean === '/api/diag' || clean === '/api/vfb') {
    return { status: 204 };
  }
  if (clean === '/api/adsrc') return { status: 200, body: { ok: true } };
  if (clean === '/api/acct' || clean === '/api/forgotpw') {
    return { status: 200, body: { ok: false, why: 'static mirror' } };
  }
  if (clean === '/api/invite') return { status: 200, body: {} };
  if (clean === '/api/promo/click') return { status: 200, body: { ok: true } };
  if (clean === '/api/promo/og') return { status: 200, body: { ok: false } };
  if (clean === '/api/promo/shot') return { status: 200, body: {} };
  if (clean === '/api/guideviews') return { status: 200, body: { n: 0 } };
  const adminRoutes = new Set([
    '/api/cs', '/api/cs-upload', '/api/cs-file', '/api/usdt-admin',
    '/api/usdt-img', '/api/usdt-daily',
  ]);
  if (adminRoutes.has(clean)) return { status: 404, body: { ok: false } };
  return { status: 404, body: { ok: false } };
}

function sendJson(res, status, body, extraHeaders = {}) {
  const data = body === null || body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body), 'utf8');
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(data.length),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  };
  res.writeHead(status, headers);
  res.end(data);
}

function parseRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(String(header).trim());
  if (!match) return { invalid: true };
  let start;
  let end;
  if (match[1] === '' && match[2] === '') return { invalid: true };
  if (match[1] === '') {
    const suffix = Number(match[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? size - 1 : Number(match[2]);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
    return { invalid: true };
  }
  return { start, end: Math.min(end, size - 1) };
}

async function serveStatic(req, res, urlPath, searchParams) {
  const resolved = await resolveStatic(urlPath);
  if (!resolved) {
    // Optional assets the mirror never captured. The live site also answers
    // 404 for these, and the client already has graceful fallbacks:
    //  - minimap ground tiles (/data/maps/m*/mm*_*.png): 204 still fires
    //    <img> onerror so world.js draws its flags-grid fallback, but Chrome
    //    does not log a network error for a 2xx status.
    if (/^\/data\/maps\/m\d+\/mm\d+_\d+\.png$/.test(urlPath)) {
      res.writeHead(204, { 'Cache-Control': 'no-cache' });
      res.end();
      return;
    }
    //  - effect direction metadata (/gfx/<id>.json, requested without ?r=).
    //    look.js falls back to its built-in table when `subs` is empty.
    if (/^\/gfx\/\d+\.json$/.test(urlPath) && !(searchParams && searchParams.has('r'))) {
      sendJson(res, 200, { subs: [] }, { 'Cache-Control': 'no-cache' });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('Not Found');
    return;
  }
  if (resolved.badRequest) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('Bad Request');
    return;
  }

  const { filePath, stat } = resolved;
  const total = stat.size;
  const ext = path.extname(filePath);
  const contentType = (ext === '' && /(^|\/)ways$/.test(urlPath))
    ? 'application/json; charset=utf-8'
    : contentTypeFor(filePath);
  const cacheControl = cacheControlFor(urlPath);
  const etag = `W/"${total.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;

  // Conditional requests: keep no-cache modules/data fresh via cheap 304s.
  const inm = req.headers['if-none-match'];
  const ims = req.headers['if-modified-since'];
  const imsMs = ims ? Date.parse(ims) : NaN;
  const notModified = inm
    ? String(inm).split(',').some((tag) => tag.trim() === etag || tag.trim() === '*')
    : (Number.isFinite(imsMs) && Math.floor(stat.mtimeMs / 1000) <= Math.floor(imsMs / 1000));
  if (notModified) {
    res.writeHead(304, {
      'Cache-Control': cacheControl,
      'ETag': etag,
      'Last-Modified': stat.mtime.toUTCString(),
      'Vary': 'Accept-Encoding',
    });
    res.end();
    return;
  }

  const range = parseRange(req.headers.range, total);
  if (range && range.invalid) {
    res.writeHead(416, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Range': `bytes */${total}`,
      'Cache-Control': 'no-store',
    });
    res.end('Range Not Satisfiable');
    return;
  }

  const start = range ? range.start : 0;
  const end = range ? range.end : total - 1;
  const length = total === 0 ? 0 : end - start + 1;
  const compressible = COMPRESSIBLE_TYPE.test(contentType);
  const encoding = (req.method === 'GET' && !range && length > 1024 && compressible)
    ? pickEncoding(req)
    : null;
  const headers = {
    'Content-Type': contentType,
    'Content-Length': String(length),
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
    'Last-Modified': stat.mtime.toUTCString(),
    'ETag': etag,
    'X-Content-Type-Options': 'nosniff',
  };
  if (compressible) headers['Vary'] = 'Accept-Encoding';
  if (encoding) {
    delete headers['Content-Length'];
    headers['Content-Encoding'] = encoding;
  }
  if (range) {
    headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
  }
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD' || length === 0) {
    res.end();
    return;
  }

  const stream = fs.createReadStream(filePath, { start, end });
  if (encoding) {
    const encoder = encoding === 'br'
      ? zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } })
      : zlib.createGzip({ level: 6 });
    pipeline(stream, encoder, res, (error) => {
      if (error && error.code !== 'ERR_STREAM_PREMATURE_CLOSE' && !res.destroyed) res.destroy();
    });
    return;
  }
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    res.end();
  });
  stream.pipe(res);
}

export function createServer() {
  return http.createServer(async (req, res) => {
    try {
      const method = (req.method || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && method !== 'POST') {
        res.writeHead(405, { Allow: 'GET, HEAD, OPTIONS, POST', 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }
      let url;
      try {
        url = new URL(req.url || '/', 'http://localhost');
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }
      const urlPath = url.pathname;

      if (urlPath === '/api' || urlPath.startsWith('/api/')) {
        // Drain any POST body (beacons/logs) before replying.
        req.resume();
        const stub = apiStub(method, urlPath);
        const extra = {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        };
        if (stub.status === 204) {
          res.writeHead(204, { 'Cache-Control': 'no-store', ...extra });
          res.end();
          return;
        }
        if (method === 'HEAD') {
          const body = stub.body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(stub.body), 'utf8');
          res.writeHead(stub.status, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': String(body.length),
            'Cache-Control': 'no-store',
            ...extra,
          });
          res.end();
          return;
        }
        sendJson(res, stub.status, stub.body ?? null, extra);
        return;
      }

      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD, OPTIONS', 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }
      await serveStatic(req, res, urlPath, url.searchParams);
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      }
      res.end('Internal Server Error');
      console.error('[linweb-fast] request error:', error);
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('Usage: node serve.mjs [--port 8080] [--host 127.0.0.1]');
    process.exit(0);
  }
  if (!fs.existsSync(SITE_ROOT)) {
    console.warn(`[linweb-fast] mirror directory not found: ${SITE_ROOT}`);
  }
  const server = createServer();
  server.on('error', (error) => {
    console.error('[linweb-fast] server error:', error.message);
    process.exitCode = 1;
  });
  server.listen(args.port, args.host, () => {
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : args.port;
    const shownHost = args.host === '127.0.0.1' || args.host === '0.0.0.0' ? 'localhost' : args.host;
    console.log(`[linweb-fast] overlay: ${OVERLAY_ROOT}`);
    console.log(`[linweb-fast] mirror : ${SITE_ROOT}`);
    console.log(`[linweb-fast] listening on http://${shownHost}:${port}/`);
  });
}
