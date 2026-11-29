import { randomUUID } from 'node:crypto';
import { HttpError, bad, conflict, notFound, forbidden, int, str, oneOf, tooMany } from '../lib.js';
import { RULES, loadPet, walletRows, streakFor, sessionsToday } from '../game.js';
import { dayKey, TZ_OFFSET_MINUTES } from '../db.js';
import { effectiveTimetable } from '../timetable.js';

/* ------------------------------------------------------- โหมดทดสอบ (สวิตช์) */

/**
 * โหมดทดสอบ — เปิดได้ด้วยตัวแปรสภาพแวดล้อม `TEST_MODE=1` เท่านั้น
 * อ่านค่าครั้งเดียวตอนโหลดโมดูล (แบบเดียวกับ TRUST_PROXY ใน server/lib.js)
 * ค่าเริ่มต้นคือ "ปิด" เพื่อให้เซิร์ฟเวอร์ของโรงเรียนเข้าถึงเส้นทางทดสอบไม่ได้เลย
 */
export const TEST_MODE = ['1', 'true', 'yes'].includes(String(process.env.TEST_MODE ?? '').toLowerCase());

/** ช่วงเวลาที่ยอมให้ย่อในโหมดทดสอบ (วินาที) */
export const TEST_MIN_SECONDS = 10;
export const TEST_MAX_SECONDS = 600;

/** ธงที่ติดไว้กับเซสชันทดสอบ เพื่อให้ตามล้างทีหลังได้ */
const TEST_FLAG = 'test';

/**
 * อ่าน testSeconds จาก body
 * โหมดทดสอบปิด → คืน null เสมอ (มองข้ามค่าที่ส่งมาเงียบ ๆ ไม่ถือเป็นข้อผิดพลาด)
 * โหมดทดสอบเปิด → ต้องเป็นจำนวนเต็ม 10–600 วินาที ไม่งั้น 400
 */
function readTestSeconds(ctx) {
  if (!TEST_MODE) return null;
  const raw = ctx.body.testSeconds;
  if (raw === undefined || raw === null) return null;
  return int(raw, { field: 'เวลาทดสอบ (วินาที)', min: TEST_MIN_SECONDS, max: TEST_MAX_SECONDS });
}

/** เส้นทางเฉพาะโหมดทดสอบ: นักเรียนเท่านั้น และต้องเปิด TEST_MODE ไว้ด้วย */
function requireTestMode(ctx) {
  const user = ctx.requireStudent();
  if (!TEST_MODE) {
    throw new HttpError(403, 'test_mode_off', 'โหมดทดสอบปิดอยู่บนเซิร์ฟเวอร์นี้');
  }
  return user;
}

/**
 * รวมธงเดิมที่บันทึกไว้ตอน "เริ่ม" เซสชัน เข้ากับธงที่คำนวณได้ตอน "จบ" เซสชัน
 * ถ้าไม่รวม ธง test ที่ติดตอนเริ่มจะถูกเขียนทับหายไป ทำให้ตามล้างข้อมูลทดสอบไม่ได้
 */
function mergeFlags(stored, extra = []) {
  let existing = [];
  try {
    const parsed = stored ? JSON.parse(stored) : [];
    if (Array.isArray(parsed)) existing = parsed.filter((f) => typeof f === 'string');
  } catch {
    existing = [];
  }
  const out = [...existing];
  for (const flag of extra) if (!out.includes(flag)) out.push(flag);
  return out;
}

function loadOwnedSession(ctx, sessionId) {
  const id = str(sessionId, { field: 'รหัสเซสชัน', min: 8, max: 64 });
  const row = ctx.db.prepare('SELECT * FROM focus_sessions WHERE id = ?').get(id);
  if (!row) throw notFound('ไม่พบเซสชันนี้');
  if (row.user_id !== ctx.requireStudent().id) throw forbidden('เซสชันนี้ไม่ใช่ของคุณ');
  return row;
}

function sessionView(row) {
  return {
    id: row.id,
    subjectId: row.subject_id,
    state: row.state,
    startedAt: row.started_at,
    lastBeatAt: row.last_beat_at,
    hiddenAt: row.hidden_at,
    wakeAt: row.wake_at,
    requiredSeconds: row.required_seconds,
    gapSeconds: row.gap_seconds,
    endedAt: row.ended_at,
    flags: row.flags ? JSON.parse(row.flags) : [],
    failReason: row.fail_reason,
    nativeMs: row.native_ms ?? null,
    platform: row.platform ?? null,
  };
}

/* ------------------------------------------------- เริ่มเซสชัน (ใช้ร่วมกัน) */

