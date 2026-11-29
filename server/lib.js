import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

/* ------------------------------------------------------------------ errors */

export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const bad = (message, code = 'bad_request') => new HttpError(400, code, message);
export const unauthorized = (message = 'ต้องเข้าสู่ระบบก่อน') => new HttpError(401, 'unauthorized', message);
export const forbidden = (message = 'ไม่มีสิทธิ์ใช้งานส่วนนี้') => new HttpError(403, 'forbidden', message);
export const notFound = (message = 'ไม่พบข้อมูล') => new HttpError(404, 'not_found', message);
export const conflict = (message, code = 'conflict') => new HttpError(409, code, message);
export const tooMany = (message, retryAfter = 60) => Object.assign(new HttpError(429, 'rate_limited', message), { retryAfter });

/* -------------------------------------------------------------------- http */

export function json(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(body);
}

export async function readJson(req, limit = 64 * 1024) {
  const type = String(req.headers['content-type'] ?? '');
  if (!type.includes('application/json')) {
    throw new HttpError(415, 'unsupported_media_type', 'ต้องส่งข้อมูลเป็น JSON');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'payload_too_large', 'ข้อมูลใหญ่เกินไป');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed;
  } catch {
    throw bad('รูปแบบ JSON ไม่ถูกต้อง');
  }
}

export function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      /* คุกกี้เข้ารหัสผิดรูป — ข้ามไป */
    }
  }
  return out;
}

export function setCookie(res, name, value, opts = {}) {
  const bits = [`${name}=${encodeURIComponent(value)}`, `Path=${opts.path ?? '/'}`];
  bits.push(`SameSite=${opts.sameSite ?? 'Lax'}`);
  if (opts.httpOnly !== false) bits.push('HttpOnly');
  if (opts.maxAge !== undefined) bits.push(`Max-Age=${Math.floor(opts.maxAge)}`);
  if (opts.secure) bits.push('Secure');
  const prev = res.getHeader('set-cookie');
  const list = prev ? (Array.isArray(prev) ? prev : [prev]) : [];
  list.push(bits.join('; '));
  res.setHeader('set-cookie', list);
}

export function isSecureRequest(req) {
  const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim();
  return proto === 'https' || Boolean(req.socket?.encrypted);
}

export function clientIp(req) {
  // ใช้ X-Forwarded-For เฉพาะเมื่อรันหลัง reverse proxy ที่เราควบคุม (กันการปลอม IP)
  const trustProxy = ['1', 'true', 'yes'].includes(String(process.env.TRUST_PROXY ?? '').toLowerCase());
  if (trustProxy) {
    const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
    if (fwd) return fwd;
  }
  return req.socket?.remoteAddress || 'unknown';
}

/* -------------------------------------------------------------- validation */

export function str(value, { field = 'ค่า', min = 1, max = 200, pattern, trim = true } = {}) {
  if (typeof value !== 'string') throw bad(`${field} ต้องเป็นข้อความ`);
  const out = trim ? value.trim() : value;
  if (out.length < min) throw bad(`${field} ต้องยาวอย่างน้อย ${min} ตัวอักษร`);
  if (out.length > max) throw bad(`${field} ต้องยาวไม่เกิน ${max} ตัวอักษร`);
  if (pattern && !pattern.test(out)) throw bad(`${field} มีรูปแบบไม่ถูกต้อง`);
  // กันข้อความไทยที่พังจากการส่งผ่านโปรแกรมที่ไม่ใช่ UTF-8 (เคยทำให้ชื่อสัตว์เลี้ยงกลายเป็นกล่องสี่เหลี่ยม)
  if (out.includes('�')) throw bad(`${field} มีอักขระที่อ่านไม่ออก ลองพิมพ์ใหม่อีกครั้ง`, 'invalid_encoding');
  return out;
}

export function int(value, { field = 'ค่า', min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(n)) throw bad(`${field} ต้องเป็นจำนวนเต็ม`);
  if (n < min || n > max) throw bad(`${field} ต้องอยู่ระหว่าง ${min} ถึง ${max}`);
  return n;
}

export function num(value, { field = 'ค่า', min = -Infinity, max = Infinity } = {}) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) throw bad(`${field} ต้องเป็นตัวเลข`);
  if (n < min || n > max) throw bad(`${field} ต้องอยู่ระหว่าง ${min} ถึง ${max}`);
  return n;
}

export function oneOf(value, allowed, field = 'ค่า') {
  if (!allowed.includes(value)) throw bad(`${field} ต้องเป็นหนึ่งใน: ${allowed.join(', ')}`);
  return value;
}

export const round2 = (n) => Math.round(n * 100) / 100;

/* ---------------------------------------------------------------- security */

/**
 * รหัสผ่านที่ห้ามใช้ — รหัสตัวอย่างที่เคยแจกในเอกสาร + รหัสที่เดาง่าย
 * (เก็บเป็นตัวพิมพ์เล็กเพื่อเทียบแบบไม่สนตัวพิมพ์)
 */
