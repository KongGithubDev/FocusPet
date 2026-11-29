import http from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { openDb, tx, dayKey } from './db.js';
import { HttpError, json, readJson, parseCookies, setCookie, isSecureRequest, clientIp, RateLimiter, sha256 } from './lib.js';
import { COOKIE_NAME, SESSION_TTL_MS, findSession, touchSession, purgeExpired } from './session.js';
import { startOfDayMs } from './game.js';

import authRoutes from './routes/auth.js';
import focusRoutes from './routes/focus.js';
import gameRoutes from './routes/game.js';
import staffRoutes from './routes/staff.js';
import adminRoutes from './routes/admin.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * CORS: อนุญาตเฉพาะ origin ของแอป (Capacitor ใช้ https://localhost) และโดเมนโรงเรียนที่ตั้งไว้
 * เพิ่มโดเมนได้ด้วย env `ALLOWED_ORIGINS` (คั่นด้วย , เช่น "https://focuspet.example.com")
 * ใช้ Bearer token ไม่ใช่คุกกี้ข้ามโดเมน จึงไม่ต้องส่ง allow-credentials
 */
const DEFAULT_ORIGINS = ['https://localhost', 'http://localhost', 'capacitor://localhost', 'ionic://localhost'];

const ALLOWED_ORIGINS = new Set([
  ...DEFAULT_ORIGINS,
  ...String(process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean),
]);

const CORS_BASE = {
  'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
  'access-control-allow-headers': 'content-type,authorization',
  'access-control-max-age': '600',
  vary: 'origin',
};

/** true = ไม่ต้องตรวจ CORS (คำขอ same-origin หรือไม่ใช่เบราว์เซอร์) */
function isSameOrigin(origin, req) {
  const host = String(req.headers.host ?? '');
  if (!host) return false;
  return origin === `http://${host}` || origin === `https://${host}`;
}

/**
 * ใส่ส่วนหัว CORS ให้คำขอที่มาจาก origin ที่อนุญาต
 * คืน false เมื่อ origin ไม่ได้รับอนุญาต (คำขอข้ามโดเมนจะถูกปฏิเสธ)
 */
function applyCors(req, res) {
  const origin = String(req.headers.origin ?? '').replace(/\/+$/, '');
  if (!origin) return true; // curl / แอปที่ไม่ใช่เบราว์เซอร์ — เบราว์เซอร์ส่ง Origin มาเสมอสำหรับ cross-origin
  if (!ALLOWED_ORIGINS.has(origin) && !isSameOrigin(origin, req)) return false;
  for (const [k, v] of Object.entries(CORS_BASE)) res.setHeader(k, v);
  res.setHeader('access-control-allow-origin', origin);
  return true;
}

/** เส้นทางที่ยังเรียกได้แม้ยังไม่ได้เปลี่ยนรหัสผ่านชั่วคราว */
const PASSWORD_GATE_ALLOW = new Set([
  '/api/auth/password',
  '/api/auth/logout',
  '/api/auth/logout-all',
  '/api/auth/login',
  '/api/auth/roster',
  '/api/me',
  '/api/meta',
]);

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': 'geolocation=(), microphone=(), camera=(), accelerometer=(), gyroscope=()',
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "media-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
};

function compile(routes) {
  return routes.map(([method, path, handler]) => ({
    method,
    handler,
    parts: path.split('/').filter(Boolean).map((p) => (p.startsWith(':') ? { param: p.slice(1) } : p)),
  }));
}

function match(compiled, method, segments) {
  outer: for (const route of compiled) {
    if (route.method !== method) continue;
    if (route.parts.length !== segments.length) continue;
    const params = {};
    for (let i = 0; i < route.parts.length; i++) {
      const part = route.parts[i];
      if (typeof part === 'string') {
        if (part !== segments[i]) continue outer;
      } else {
        try {
          params[part.param] = decodeURIComponent(segments[i]);
        } catch {
          continue outer;
        }
      }
    }
    return { handler: route.handler, params };
  }
  return null;
}