/**
 * เริ่มเซสชันโฟกัสหลังจาก "รู้วิชาแล้ว"
 * ใช้ร่วมกันระหว่าง POST /api/focus/start (นักเรียนกดเลือกวิชาเอง)
 * และ POST /api/focus/auto (โหมดอัตโนมัติ — เซิร์ฟเวอร์เลือกวิชาให้)
 *
 * options.testSeconds (โหมดทดสอบเท่านั้น) = ใช้เวลานี้แทน focus_seconds ของวิชา
 * และติดธง "test" ไว้ตั้งแต่ตอนเริ่ม เพื่อให้รู้ว่าเป็นรอบทดสอบแม้หลังจบแล้ว
 */
export function startSession(ctx, subject, { testSeconds = null } = {}) {
  const { db, now } = ctx;
  const user = ctx.requireStudent();

  const doneToday = db
    .prepare(
      `SELECT COUNT(*) AS n FROM focus_sessions
        WHERE user_id = ? AND subject_id = ? AND state = 'completed'
          AND ended_at >= ?`,
    )
    .get(user.id, subject.id, ctx.startOfToday);
  if (doneToday.n >= subject.daily_cap) {
    throw tooMany(`วันนี้เก็บขวดของวิชา${subject.name}ครบ ${subject.daily_cap} ขวดแล้ว พรุ่งนี้มาต่อนะ`, 600);
  }

  const existing = db
    .prepare(`SELECT * FROM focus_sessions WHERE user_id = ? AND state = 'running'`)
    .get(user.id);
  if (existing) {
    db.prepare(
      `UPDATE focus_sessions SET state = 'cancelled', ended_at = ?, fail_reason = 'restarted' WHERE id = ?`,
    ).run(now, existing.id);
  }

  const id = randomUUID();
  const required = testSeconds ?? subject.focus_seconds;
  const flags = testSeconds ? JSON.stringify([TEST_FLAG]) : null;
  db.prepare(
    `INSERT INTO focus_sessions (id, user_id, subject_id, state, started_at, last_beat_at, required_seconds, flags, ip, ua)
     VALUES (?, ?, ?, 'running', ?, ?, ?, ?, ?, ?)`,
  ).run(id, user.id, subject.id, now, now, required, flags, ctx.ip, (ctx.req.headers['user-agent'] ?? '').slice(0, 200));

  return {
    session: {
      id,
      subjectId: subject.id,
      subjectName: subject.name,
      requiredSeconds: required,
      startedAt: now,
    },
    bottlesTodayForSubject: doneToday.n,
    dailyCap: subject.daily_cap,
  };
}

/* ------------------------------------------- โหมดอัตโนมัติ: เลือกวิชาให้เอง */

/** แปลง "HH:MM" เป็นจำนวนนาทีนับจากเที่ยงคืน (คืน null เมื่อรูปแบบไม่ถูกต้อง) */
function minutesOfDay(hhmm) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm ?? ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * เวลา "ตามเวลาโรงเรียน" — คิดจาก TZ_OFFSET_MINUTES เสมอ
 * ห้ามใช้ timezone ของเครื่องเซิร์ฟเวอร์ เพราะเซิร์ฟเวอร์อาจรันที่ UTC
 */
function schoolClock(now) {
  const shifted = new Date(now + TZ_OFFSET_MINUTES * 60_000);
  return { weekday: shifted.getUTCDay(), minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes() };
}

/** คาบที่กำลังเรียนอยู่ของห้องนี้ + ช่องวิชาในคาบนั้น (null = ไม่มีตาราง หรือยังไม่เข้าคาบ) */
/**
 * โหมดอัตโนมัติควรทำงาน "เฉพาะในคาบเรียน" เท่านั้น
 * ไม่งั้นนักเรียนวางเครื่องปิดจอทิ้งไว้ตอนกลางคืนก็เก็บขวดได้จนเต็มโควตาวัน
 *
 * ห้องที่ยังไม่มีตารางเรียนในระบบจะปล่อยผ่าน (ไม่งั้นโหมดอัตโนมัติใช้ไม่ได้เลย)
 * ปิดกฎนี้ได้ด้วย AUTO_REQUIRE_CLASS=0 ถ้าโรงเรียนอยากให้เก็บนอกคาบได้
 * หมายเหตุ: การกด "เริ่มโฟกัส" เองไม่ติดกฎนี้ เพราะนักเรียนตั้งใจกดเอง
 */
export const AUTO_REQUIRE_CLASS = !['0', 'false', 'no'].includes(
  String(process.env.AUTO_REQUIRE_CLASS ?? '').toLowerCase(),
);

/**
 * ช่วงผ่อนผันรอบคาบเรียน (นาที) — ปิดจอระหว่างเปลี่ยนคาบหรือหลังหมดคาบไม่นาน ยังนับวิชาตามตาราง
 * ตั้งได้ด้วย PERIOD_GRACE_MINUTES (0 = ปิด ต้องอยู่ในช่วงคาบพอดีเท่านั้น)
 */
