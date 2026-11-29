import {
  hashPassword,
  verifyPassword,
  assertStrongPassword,
  assertStudentPassword,
  str,
  int,
  bad,
  conflict,
  oneOf,
  unauthorized,
  sha256,
} from '../lib.js';
import { createSession, destroySession, destroyUserSessions, COOKIE_NAME } from '../session.js';
import { SPECIES_IDS, addDefaultSubjects, classFromGradeRoom, ensureClass } from '../game.js';
import { lookupStudent } from '../roster.js';
import { fullTimetableEnabled } from '../timetable.js';
// อ่านสวิตช์โหมดทดสอบจากที่เดียว (server/routes/focus.js) ไม่อ่าน env ซ้ำสองที่
import { TEST_MODE, TEST_MIN_SECONDS } from './focus.js';

const USERNAME = /^[a-zA-Z0-9._-]{3,24}$/;

/** ระดับชั้นที่สมัครได้: ม.1–ม.6 */
export const GRADES = [1, 2, 3, 4, 5, 6];

/**
 * ห้องเรียนจากฟอร์มสมัคร: ชั้น (ม.1–6) + ห้องที่ (1–99) → รหัส M613 / ชื่อ ม.6/13
 * รูปแบบเดียวกับรหัสห้องในทะเบียนนักเรียน ยังรับ classCode แบบเดิมได้ (แอปรุ่นเก่า)
 */
function classFromBody(body) {
  if (body.grade !== undefined || body.room !== undefined) {
    const grade = int(body.grade, { field: 'ชั้น', min: 1, max: 6 });
    const room = int(body.room, { field: 'ห้องที่', min: 1, max: 99 });
    return classFromGradeRoom(grade, room);
  }
  const code = str(body.classCode, { field: 'ชั้นและห้อง', min: 2, max: 24 }).toUpperCase();
  return { code, name: code };
}

/** แอป Android (origin https://localhost) ใช้คุกกี้ข้ามโดเมนไม่ได้ จึงขอ token กลับไปใช้ Bearer */
const wantsToken = (body) => body.client === 'native' || body.client === 'android';

function publicUser(row) {
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    displayName: row.display_name ?? row.displayName,
    classId: row.class_id ?? row.classId ?? null,
    mustChangePassword: Boolean(row.must_change_password ?? row.mustChangePassword ?? false),
  };
}