export const WEAK_PASSWORDS = new Set(
  [
    'admin12345',
    'teacher1234',
    'student1234',
    'password',
    'password1',
    'password123',
    '12345678',
    '123456789',
    '1234567890',
    'qwertyui',
    'qwerty123',
    'focuspet',
    'focuspet123',
    'changeme',
    'letmein1',
    'iloveyou',
    'abcd1234',
    '11111111',
    '00000000',
  ].map((p) => p.toLowerCase()),
);

/**
 * ตรวจความแข็งแรงของรหัสผ่านใหม่ (ใช้ทั้งตอนสมัครและตอนเปลี่ยนรหัส)
 * กฎ: 8–128 ตัว, ไม่อยู่ในรายการรหัสที่ห้ามใช้, ไม่ใช่ตัวอักษรเดียวซ้ำทั้งหมด,
 * ไม่ใช่ชื่อผู้ใช้ของตัวเอง และต้องมีทั้งตัวอักษรและตัวเลขอย่างน้อยอย่างละหนึ่ง
 */
export function assertStrongPassword(password, { username, field = 'รหัสผ่าน' } = {}) {
  const pw = str(password, { field, min: 8, max: 128, trim: false });
  const lower = pw.toLowerCase();
  if (WEAK_PASSWORDS.has(lower)) {
    throw bad('รหัสผ่านนี้ถูกใช้เป็นรหัสตัวอย่าง ห้ามใช้ ตั้งรหัสใหม่ที่คนอื่นเดาไม่ได้', 'weak_password');
  }
  if (/^(.)\1+$/.test(pw)) throw bad('รหัสผ่านต้องไม่เป็นตัวอักษรเดิมซ้ำทั้งหมด', 'weak_password');
  if (!/[a-zA-Z\u0E00-\u0E7F]/.test(pw) || !/\d/.test(pw)) {
    throw bad('รหัสผ่านต้องมีทั้งตัวอักษรและตัวเลข', 'weak_password');
  }
  if (username && lower.includes(String(username).toLowerCase())) {
    throw bad('รหัสผ่านต้องไม่มีชื่อผู้ใช้หรือรหัสประจำตัวอยู่ข้างใน', 'weak_password');
  }
  return pw;
}

/**
 * นโยบายรหัสผ่านของนักเรียน (ผ่อนกว่าบัญชีครู/แอดมิน)
 * กฎ: 6–128 ตัว, ไม่ใช่ตัวอักษรเดียวซ้ำทั้งหมด, ไม่ตรงกับชื่อผู้ใช้/รหัสประจำตัวของตัวเอง
 */
export const STUDENT_PASSWORD_MIN = 6;

export function assertStudentPassword(password, { username, field = 'รหัสผ่าน' } = {}) {
  const pw = str(password, { field, min: STUDENT_PASSWORD_MIN, max: 128, trim: false });
  if (/^(.)\1+$/.test(pw)) throw bad('รหัสผ่านต้องไม่เป็นตัวอักษรเดิมซ้ำทั้งหมด', 'weak_password');
  if (username && pw.toLowerCase() === String(username).toLowerCase()) {
    throw bad('รหัสผ่านต้องไม่เหมือนรหัสประจำตัว', 'weak_password');
  }
  return pw;
}

/** รหัสผ่านชั่วคราวอ่านออกง่าย (ไม่มีตัวที่สับสน เช่น 0/O, 1/l) สำหรับครูแจกนักเรียน */
export function randomPassword(length = 10) {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzACDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  const pool = alphabet + digits;
  const bytes = randomBytes(length * 2);
  let out = '';
  for (let i = 0; out.length < length - 2; i++) out += pool[bytes[i] % pool.length];
  // การันตีว่ามีตัวอักษรและตัวเลขอย่างน้อยอย่างละหนึ่ง (ผ่าน assertStrongPassword แน่นอน)
  out += alphabet[bytes[length] % alphabet.length];
  out += digits[bytes[length + 1] % digits.length];
  return out;
}

export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  try {
    const [scheme, N, saltB64, hashB64] = String(stored).split('$');
    if (scheme !== 'scrypt') return false;
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(hashB64, 'base64');
    const actual = scryptSync(password, salt, expected.length, { N: Number(N), r: 8, p: 1 });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function newToken() {
  return randomBytes(32).toString('base64url');
}

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

/** Tiny in-memory sliding-window rate limiter (per process). */
export class RateLimiter {
  constructor(clock = () => Date.now()) {
    this.clock = clock;
    this.hits = new Map();
  }

  check(key, limit, windowMs) {
    const now = this.clock();
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (list.length >= limit) {
      const retry = Math.ceil((windowMs - (now - list[0])) / 1000);
      throw tooMany('ทำรายการบ่อยเกินไป กรุณารอสักครู่', retry);
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 5000) {
      for (const [k, v] of this.hits) {
        if (!v.some((t) => now - t < windowMs)) this.hits.delete(k);
      }
    }
  }
}