export const PERIOD_GRACE_MINUTES = (() => {
  const n = Number(process.env.PERIOD_GRACE_MINUTES ?? 15);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), 120) : 15;
})();

/** ห้องนี้มีตารางเรียนในระบบแล้วหรือยัง */
function hasTimetable(ctx, classId) {
  return Boolean(effectiveTimetable(ctx.db, classId));
}

function currentPeriod(ctx, classId) {
  const data = effectiveTimetable(ctx.db, classId)?.data;
  if (!data) return null;
  const { weekday, minutes } = schoolClock(ctx.now);
  const periods = (Array.isArray(data?.periods) ? data.periods : [])
    .map((p) => ({ p, start: minutesOfDay(p?.start), end: minutesOfDay(p?.end) }))
    .filter((x) => x.start !== null && x.end !== null);
  const day = (Array.isArray(data?.days) ? data.days : []).find((d) => Number(d?.day) === weekday);
  // วันที่ไม่มีในตาราง (เช่น เสาร์-อาทิตย์) = ไม่มีเรียน
  if (!day) return null;
  const slotOf = (x) => day?.slots?.[String(x.p.no)] ?? null;

  let hit = periods.find((x) => minutes >= x.start && minutes < x.end);
  let late = false;
  if (!hit && PERIOD_GRACE_MINUTES > 0) {
    // เลยเวลาคาบไปแล้วไม่นาน (ช่วงเปลี่ยนคาบ 5 นาที / ครูสอนเลยเวลา) → ยังนับเป็นคาบเรียน
    // คาบที่กำลังจะเริ่มมาก่อน เพราะเวลาโฟกัสส่วนใหญ่จะตกอยู่ในคาบนั้น
    // ถ้าไม่มีคาบถัดไป ใช้คาบที่เพิ่งจบ — เฉพาะคาบที่มีวิชาในตารางของวันนี้
    const withSlot = periods.filter((x) => slotOf(x));
    hit =
      withSlot.find((x) => x.start > minutes && x.start - minutes <= PERIOD_GRACE_MINUTES) ??
      withSlot
        .filter((x) => minutes >= x.end && minutes - x.end < PERIOD_GRACE_MINUTES)
        .sort((a, b) => b.end - a.end)[0];
    late = Boolean(hit);
  }
  if (!hit) return null;
  const slot = slotOf(hit);
  const period = hit.p;
  return {
    view: { no: period.no, start: period.start, end: period.end, code: slot?.code ?? null, ...(late ? { grace: true } : {}) },
    slot,
  };
}

/** จำนวนขวดของวิชานี้ที่เก็บได้แล้ววันนี้ (ใช้เทียบกับ daily_cap) */
function completedToday(ctx, userId, subjectId) {
  return ctx.db
    .prepare(
      `SELECT COUNT(*) AS n FROM focus_sessions
        WHERE user_id = ? AND subject_id = ? AND state = 'completed' AND ended_at >= ?`,
    )
    .get(userId, subjectId, ctx.startOfToday).n;
}

/** วิชาในห้องที่นักเรียน "เพิ่งทำเสร็จหรือเพิ่งเริ่ม" ล่าสุด และยังมีโควตาเหลือ */
function recentSubject(ctx, userId, byId, roomLeft) {
  const rows = ctx.db
    .prepare(
      `SELECT subject_id FROM focus_sessions
        WHERE user_id = ?
        ORDER BY MAX(started_at, COALESCE(ended_at, started_at)) DESC, started_at DESC
        LIMIT 200`,
    )
    .all(userId);
  for (const row of rows) {
    const subject = byId.get(row.subject_id);
    if (subject && roomLeft(subject) > 0) return subject;
  }
  return null;
}

/**
 * เลือกวิชาที่โหมดอัตโนมัติควรใช้ "ตอนนี้"
 * ลำดับ: body (ถ้าส่งมาและเป็นวิชาของห้องตัวเอง) → timetable → recent → first
 * ทุกชั้นต้องยังมีโควตาขวดของวันนี้เหลือ ถ้าไม่เหลือจะข้ามไปชั้นถัดไป
 */