export default [
  [
    'POST',
    '/api/auth/register',
    async (ctx) => {
      const { db, body, now, ip, req, res } = ctx;
      // ทั้งห้องมักใช้ Wi-Fi โรงเรียนไอพีเดียวกัน จึงเผื่อโควตาต่อไอพีไว้มาก
      ctx.limiter.check(`register:${ip}`, 200, 3600_000);

      const username = str(body.username, {
        field: 'รหัสประจำตัว',
        min: 3,
        max: 24,
        pattern: USERNAME,
      }).toLowerCase();
      const password = assertStudentPassword(body.password, { username, field: 'รหัสผ่าน' });

      // PDPA: ต้องรับทราบประกาศความเป็นส่วนตัวก่อน จึงจะเก็บชื่อ-นามสกุลและรหัสประจำตัวได้
      if (body.consent !== true) {
        throw bad('ต้องอ่านและยอมรับประกาศความเป็นส่วนตัวก่อนสมัคร', 'consent_required');
      }

      // รหัสประจำตัวที่อยู่ในทะเบียน → ชื่อ-นามสกุลและห้องมาจากทะเบียน ไม่ต้องกรอกเอง
      // ไม่อยู่ในทะเบียน → กรอกชื่อ-นามสกุล + ชั้น/ห้องเอง ห้องที่ยังไม่มีในระบบจะถูกสร้างให้
      const roster = lookupStudent(db, username);

      const displayName = roster
        ? roster.name
        : str(body.displayName, { field: 'ชื่อ-นามสกุล', min: 2, max: 40 });
      const room = roster ? { code: roster.classCode, name: roster.className } : classFromBody(body);
      const species = oneOf(body.species ?? 'cat', SPECIES_IDS, 'สัตว์เลี้ยง');
      const petName = str(body.petName ?? 'เจ้าขวดน้อย', { field: 'ชื่อสัตว์เลี้ยง', min: 1, max: 20 });

      const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
      if (exists) throw conflict('ชื่อผู้ใช้นี้ถูกใช้แล้ว', 'username_taken');

      let userId;
      ctx.tx(() => {
        // ห้องนี้ยังไม่มีในระบบ → สร้างให้เลย (อยู่ใน transaction เดียวกับการสร้างบัญชี)
        const klass = ensureClass(db, room, now);
        const hasSubjects = db.prepare('SELECT 1 AS ok FROM subjects WHERE class_id = ? AND active = 1').get(klass.id);
        if (klass.created || !hasSubjects) {
          // ห้องใหม่ต้องมีวิชาให้เก็บขวดได้ทันที ไม่งั้นนักเรียนสมัครแล้วเล่นไม่ได้
          const subjects = addDefaultSubjects(db, klass.id, now);
          ctx.audit(null, 'class.auto_create', { code: room.code, name: room.name, via: 'register', subjects });
        }
        userId = Number(
          db
            .prepare(
              `INSERT INTO users (username, password_hash, role, display_name, class_id, created_at, consent_at, password_changed_at)
               VALUES (?, ?, 'student', ?, ?, ?, ?, ?)`,
            )
            .run(username, hashPassword(password), displayName, klass.id, now, now, now).lastInsertRowid,
        );
        db.prepare(
          'INSERT INTO pets (user_id, name, species, fullness, happiness, decays_at, born_at) VALUES (?, ?, ?, 70, 70, ?, ?)',
        ).run(userId, petName, species, now, now);
        ctx.audit(userId, 'auth.register', { username, classId: klass.id, consent: true });
      });

      const token = createSession(db, userId, { ip, ua: req.headers['user-agent'], now });
      ctx.setAuthCookie(res, token);
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
      return { user: publicUser(user), ...(wantsToken(body) ? { token } : {}) };
    },
  ],

  [
    'POST',
    '/api/auth/login',
    async (ctx) => {
      const { db, body, now, ip, req, res } = ctx;
      const username = str(body.username, { field: 'ชื่อผู้ใช้', min: 1, max: 64 }).toLowerCase();
      const password = str(body.password, { field: 'รหัสผ่าน', min: 1, max: 128, trim: false });

      ctx.limiter.check(`login:${ip}`, 300, 300_000);
      ctx.limiter.check(`login:${ip}:${sha256(username)}`, 8, 300_000);

      const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
      if (!row || row.disabled || !verifyPassword(password, row.password_hash)) {
        throw unauthorized('รหัสประจำตัวหรือรหัสผ่านไม่ถูกต้อง');
      }

      const token = createSession(db, row.id, { ip, ua: req.headers['user-agent'], now });
      ctx.setAuthCookie(res, token);
      ctx.audit(row.id, 'auth.login', { ip });
      return {
        user: publicUser(row),
        mustChangePassword: Boolean(row.must_change_password),
        ...(wantsToken(body) ? { token } : {}),
      };
    },
  ],

  [
    'POST',
    '/api/auth/logout',
    async (ctx) => {
      destroySession(ctx.db, ctx.token);
      ctx.clearAuthCookie(ctx.res);
      return { ok: true };
    },
  ],

  [
    'POST',
    '/api/auth/logout-all',
    async (ctx) => {
      // ออกจากระบบทุกเครื่อง — ใช้เมื่อโทรศัพท์หายหรือสงสัยว่ารหัสผ่านรั่ว
      const user = ctx.requireUser();
      destroyUserSessions(ctx.db, user.id);
      ctx.clearAuthCookie(ctx.res);
      ctx.audit(user.id, 'auth.logout_all', {});
      return { ok: true };
    },
  ],

  [
    'GET',
    '/api/auth/roster',
    async (ctx) => {
      // ให้หน้าสมัครสมาชิกโชว์ชื่อจริงเมื่อพิมพ์รหัสประจำตัว
      ctx.limiter.check(`roster:${ctx.ip}`, 60, 60_000);
      const id = String(ctx.query.id ?? '').trim();
      const hit = lookupStudent(ctx.db, id);
      if (!hit) return { found: false };
      return { found: true, name: hit.name, className: hit.className };
    },
  ],

  [
    'GET',
    '/api/meta',
    async (ctx) => {
      const classes = ctx.db.prepare('SELECT name, code FROM classes ORDER BY name').all();
      return {
        appName: 'FocusPet',
        timezoneOffsetMinutes: Number(process.env.TZ_OFFSET_MINUTES ?? 420),
        privacyUrl: '/privacy.html',
        // แอปใช้ค่านี้ตัดสินว่าจะโชว์เมนู "โหมดทดสอบ" หรือไม่
        testMode: TEST_MODE,
        testMinSeconds: TEST_MIN_SECONDS,
        // ตารางเรียนทดสอบ "เต็มทุกเวลา" (FULL_TIMETABLE=1)
        fullTimetable: fullTimetableEnabled(),
        classes: classes.map((c) => ({ name: c.name, code: c.code })),
      };
    },
  ],

  [
    'POST',
    '/api/auth/password',
    async (ctx) => {
      const user = ctx.requireUser();
      ctx.limiter.check(`password:${user.id}`, 10, 3600_000);
      const current = str(ctx.body.currentPassword, { field: 'รหัสผ่านเดิม', min: 1, max: 128, trim: false });
      const check = user.role === 'student' ? assertStudentPassword : assertStrongPassword;
      const next = check(ctx.body.newPassword, { username: user.username, field: 'รหัสผ่านใหม่' });
      const row = ctx.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
      if (!verifyPassword(current, row.password_hash)) throw unauthorized('รหัสผ่านเดิมไม่ถูกต้อง');
      if (verifyPassword(next, row.password_hash)) throw bad('รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสผ่านเดิม', 'password_reused');

      ctx.db
        .prepare('UPDATE users SET password_hash = ?, must_change_password = 0, password_changed_at = ? WHERE id = ?')
        .run(hashPassword(next), ctx.now, user.id);
      // เปลี่ยนรหัสผ่านแล้วให้เครื่องอื่นหลุดทั้งหมด เหลือเฉพาะเครื่องที่กำลังใช้อยู่
      destroyUserSessions(ctx.db, user.id);
      const token = createSession(ctx.db, user.id, { ip: ctx.ip, ua: ctx.req.headers['user-agent'], now: ctx.now });
      ctx.setAuthCookie(ctx.res, token);
      ctx.audit(user.id, 'auth.password_change', { forced: Boolean(user.mustChangePassword) });
      return { ok: true, ...(wantsToken(ctx.body) ? { token } : {}) };
    },
  ],
];

export { int, COOKIE_NAME };