export function createApp({ dbPath, clock = () => Date.now() } = {}) {
  const db = openDb(dbPath);
  const routes = compile([...authRoutes, ...focusRoutes, ...gameRoutes, ...staffRoutes, ...adminRoutes]);
  const limiter = new RateLimiter(clock);
  const gzipCache = new Map();

  const sweeper = setInterval(() => {
    try {
      const now = clock();
      purgeExpired(db, now);
      db.prepare(
        `UPDATE focus_sessions SET state = 'expired', ended_at = ? WHERE state = 'running' AND started_at < ?`,
      ).run(now, now - 6 * 3600_000);
    } catch (err) {
      console.error('[sweeper]', err.message);
    }
  }, 10 * 60_000);
  sweeper.unref?.();

  const server = http.createServer(async (req, res) => {
    const startedAt = process.hrtime.bigint();
    const now = clock();
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);

    try {
      if (req.method === 'HEAD' && url.pathname === '/healthz') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end();
        return;
      }
      if (url.pathname === '/healthz') return json(res, 200, { ok: true, ts: now });

      if (url.pathname.startsWith('/api/')) {
        if (!applyCors(req, res)) {
          throw new HttpError(403, 'origin_not_allowed', 'โดเมนนี้ไม่ได้รับอนุญาตให้เรียก API');
        }
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }
        await handleApi({ req, res, url, now });
        return;
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        serveStatic(req, res, url.pathname, gzipCache);
        return;
      }
      throw new HttpError(405, 'method_not_allowed', 'Method not allowed');
    } catch (err) {
      handleError(res, err, req, url);
    } finally {
      const ms = Number(process.hrtime.bigint() - startedAt) / 1e6;
      if (!res.writableEnded) res.end();
      if (process.env.LOG_REQUESTS !== '0') {
        console.log(`${res.statusCode} ${req.method} ${url.pathname} ${ms.toFixed(1)}ms`);
      }
    }
  });

  async function handleApi({ req, res, url, now }) {
    const segments = url.pathname.split('/').filter(Boolean);
    const found = match(routes, req.method, segments);
    if (!found) throw new HttpError(404, 'not_found', 'ไม่พบ API นี้');

    const cookies = parseCookies(req);
    // แอป Android ส่ง token มาทาง Authorization: Bearer (คุกกี้ข้าม origin ใช้ไม่ได้)
    const authHeader = String(req.headers.authorization ?? '');
    const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
    const token = bearer || cookies[COOKIE_NAME];
    let user = findSession(db, token, now);
    if (user && now - (user.lastSeen ?? 0) > 60_000) {
      touchSession(db, token, now);
    }

    // บังคับเปลี่ยนรหัสผ่านชั่วคราวก่อนใช้งานส่วนอื่น (รหัสที่ครูแจก/รหัสที่รีเซ็ตให้)
    if (user?.mustChangePassword && !PASSWORD_GATE_ALLOW.has(url.pathname)) {
      throw new HttpError(403, 'password_change_required', 'ต้องตั้งรหัสผ่านใหม่ก่อนใช้งาน');
    }

    const ip = clientIp(req);
    const secure = isSecureRequest(req);
    const body =
      req.method === 'POST' || req.method === 'PATCH' || req.method === 'PUT' || req.method === 'DELETE'
        ? await readJson(req)
        : {};

    const ctx = {
      db,
      req,
      res,
      body,
      params: found.params,
      query: Object.fromEntries(url.searchParams),
      now,
      ip,
      token,
      user,
      limiter,
      startOfToday: startOfDayMs(now),
      dayKey: (ms) => dayKey(ms),
      tx: (fn) => tx(db, fn),
      requireUser() {
        if (!user) throw new HttpError(401, 'unauthorized', 'ต้องเข้าสู่ระบบก่อน');
        return user;
      },
      requireStudent() {
        if (!user) throw new HttpError(401, 'unauthorized', 'ต้องเข้าสู่ระบบก่อน');
        if (user.role !== 'student') throw new HttpError(403, 'forbidden', 'ส่วนนี้สำหรับนักเรียนเท่านั้น');
        return user;
      },
      audit(actorId, action, meta) {
        db.prepare('INSERT INTO audit (actor_id, action, meta, created_at) VALUES (?, ?, ?, ?)').run(
          actorId ?? null,
          action,
          meta ? JSON.stringify(meta) : null,
          now,
        );
      },
      setAuthCookie(res_, tokenValue) {
        setCookie(res_, COOKIE_NAME, tokenValue, {
          httpOnly: true,
          sameSite: 'Lax',
          secure,
          maxAge: SESSION_TTL_MS / 1000,
        });
      },
      clearAuthCookie(res_) {
        setCookie(res_, COOKIE_NAME, '', { httpOnly: true, sameSite: 'Lax', secure, maxAge: 0 });
      },
    };

    const result = await found.handler(ctx);
    if (result !== undefined && !res.writableEnded) {
      const { __status, ...payload } = result ?? {};
      json(res, __status ?? 200, payload);
    }
  }

  return {
    server,
    db,
    close() {
      clearInterval(sweeper);
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function serveStatic(req, res, pathname, gzipCache) {
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  rel = normalize(rel);
  if (rel.includes('..') || rel.startsWith('..') || rel.split(/[\\/]/).includes('..')) {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }
  const file = join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + sep) && file !== join(PUBLIC_DIR, 'index.html')) {
    res.writeHead(403);
    res.end();
    return;
  }

  let stat;
  try {
    stat = statSync(file);
  } catch {
    // SPA-ish fallback: unknown paths go to index.html
    if (!extname(pathname)) {
      return serveFile(req, res, join(PUBLIC_DIR, 'index.html'), gzipCache);
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  if (stat.isDirectory()) {
    return serveFile(req, res, join(file, 'index.html'), gzipCache);
  }
  return serveFile(req, res, file, gzipCache);
}

function serveFile(req, res, file, gzipCache) {
  const stat = statSync(file);
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { etag });
    res.end();
    return;
  }
  const ext = extname(file).toLowerCase();
  const type = MIME[ext] ?? 'application/octet-stream';
  const headers = { 'content-type': type, etag, 'cache-control': 'no-cache' };
  // Only hashed/immutable assets would get long cache; keep everything revalidating.

  const acceptsGzip = String(req.headers['accept-encoding'] ?? '').includes('gzip');
  const compressible = ['.html', '.css', '.js', '.json', '.svg', '.txt'].includes(ext);
  if (acceptsGzip && compressible && stat.size > 1024) {
    let cached = gzipCache.get(file);
    if (!cached || cached.mtimeMs !== stat.mtimeMs) {
      cached = { mtimeMs: stat.mtimeMs, body: gzipSync(readFileSync(file), { level: 6 }) };
      gzipCache.set(file, cached);
    }
    res.writeHead(200, { ...headers, 'content-encoding': 'gzip', 'content-length': cached.body.length, vary: 'accept-encoding' });
    res.end(cached.body);
    return;
  }

  const body = readFileSync(file);
  res.writeHead(200, { ...headers, 'content-length': body.length });
  res.end(body);
}

function handleError(res, err, req, url) {
  if (res.writableEnded) return;
  if (err instanceof HttpError) {
    const headers = err.retryAfter ? { 'retry-after': String(err.retryAfter) } : {};
    json(res, err.status, { error: { code: err.code, message: err.message, details: err.details ?? null } }, headers);
    return;
  }
  const ref = sha256(String(Date.now())).slice(0, 8);
  console.error(`[error ${ref}] ${req.method} ${url.pathname}`, err);
  json(res, 500, {
    error: { code: 'internal_error', message: 'ระบบขัดข้องชั่วคราว ลองใหม่อีกครั้งนะ', ref },
  });
}