function resolveAutoSubject(ctx, user, bodySubjectId = null) {
  const subjects = ctx.db
    .prepare('SELECT * FROM subjects WHERE class_id = ? AND active = 1 ORDER BY id')
    .all(user.classId);
  const byId = new Map(subjects.map((s) => [s.id, s]));
  const roomLeft = (subject) => subject.daily_cap - completedToday(ctx, user.id, subject.id);
  const pick = (subject, source) => {
    if (!subject) return null;
    const capLeft = roomLeft(subject);
    return capLeft > 0 ? { subject, source, capLeft } : null;
  };

  const current = currentPeriod(ctx, user.classId);
  // อยู่ในคาบเรียนถือเป็น "inClass" เสมอ แม้คาบนั้นจะยังไม่ผูกกับวิชาในระบบ
  const base = { inClass: Boolean(current), period: current?.view ?? null };

  if (!subjects.length) return { ...base, subject: null, source: 'none', reason: 'no_subjects', dailyCapLeft: 0 };

  // อยู่ในคาบที่ตารางผูกกับวิชาในระบบ → ขวดต้องเข้าวิชานั้นเท่านั้น (เลือกวิชาอื่นไม่ได้)
  const scheduled = current?.slot?.subjectId ? byId.get(current.slot.subjectId) : null;
  if (scheduled) {
    const hit = pick(scheduled, 'timetable');
    if (hit) return { ...base, subject: hit.subject, source: 'timetable', reason: null, dailyCapLeft: hit.capLeft, locked: true };
    return { ...base, subject: null, source: 'none', reason: 'daily_cap_reached', dailyCapLeft: 0, locked: true, lockedSubject: scheduled };
  }

  const found =
    (bodySubjectId ? pick(byId.get(bodySubjectId), 'body') : null) ??
    pick(recentSubject(ctx, user.id, byId, roomLeft), 'recent') ??
    pick(
      subjects.find((s) => roomLeft(s) > 0),
      'first',
    );

  if (!found) return { ...base, subject: null, source: 'none', reason: 'daily_cap_reached', dailyCapLeft: 0 };
  return { ...base, subject: found.subject, source: found.source, reason: null, dailyCapLeft: found.capLeft };
}

/** รูปร่างคำตอบของ GET /api/focus/suggest (คีย์ครบทุกครั้งเพื่อให้แอป Android อ่านง่าย) */
function suggestView(resolved, { canAutoStart = true } = {}) {
  return {
    subjectId: resolved.subject?.id ?? null,
    subjectName: resolved.subject?.name ?? null,
    source: resolved.source,
    period: resolved.period,
    dailyCapLeft: resolved.dailyCapLeft,
    focusSeconds: resolved.subject?.focus_seconds ?? null,
    inClass: resolved.inClass,
    // โหมดอัตโนมัติเริ่มให้ตอนนี้ได้ไหม (นอกคาบเรียนจะเป็น false)
    canAutoStart: canAutoStart && Boolean(resolved.subject),
    // true = ตอนนี้อยู่ในคาบตามตาราง ต้องโฟกัสวิชานี้เท่านั้น
    locked: Boolean(resolved.locked),
    lockedSubjectName: resolved.lockedSubject?.name ?? null,
    reason: resolved.reason,
  };
}

export default [
  [
    'POST',
    '/api/focus/start',
    async (ctx) => {
      const { db } = ctx;
      const user = ctx.requireStudent();
      ctx.limiter.check(`focus:start:${user.id}`, 30, 3600_000);

      if (!user.classId) throw bad('บัญชีนี้ยังไม่ถูกจัดเข้าห้องเรียน', 'no_class');
      const subjectId = int(ctx.body.subjectId, { field: 'วิชา', min: 1 });
      const subject = db
        .prepare('SELECT * FROM subjects WHERE id = ? AND class_id = ? AND active = 1')
        .get(subjectId, user.classId);
      if (!subject) throw notFound('ไม่พบวิชานี้ในห้องเรียนของคุณ');

      // ในคาบเรียนตามตาราง → ต้องเป็นวิชาของคาบนั้นเท่านั้น
      const resolved = resolveAutoSubject(ctx, user);
      if (resolved.locked) {
        const scheduled = resolved.subject ?? resolved.lockedSubject;
        if (scheduled.id !== subject.id) {
          throw Object.assign(
            conflict(`ตอนนี้เป็นคาบวิชา${scheduled.name} ขวดต้องเก็บเข้าวิชานี้`, 'timetable_subject'),
            { details: { subjectId: scheduled.id, subjectName: scheduled.name } },
          );
        }
      }

      return startSession(ctx, subject, { testSeconds: readTestSeconds(ctx) });
    },
  ],

  [
    'GET',
    '/api/focus/suggest',
    async (ctx) => {
      // บอกว่า "ถ้าปิดจอตอนนี้จะเก็บขวดให้วิชาอะไร" โดยยังไม่เริ่มเซสชัน
      const user = ctx.requireStudent();
      if (!user.classId) throw bad('บัญชีนี้ยังไม่ถูกจัดเข้าห้องเรียน', 'no_class');
      const resolved = resolveAutoSubject(ctx, user);
      const blockedByClock = AUTO_REQUIRE_CLASS && !resolved.inClass && hasTimetable(ctx, user.classId);
      return suggestView(resolved, { canAutoStart: !blockedByClock });
    },
  ],

  [
    'POST',
    '/api/focus/auto',
    async (ctx) => {
      // โหมดอัตโนมัติ: แอปบนมือถือยิงครั้งเดียวตอนจอดับ เซิร์ฟเวอร์เลือกวิชาให้เอง
      const user = ctx.requireStudent();
      // ใช้โควตาเดียวกับ /api/focus/start (30 ครั้ง/ชม.) กันแอปที่วนยิงถี่เกินไป
      ctx.limiter.check(`focus:start:${user.id}`, 30, 3600_000);
      if (!user.classId) throw bad('บัญชีนี้ยังไม่ถูกจัดเข้าห้องเรียน', 'no_class');

      const wanted =
        ctx.body.subjectId === undefined || ctx.body.subjectId === null
          ? null
          : int(ctx.body.subjectId, { field: 'วิชา', min: 1 });
      // ตรวจก่อนเลือกวิชา เพื่อให้ค่า testSeconds ที่ผิดได้ 400 เสมอ ไม่ใช่ 429 จากโควตา
      const testSeconds = readTestSeconds(ctx);

      const resolved = resolveAutoSubject(ctx, user, wanted);

      // นอกคาบเรียน → ไม่เริ่มให้ (ดู AUTO_REQUIRE_CLASS)
      if (AUTO_REQUIRE_CLASS && !resolved.inClass && hasTimetable(ctx, user.classId)) {
        throw Object.assign(
          new HttpError(
            409,
            'outside_class_hours',
            'ตอนนี้ไม่ใช่คาบเรียนตามตารางของห้อง โหมดอัตโนมัติจะเริ่มให้เองเมื่อถึงคาบ',
          ),
          { retryAfter: 900 },
        );
      }

      if (!resolved.subject) {
        if (resolved.reason === 'no_subjects') {
          throw new HttpError(404, 'no_subjects', 'ห้องเรียนของคุณยังไม่มีวิชาที่เปิดให้เก็บขวด');
        }
        throw Object.assign(
          new HttpError(429, 'daily_cap_reached', 'วันนี้เก็บขวดครบโควตาทุกวิชาแล้ว พรุ่งนี้มาต่อนะ'),
          { retryAfter: 600 },
        );
      }

      return {
        ...startSession(ctx, resolved.subject, { testSeconds }),
        source: resolved.source,
        inClass: resolved.inClass,
        period: resolved.period,
      };
    },
  ],

  [
    'POST',
    '/api/focus/beat',
    async (ctx) => {
      const { db, now } = ctx;
      const row = loadOwnedSession(ctx, ctx.body.sessionId);
      if (row.state !== 'running') return { ok: false, state: row.state, session: sessionView(row) };

      const phase = oneOf(ctx.body.phase ?? 'visible', ['visible', 'hidden'], 'สถานะหน้าจอ');
      if (phase === 'visible') {
        // หน้าจอยังตื่นอยู่ → เลื่อนเวลา "เริ่มหลับ" ไปเรื่อย ๆ (ห้ามนับเวลาที่หน้าจอเปิด)
        db.prepare('UPDATE focus_sessions SET last_beat_at = ?, beat_count = beat_count + 1 WHERE id = ?').run(now, row.id);
      } else if (!row.hidden_at) {
        db.prepare('UPDATE focus_sessions SET hidden_at = ? WHERE id = ?').run(now, row.id);
      }

      const fresh = db.prepare('SELECT * FROM focus_sessions WHERE id = ?').get(row.id);
      return {
        ok: true,
        session: sessionView(fresh),
        gapMs: now - fresh.last_beat_at,
        requiredMs: fresh.required_seconds * 1000,
      };
    },
  ],

  [
    'POST',
    '/api/focus/wake',
    async (ctx) => {
      // ยิงทันทีที่หน้าจอตื่น (ทั้ง beacon และ fetch) เพื่อบันทึก "เวลาตื่น" ฝั่งเซิร์ฟเวอร์
      // ถ้าหน้าจอถูกล็อกกลับไปอย่างรวดเร็ว คำขอนี้จะยังถูกส่งถึง ทำให้จับเวลาได้ถูกต้อง
      const row = loadOwnedSession(ctx, ctx.body.sessionId);
      if (row.state !== 'running') return { ok: false, state: row.state, session: sessionView(row) };
      if (row.wake_at) return { ok: true, wakeAt: row.wake_at, alreadyRecorded: true };
      ctx.db.prepare('UPDATE focus_sessions SET wake_at = ? WHERE id = ?').run(ctx.now, row.id);
      return { ok: true, wakeAt: ctx.now, alreadyRecorded: false };
    },
  ],

  [
    'POST',
    '/api/focus/complete',
    async (ctx) => {
      const { db, now } = ctx;
      const user = ctx.requireStudent();
      const row = loadOwnedSession(ctx, ctx.body.sessionId);
      if (row.state === 'completed') {
        const subject = db.prepare('SELECT name FROM subjects WHERE id = ?').get(row.subject_id);
        return {
          ok: true,
          duplicate: true,
          reward: { bottles: row.reward_bottles, treats: 0, subjectName: subject?.name ?? '', minutesFocused: Math.floor((row.gap_seconds ?? 0) / 60) },
          wallet: walletRows(db, user.id),
          pet: loadPet(db, user.id, now),
          streak: streakFor(db, user.id, now),
        };
      }
      if (row.state !== 'running') {
        throw conflict('เซสชันนี้จบไปแล้ว', 'session_finished');
      }

      // จุดตัดสินคือ "เวลาที่หน้าจอตื่นครั้งแรก" (บันทึกโดยเซิร์ฟเวอร์) ไม่ใช่เวลาที่ request มาถึง
      const measuredAt = row.wake_at ?? now;
      const serverGapMs = measuredAt - row.last_beat_at;
      const elapsedMs = measuredAt - row.started_at;
      const requiredMs = row.required_seconds * 1000;
      const flags = [];

      // จอปิดไปนานเท่าไร นักเรียนก็วัดได้เอง — ใช้ค่าที่น้อยกว่าระหว่างสองฝั่ง
      // ช่วงที่ heartbeat ขาด (เน็ตหลุด/แท็บถูกพัก) จึงไม่ถูกนับเป็นเวลาโฟกัส
      const claimedMs = Number(ctx.body.hiddenMs);
      const hasClaim = Number.isFinite(claimedMs) && claimedMs > 0;

      // แอป Android วัดเวลาจอดับเองจากฝั่งระบบ (elapsedRealtime) แม่นกว่ามาก
      const nativeMs = Number(ctx.body.nativeMs);
      const hasNative = Number.isFinite(nativeMs) && nativeMs > 0;
      const platform = typeof ctx.body.platform === 'string' ? ctx.body.platform.slice(0, 12) : null;
      let clientFault = typeof ctx.body.clientFault === 'string' ? ctx.body.clientFault.slice(0, 24) : null;

      let gapMs = hasClaim ? Math.min(serverGapMs, claimedMs + 5_000) : serverGapMs;
      if (hasNative) {
        // heartbeat ขาดได้บ่อยตอนจอดับ (WebView ถูกพัก) จึงเผื่อช่วงห่าง 12 วินาที
        gapMs = Math.min(serverGapMs, nativeMs + 12_000);
        if (serverGapMs - nativeMs > 60_000) flags.push('native_mismatch');
      }
      if (!hasNative && hasClaim && claimedMs + 2_000 < serverGapMs) flags.push('client_limited');
      if (!hasNative && !hasClaim) flags.push('no_client_claim');
      if (!hasNative && row.beat_count < 2) flags.push('low_beats');

      // แอปแจ้งเองว่าโดนขัดจังหวะ (สลับแอป / ปลดล็อกก่อนเวลา) → ขวดแตกทันที
      // เวลาที่แอปอ้างว่าจอดับ มากกว่าเวลาที่ผ่านไปจริงตั้งแต่เริ่มเซสชัน = ค่าผิดปกติ ให้ครูตรวจ
      if (hasNative && nativeMs > elapsedMs + 15_000) flags.push('native_implausible');
      // ครบเวลาแล้วค่อยตื่น ไม่ถือว่าขวดแตก
      if (clientFault && gapMs >= requiredMs) clientFault = null;
      if (clientFault) {
        failTheSession(ctx, row, { reason: clientFault, gapMs, flags: [...flags, clientFault], nativeMs, platform });
        return {
          ok: false,
          reason: clientFault,
          gapSeconds: Math.floor(gapMs / 1000),
          remainingSeconds: Math.max(0, Math.ceil((requiredMs - gapMs) / 1000)),
          requiredSeconds: row.required_seconds,
          message:
            clientFault === 'app_switch'
              ? 'สลับไปแอปอื่นระหว่างโฟกัส ขวดแตก! เริ่มนับใหม่เลย'
              : 'ปลดล็อกหน้าจอก่อนครบเวลา ขวดแตก! เริ่มนับใหม่เลย',
        };
      }

      const clientHiddenAt = Number(ctx.body.clientHiddenAt);
      if (Number.isFinite(clientHiddenAt) && clientHiddenAt > 0 && row.last_beat_at - clientHiddenAt > RULES.staleBeatMs) {
        // client อ้างว่าเพิ่งปิดจอ แต่ server ไม่ได้ยินสัญญาณมาก่อนหน้านั้น = สัญญาณขาด/ถูกตัด
        flags.push('stale_beat');
      }
      if (gapMs > RULES.maxGapSeconds * 1000) {
        failTheSession(ctx, row, { reason: 'too_long', gapMs, flags: [...flags, 'too_long'], nativeMs, platform });
        throw conflict('ปล่อยทิ้งไว้นานเกินไป เริ่มเซสชันใหม่นะ', 'too_long');
      }

      if (gapMs < requiredMs) {
        failTheSession(ctx, row, { reason: 'too_early', gapMs, flags, nativeMs, platform });
        return {
          ok: false,
          reason: 'too_early',
          gapSeconds: Math.floor(gapMs / 1000),
          remainingSeconds: Math.ceil((requiredMs - gapMs) / 1000),
          requiredSeconds: row.required_seconds,
          message: `หน้าจอตื่นก่อนครบ ${Math.round(row.required_seconds / 60)} นาที ขวดแตก! เริ่มนับใหม่เลย`,
        };
      }

      if (elapsedMs < requiredMs) {
        failTheSession(ctx, row, { reason: 'too_early', gapMs, flags, nativeMs, platform });
        return { ok: false, reason: 'too_early', gapSeconds: Math.floor(gapMs / 1000), requiredSeconds: row.required_seconds };
      }

      return awardSession(ctx, row, { gapMs, flags, nativeMs: hasNative ? nativeMs : null, platform });
    },
  ],

  [
    'POST',
    '/api/focus/cancel',
    async (ctx) => {
      const row = loadOwnedSession(ctx, ctx.body.sessionId);
      if (row.state === 'running') {
        const reason = str(ctx.body.reason ?? 'manual', { field: 'เหตุผล', min: 1, max: 40 });
        ctx.db
          .prepare(`UPDATE focus_sessions SET state = 'cancelled', ended_at = ?, fail_reason = ? WHERE id = ?`)
          .run(ctx.now, reason, row.id);
      }
      return { ok: true };
    },
  ],

  [
    'GET',
    '/api/focus/active',
    async (ctx) => {
      const user = ctx.requireStudent();
      const row = ctx.db
        .prepare(`SELECT * FROM focus_sessions WHERE user_id = ? AND state = 'running' ORDER BY started_at DESC`)
        .get(user.id);
      if (!row) return { session: null };
      if (ctx.now - row.started_at > RULES.staleSessionMs) {
        ctx.db.prepare(`UPDATE focus_sessions SET state = 'expired', ended_at = ? WHERE id = ?`).run(ctx.now, row.id);
        return { session: null };
      }
      return { session: sessionView(row), gapMs: ctx.now - row.last_beat_at, requiredMs: row.required_seconds * 1000 };
    },
  ],

  [
    'POST',
    '/api/focus/test/finish',
    async (ctx) => {
      // โหมดทดสอบ: ปิดเซสชันที่กำลังวิ่งเป็น "สำเร็จ" ทันที เหมือนจอดับครบเวลาจริง
      const user = requireTestMode(ctx);
      const row = ctx.db
        .prepare(`SELECT * FROM focus_sessions WHERE user_id = ? AND state = 'running' ORDER BY started_at DESC`)
        .get(user.id);
      if (!row) throw new HttpError(404, 'no_active_session', 'ยังไม่มีเซสชันที่กำลังโฟกัสอยู่');

      // นับว่าหน้าจอดับครบตามเวลาที่ตั้งไว้พอดี → รางวัลเท่ากับ /api/focus/complete ที่สำเร็จ
      return awardSession(ctx, row, {
        gapMs: row.required_seconds * 1000,
        flags: [TEST_FLAG],
        action: 'focus.test_finish',
      });
    },
  ],

  [
    'POST',
    '/api/focus/test/cleanup',
    async (ctx) => {
      // โหมดทดสอบ: ล้างร่องรอยของรอบทดสอบ "ของบัญชีตัวเองเท่านั้น"
      const user = requireTestMode(ctx);
      const { db } = ctx;
      // flags เก็บเป็นสตริง JSON array จึงค้นด้วย LIKE '%"test"%' และบังคับ user_id ทุกคำสั่ง
      const ids = db
        .prepare(`SELECT id FROM focus_sessions WHERE user_id = ? AND flags LIKE '%"${TEST_FLAG}"%'`)
        .all(user.id)
        .map((r) => r.id);

      let bottles = 0;
      ctx.tx(() => {
        for (const id of ids) {
          bottles += db
            .prepare('SELECT COALESCE(SUM(delta), 0) AS n FROM xp_ledger WHERE user_id = ? AND ref = ?')
            .get(user.id, id).n;
          db.prepare('DELETE FROM xp_ledger WHERE user_id = ? AND ref = ?').run(user.id, id);
          db.prepare('DELETE FROM treat_ledger WHERE user_id = ? AND ref = ?').run(user.id, id);
          db.prepare('DELETE FROM focus_sessions WHERE id = ? AND user_id = ?').run(id, user.id);
        }
        ctx.audit(user.id, 'focus.test_cleanup', { sessions: ids.length, bottles });
      });

      return { ok: true, sessions: ids.length, bottles };
    },
  ],

  [
    'GET',
    '/api/focus/history',
    async (ctx) => {
      const user = ctx.requireStudent();
      const limit = Math.min(50, Math.max(1, Number(ctx.query.limit ?? 20) || 20));
      const rows = ctx.db
        .prepare(
          `SELECT s.*, sub.name AS subject_name FROM focus_sessions s
             JOIN subjects sub ON sub.id = s.subject_id
            WHERE s.user_id = ? ORDER BY s.started_at DESC LIMIT ?`,
        )
        .all(user.id, limit);
      return {
        items: rows.map((r) => ({
          ...sessionView(r),
          subjectName: r.subject_name,
          day: dayKey(r.started_at),
        })),
      };
    },
  ],
];

/**
 * ปิดเซสชันเป็น "สำเร็จ" พร้อมจ่ายรางวัล (ขวด + ขนม) และบันทึกบัญชีแยกประเภท
 * ใช้ร่วมกันระหว่าง POST /api/focus/complete และ POST /api/focus/test/finish
 * เพื่อให้โหมดทดสอบได้รางวัลและข้อมูลเหมือนรอบจริงทุกอย่าง ต่างแค่ชื่อ action ใน audit
 */
function awardSession(ctx, row, { gapMs, flags = [], nativeMs = null, platform = null, action = 'focus.complete' }) {
  const { db, now } = ctx;
  const user = ctx.requireStudent();
  const subject = db.prepare('SELECT * FROM subjects WHERE id = ?').get(row.subject_id);
  const streak = streakFor(db, user.id, now);
  const bottles = RULES.bottlePerSession;
  let treats = RULES.treatPerSession;
  if (streak.current >= 7) treats += RULES.streakBonus7;
  else if (streak.current >= 3) treats += RULES.streakBonus3;

  // รวมธงเดิม (เช่น "test" ที่ติดตอนเริ่ม) เข้ากับธงที่คำนวณได้ตอนนี้ ห้ามเขียนทับ
  const finalFlags = mergeFlags(row.flags, flags);
  const gapSeconds = Math.floor(gapMs / 1000);
  const hasNative = Number.isFinite(nativeMs) && nativeMs > 0;

  ctx.tx(() => {
    db.prepare(
      `UPDATE focus_sessions SET state = 'completed', ended_at = ?, gap_seconds = ?, reward_bottles = ?, flags = ?,
                                native_ms = ?, platform = ?
        WHERE id = ?`,
    ).run(
      now,
      gapSeconds,
      bottles,
      finalFlags.length ? JSON.stringify(finalFlags) : null,
      hasNative ? Math.floor(nativeMs) : null,
      platform ?? null,
      row.id,
    );
    db.prepare(
      `INSERT INTO xp_ledger (user_id, subject_id, delta, reason, ref, created_at) VALUES (?, ?, ?, 'focus', ?, ?)`,
    ).run(user.id, row.subject_id, bottles, row.id, now);
    db.prepare(`INSERT INTO treat_ledger (user_id, delta, reason, ref, created_at) VALUES (?, ?, 'focus', ?, ?)`).run(
      user.id,
      treats,
      row.id,
      now,
    );
    ctx.audit(user.id, action, { subjectId: row.subject_id, gapSeconds, bottles, flags: finalFlags });
  });

  const todayCount = db
    .prepare(
      `SELECT COUNT(*) AS n FROM focus_sessions WHERE user_id = ? AND subject_id = ? AND state = 'completed' AND ended_at >= ?`,
    )
    .get(user.id, row.subject_id, ctx.startOfToday).n;

  return {
    ok: true,
    reward: {
      bottles,
      treats,
      subjectName: subject.name,
      minutesFocused: Math.floor(gapMs / 60_000),
      flagCount: finalFlags.length,
    },
    wallet: walletRows(db, user.id),
    pet: loadPet(db, user.id, now),
    streak: streakFor(db, user.id, now),
    today: { subjectSessions: todayCount, dailyCap: subject.daily_cap },
  };
}

function failTheSession(ctx, row, { reason, gapMs, flags, nativeMs, platform }) {
  // รวมธงเดิมด้วย เพื่อให้รอบทดสอบที่ขวดแตกยังตามล้างได้ (ธง "test" ต้องไม่หาย)
  const finalFlags = mergeFlags(row.flags, flags ?? []);
  ctx.db
    .prepare(
      `UPDATE focus_sessions SET state = 'failed', ended_at = ?, gap_seconds = ?, fail_reason = ?, flags = ?,
                                native_ms = ?, platform = ?
        WHERE id = ?`,
    )
    .run(
      ctx.now,
      Math.floor(gapMs / 1000),
      reason,
      finalFlags.length ? JSON.stringify(finalFlags) : null,
      Number.isFinite(nativeMs) && nativeMs > 0 ? Math.floor(nativeMs) : null,
      platform ?? null,
      row.id,
    );
  ctx.audit(row.user_id, 'focus.fail', { reason, gapMs, flags: finalFlags });
}
