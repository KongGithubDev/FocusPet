/**
 * API ส่วนที่ผู้ดูแลระบบใช้จัดการข้อมูลรอบนอกเกม
 *   - ตารางเรียนแยกตามห้อง (`timetables`)
 *   - ทะเบียนนักเรียน (`roster`)
 *   - บัญชีผู้ใช้: ดูรายการ / รีเซ็ตรหัสผ่าน / ลบข้อมูลตามคำขอ PDPA
 */
import { bad, conflict, forbidden, notFound, int, str, hashPassword, randomPassword } from '../lib.js';
import { destroyUserSessions } from '../session.js';
import { STUDENT_ID, upsertRosterEntry, rosterClasses } from '../roster.js';
import { effectiveTimetable } from '../timetable.js';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function requireAdmin(ctx) {
  const user = ctx.requireUser();
  if (user.role !== 'admin') throw forbidden('ส่วนนี้สำหรับผู้ดูแลระบบเท่านั้น');
  return user;
}

/** ตรวจรูปร่างตารางเรียนก่อนเก็บลงฐานข้อมูล (กันข้อมูลพังทำหน้าแอปล่ม) */
export function validateTimetable(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('ตารางเรียนต้องเป็นอ็อบเจกต์ JSON');
  const periods = raw.periods;
  if (!Array.isArray(periods) || periods.length < 1 || periods.length > 20) {
    throw bad('ตารางเรียนต้องมี periods 1–20 คาบ');
  }
  const seen = new Set();
  const outPeriods = periods.map((p) => {
    const no = int(p?.no, { field: 'คาบ', min: 1, max: 20 });
    if (seen.has(no)) throw bad(`คาบที่ ${no} ซ้ำกัน`);
    seen.add(no);
    const start = str(p?.start, { field: 'เวลาเริ่มคาบ', min: 5, max: 5, pattern: HHMM });
    const end = str(p?.end, { field: 'เวลาจบคาบ', min: 5, max: 5, pattern: HHMM });
    return {
      no,
      start,
      end,
      label: p?.label ? str(p.label, { field: 'ป้ายกำกับคาบ', min: 1, max: 40 }) : `${start}–${end}`,
      ...(p?.break ? { break: true } : {}),
    };
  });

  const days = raw.days;
  if (!Array.isArray(days) || days.length < 1 || days.length > 7) throw bad('ตารางเรียนต้องมี days 1–7 วัน');
  const outDays = days.map((d) => {
    const day = int(d?.day, { field: 'วัน', min: 0, max: 6 });
    const slotsIn = d?.slots ?? {};
    if (typeof slotsIn !== 'object' || Array.isArray(slotsIn)) throw bad('slots ต้องเป็นอ็อบเจกต์');
    const slots = {};
    for (const [key, value] of Object.entries(slotsIn)) {
      const no = int(key, { field: 'คาบใน slots', min: 1, max: 20 });
      if (!seen.has(no)) throw bad(`slots อ้างถึงคาบที่ ${no} ซึ่งไม่มีใน periods`);
      if (!value || typeof value !== 'object') throw bad('ข้อมูลในคาบต้องเป็นอ็อบเจกต์');
      slots[String(no)] = {
        code: str(value.code, { field: 'รหัสวิชา/ชื่อกิจกรรม', min: 1, max: 40 }),
        ...(value.detail ? { detail: str(value.detail, { field: 'ผู้สอน', min: 1, max: 60 }) } : {}),
        ...(value.room ? { room: str(value.room, { field: 'ห้อง', min: 1, max: 20 }) } : {}),
        ...(value.subjectId ? { subjectId: int(value.subjectId, { field: 'วิชาในระบบ', min: 1 }) } : {}),
      };
    }
    return {
      day,
      name: str(d?.name ?? '', { field: 'ชื่อวัน', min: 1, max: 20 }),
      short: d?.short ? str(d.short, { field: 'ตัวย่อวัน', min: 1, max: 4 }) : String(d?.name ?? '').slice(0, 1),
      slots,
    };
  });

  return {
    school: raw.school ? str(raw.school, { field: 'ชื่อโรงเรียน', min: 1, max: 80 }) : '',
    klass: raw.klass ? str(raw.klass, { field: 'ชื่อห้อง', min: 1, max: 40 }) : '',
    room: raw.room ? str(raw.room, { field: 'ห้องเรียนประจำ', min: 1, max: 40 }) : '',
    term: raw.term ? str(raw.term, { field: 'ภาคเรียน', min: 1, max: 40 }) : '',
    ...(raw.breakPeriod ? { breakPeriod: int(raw.breakPeriod, { field: 'คาบพักกลางวัน', min: 1, max: 20 }) } : {}),
    periods: outPeriods,
    days: outDays,
  };
}

/**
 * รวม subjectId ทุกตัวที่ถูกอ้างในตารางเรียน (ไม่ซ้ำ)
 * แยกออกมาจาก validateTimetable เพราะสคริปต์ seed/import เรียก validate โดยไม่มีฐานข้อมูล
 */
function timetableSubjectIds(data) {
  const ids = new Set();
  for (const day of data.days) {
    for (const slot of Object.values(day.slots)) {
      if (slot.subjectId) ids.add(slot.subjectId);
    }
  }
  return [...ids];
}

/** วิชาที่ตารางอ้างถึงต้องเป็นวิชาที่ "เปิดใช้งาน" และอยู่ในห้องเดียวกันเท่านั้น */
function assertSubjectsInClass(db, classId, subjectIds) {
  for (const id of subjectIds) {
    const row = db.prepare('SELECT id FROM subjects WHERE id = ? AND class_id = ? AND active = 1').get(id, classId);
    if (!row) throw bad(`วิชารหัส ${id} ไม่ใช่วิชาที่เปิดใช้งานของห้องนี้`, 'subject_not_in_class');
  }
}

export function saveTimetable(db, classId, data, { now, userId }) {
  db.prepare(
    `INSERT INTO timetables (class_id, data, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(class_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
  ).run(classId, JSON.stringify(data), now, userId ?? null);
}

export default [
  [
    'GET',
    '/api/timetable',
    async (ctx) => {
      // นักเรียนเห็นตารางของห้องตัวเอง · ครู/แอดมินระบุ ?classId= เพื่อดูห้องอื่น
      const user = ctx.requireUser();
      const classId =
        user.role === 'student'
          ? user.classId
          : ctx.query.classId
            ? int(ctx.query.classId, { field: 'ห้องเรียน', min: 1 })
            : user.classId;
      if (!classId) return { timetable: null, class: null };
      const klass = ctx.db.prepare('SELECT id, name, code FROM classes WHERE id = ?').get(classId);
      if (!klass) throw notFound('ไม่พบห้องเรียนนี้');
      const tt = effectiveTimetable(ctx.db, classId);
      return {
        class: { id: klass.id, name: klass.name, code: klass.code },
        updatedAt: tt?.updatedAt ?? null,
        timetable: tt?.data ?? null,
        ...(tt?.test ? { testTimetable: true } : {}),
      };
    },
  ],

  [
    'GET',
    '/api/admin/timetables',
    async (ctx) => {
      requireAdmin(ctx);
      const rows = ctx.db
        .prepare(
          `SELECT c.id, c.name, c.code, t.updated_at,
                  (SELECT COUNT(*) FROM users u WHERE u.class_id = c.id AND u.role = 'student' AND u.disabled = 0) AS students
             FROM classes c LEFT JOIN timetables t ON t.class_id = c.id ORDER BY c.name`,
        )
        .all();
      return {
        items: rows.map((r) => ({
          classId: r.id,
          className: r.name,
          classCode: r.code,
          students: r.students,
          hasTimetable: r.updated_at !== null,
          updatedAt: r.updated_at,
        })),
      };
    },
  ],

  [
    'PATCH',
    '/api/admin/timetables/:classId',
    async (ctx) => {
      const admin = requireAdmin(ctx);
      const classId = int(ctx.params.classId, { field: 'ห้องเรียน', min: 1 });
      const klass = ctx.db.prepare('SELECT id, name FROM classes WHERE id = ?').get(classId);
      if (!klass) throw notFound('ไม่พบห้องเรียนนี้');
      const data = validateTimetable(ctx.body.timetable);
      // ตรวจการผูกวิชาที่ชั้น route (validateTimetable ต้องไม่แตะฐานข้อมูล)
      assertSubjectsInClass(ctx.db, classId, timetableSubjectIds(data));
      saveTimetable(ctx.db, classId, data, { now: ctx.now, userId: admin.id });
      ctx.audit(admin.id, 'timetable.update', { classId, periods: data.periods.length, days: data.days.length });
      return { ok: true, classId, periods: data.periods.length, days: data.days.length };
    },
  ],

  [
    'GET',
    '/api/admin/timetables/:classId',
    async (ctx) => {
      // ข้อมูลที่หน้าจับคู่ "รหัสวิชาในตาราง ↔ วิชาในระบบ" ต้องใช้
      requireAdmin(ctx);
      const classId = int(ctx.params.classId, { field: 'ห้องเรียน', min: 1 });
      const klass = ctx.db.prepare('SELECT id, name, code FROM classes WHERE id = ?').get(classId);
      if (!klass) throw notFound('ไม่พบห้องเรียนนี้');
      const row = ctx.db.prepare('SELECT data, updated_at FROM timetables WHERE class_id = ?').get(classId);
      const timetable = row ? JSON.parse(row.data) : null;

      const codes = new Map();
      for (const day of timetable?.days ?? []) {
        for (const slot of Object.values(day?.slots ?? {})) {
          const entry = codes.get(slot.code) ?? { code: slot.code, slots: 0, subjectId: null };
          entry.slots += 1;
          if (entry.subjectId === null && slot.subjectId) entry.subjectId = slot.subjectId;
          codes.set(slot.code, entry);
        }
      }

      const subjects = ctx.db
        .prepare('SELECT id, name FROM subjects WHERE class_id = ? AND active = 1 ORDER BY id')
        .all(classId);

      return {
        classId: klass.id,
        className: klass.name,
        classCode: klass.code,
        updatedAt: row?.updated_at ?? null,
        timetable,
        codes: [...codes.values()].sort((a, b) => a.code.localeCompare(b.code, 'th')),
        subjects: subjects.map((s) => ({ id: s.id, name: s.name })),
      };
    },
  ],

  [
    'POST',
    '/api/admin/timetables/:classId/map',
    async (ctx) => {
      // จับคู่ทีเดียวทั้งตาราง: รหัสวิชาในตาราง (เช่น "ค33202") → วิชาในระบบ
      const admin = requireAdmin(ctx);
      const classId = int(ctx.params.classId, { field: 'ห้องเรียน', min: 1 });
      if (!ctx.db.prepare('SELECT id FROM classes WHERE id = ?').get(classId)) throw notFound('ไม่พบห้องเรียนนี้');
      const row = ctx.db.prepare('SELECT data FROM timetables WHERE class_id = ?').get(classId);
      if (!row) throw notFound('ห้องนี้ยังไม่มีตารางเรียนในระบบ');

      const raw = ctx.body.map;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('map ต้องเป็นอ็อบเจกต์ {"รหัสวิชา": id}');
      const pairs = Object.entries(raw);
      if (!pairs.length || pairs.length > 200) throw bad('จับคู่ได้ครั้งละ 1–200 รหัส');
      const wanted = new Map();
      for (const [code, value] of pairs) {
        const key = str(code, { field: 'รหัสวิชาในตาราง', min: 1, max: 40 });
        wanted.set(key, value === null ? null : int(value, { field: 'วิชาในระบบ', min: 1 }));
      }
      assertSubjectsInClass(ctx.db, classId, [...wanted.values()].filter((v) => v !== null));

      const data = validateTimetable(JSON.parse(row.data));
      const used = new Set();
      let updated = 0;
      for (const day of data.days) {
        for (const slot of Object.values(day.slots)) {
          if (!wanted.has(slot.code)) continue;
          const subjectId = wanted.get(slot.code);
          used.add(slot.code);
          if (subjectId === null) delete slot.subjectId;
          else slot.subjectId = subjectId;
          updated += 1;
        }
      }
      const unmatched = [...wanted.keys()].filter((code) => !used.has(code));

      saveTimetable(ctx.db, classId, data, { now: ctx.now, userId: admin.id });
      ctx.audit(admin.id, 'timetable.map', { classId, updated, unmatched });
      return { ok: true, updated, unmatched };
    },
  ],

  /* ------------------------------------------------------------ ทะเบียนนักเรียน */

  [
    'GET',
    '/api/admin/roster',
    async (ctx) => {
      requireAdmin(ctx);
      const where = [];
      const params = [];
      if (ctx.query.classCode) {
        where.push('r.class_code = ?');
        params.push(str(ctx.query.classCode, { field: 'รหัสห้อง', min: 1, max: 24 }).toUpperCase());
      }
      if (ctx.query.q) {
        where.push('(r.name LIKE ? OR r.student_id LIKE ?)');
        const like = `%${str(ctx.query.q, { field: 'คำค้น', min: 1, max: 40 })}%`;
        params.push(like, like);
      }
      const rows = ctx.db
        .prepare(
          `SELECT r.*, (SELECT COUNT(*) FROM users u WHERE u.username = r.student_id) AS registered
             FROM roster r ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
            ORDER BY r.class_code, r.student_id LIMIT 500`,
        )
        .all(...params);
      return {
        classes: rosterClasses(ctx.db),
        items: rows.map((r) => ({
          id: r.student_id,
          name: r.name,
          classCode: r.class_code,
          className: r.class_name,
          registered: Boolean(r.registered),
        })),
      };
    },
  ],

  [
    'POST',
    '/api/admin/roster',
    async (ctx) => {
      const admin = requireAdmin(ctx);
      const entries = Array.isArray(ctx.body.entries) ? ctx.body.entries : [ctx.body];
      if (!entries.length || entries.length > 500) throw bad('ส่งรายชื่อได้ครั้งละ 1–500 คน');
      const clean = entries.map((e) => ({
        id: str(e?.id, { field: 'รหัสประจำตัว', min: 5, max: 5, pattern: STUDENT_ID }),
        name: str(e?.name, { field: 'ชื่อ-นามสกุล', min: 2, max: 60 }),
        classCode: str(e?.classCode, { field: 'รหัสห้อง', min: 3, max: 24 }).toUpperCase(),
        className: str(e?.className, { field: 'ชื่อห้อง', min: 1, max: 40 }),
      }));
      ctx.tx(() => {
        for (const entry of clean) {
          upsertRosterEntry(ctx.db, entry, ctx.now);
          const klass = ctx.db.prepare('SELECT id FROM classes WHERE code = ?').get(entry.classCode);
          if (!klass) {
            ctx.db
              .prepare('INSERT INTO classes (name, code, created_at) VALUES (?, ?, ?)')
              .run(entry.className, entry.classCode, ctx.now);
          }
        }
        ctx.audit(admin.id, 'roster.upsert', { count: clean.length });
      });
      return { ok: true, count: clean.length };
    },
  ],

  [
    'POST',
    '/api/admin/roster/remove',
    async (ctx) => {
      const admin = requireAdmin(ctx);
      const id = str(ctx.body.id, { field: 'รหัสประจำตัว', min: 5, max: 5, pattern: STUDENT_ID });
      const changes = ctx.db.prepare('DELETE FROM roster WHERE student_id = ?').run(id).changes;
      if (!changes) throw notFound('ไม่พบรหัสนี้ในทะเบียน');
      ctx.audit(admin.id, 'roster.remove', { id });
      return { ok: true };
    },
  ],

  /* --------------------------------------------------------------- บัญชีผู้ใช้ */

  [
    'GET',
    '/api/admin/users',
    async (ctx) => {
      requireAdmin(ctx);
      const where = [];
      const params = [];
      if (ctx.query.role) {
        where.push('u.role = ?');
        params.push(str(ctx.query.role, { field: 'บทบาท', min: 1, max: 10 }));
      }
      if (ctx.query.q) {
        where.push('(u.display_name LIKE ? OR u.username LIKE ?)');
        const like = `%${str(ctx.query.q, { field: 'คำค้น', min: 1, max: 40 })}%`;
        params.push(like, like);
      }
      const rows = ctx.db
        .prepare(
          `SELECT u.id, u.username, u.role, u.display_name, u.disabled, u.must_change_password, u.consent_at,
                  u.created_at, u.password_changed_at, u.class_id, c.name AS class_name
             FROM users u LEFT JOIN classes c ON c.id = u.class_id
            ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
            ORDER BY u.role, u.display_name LIMIT 500`,
        )
        .all(...params);
      return {
        items: rows.map((u) => ({
          id: u.id,
          username: u.username,
          role: u.role,
          displayName: u.display_name,
          classId: u.class_id,
          className: u.class_name,
          disabled: Boolean(u.disabled),
          mustChangePassword: Boolean(u.must_change_password),
          consentAt: u.consent_at,
          createdAt: u.created_at,
          passwordChangedAt: u.password_changed_at,
        })),
      };
    },
  ],

  [
    'GET',
    '/api/admin/classes',
    async (ctx) => {
      requireAdmin(ctx);
      const rows = ctx.db
        .prepare(
          `SELECT c.*, (SELECT COUNT(*) FROM users u WHERE u.class_id = c.id AND u.role='student' AND u.disabled=0) AS students,
                  (SELECT COUNT(*) FROM subjects s WHERE s.class_id = c.id AND s.active=1) AS subjects
             FROM classes c ORDER BY c.name`,
        )
        .all();
      return { items: rows.map((c) => ({ id: c.id, name: c.name, code: c.code, students: c.students, subjects: c.subjects })) };
    },
  ],

  [
    'GET',
    '/api/admin/subjects',
    async (ctx) => {
      requireAdmin(ctx);
      const rows = ctx.db
        .prepare(
          `SELECT s.*, c.name AS class_name, t.display_name AS teacher_name
             FROM subjects s JOIN classes c ON c.id = s.class_id LEFT JOIN users t ON t.id = s.teacher_id
            ORDER BY c.name, s.name`,
        )
        .all();
      return {
        items: rows.map((s) => ({
          id: s.id,
          name: s.name,
          classId: s.class_id,
          className: s.class_name,
          teacherId: s.teacher_id,
          teacherName: s.teacher_name,
          pointsPerBottle: s.points_per_bottle,
          minBottles: s.min_bottles,
          focusSeconds: s.focus_seconds,
          dailyCap: s.daily_cap,
          active: Boolean(s.active),
        })),
      };
    },
  ],

  [
    'PATCH',
    '/api/admin/users/:id',
    async (ctx) => {
      // แก้ชื่อที่แสดง/ห้องของบัญชีที่สมัครไปแล้ว (สิทธิขอแก้ไขข้อมูลตาม PDPA)
      // หมายเหตุ: ชื่อตอนสมัครคัดลอกมาจากทะเบียน การแก้ทะเบียนอย่างเดียวไม่เปลี่ยนบัญชีที่สมัครแล้ว
      const admin = requireAdmin(ctx);
      const id = int(ctx.params.id, { field: 'ผู้ใช้', min: 1 });
      const target = ctx.db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(id);
      if (!target) throw notFound('ไม่พบผู้ใช้');

      const patch = {};
      if (ctx.body.displayName !== undefined) {
        patch.display_name = str(ctx.body.displayName, { field: 'ชื่อที่แสดง', min: 2, max: 40 });
      }
      if (ctx.body.classId !== undefined) {
        if (ctx.body.classId === null) patch.class_id = null;
        else {
          const classId = int(ctx.body.classId, { field: 'ห้องเรียน', min: 1 });
          if (!ctx.db.prepare('SELECT id FROM classes WHERE id = ?').get(classId)) throw notFound('ไม่พบห้องเรียนนี้');
          patch.class_id = classId;
        }
      }
      const keys = Object.keys(patch);
      if (!keys.length) throw bad('ไม่มีข้อมูลที่จะแก้ไข');

      ctx.tx(() => {
        ctx.db
          .prepare(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
          .run(...keys.map((k) => patch[k]), id);
        // ถ้าย้ายห้อง ขวด XP ของวิชาห้องเดิมจะไม่ตรงกับห้องใหม่ จึงบันทึกไว้ให้ตรวจสอบได้
        ctx.audit(admin.id, 'user.update', { id, username: target.username, patch });
      });
      // แก้ทะเบียนให้ตรงกันด้วย ถ้าบัญชีนี้ใช้รหัสประจำตัวเป็นชื่อผู้ใช้
      if (patch.display_name && STUDENT_ID.test(target.username)) {
        ctx.db.prepare('UPDATE roster SET name = ? WHERE student_id = ?').run(patch.display_name, target.username);
      }
      return { ok: true, id, patch };
    },
  ],

  [
    'POST',
    '/api/admin/users/:id/password',
    async (ctx) => {
      // รีเซ็ตรหัสผ่าน: ได้รหัสชั่วคราวไปบอกเจ้าตัว และบังคับให้ตั้งรหัสใหม่ตอนเข้าครั้งถัดไป
      const admin = requireAdmin(ctx);
      const id = int(ctx.params.id, { field: 'ผู้ใช้', min: 1 });
      const target = ctx.db.prepare('SELECT id, username, display_name FROM users WHERE id = ?').get(id);
      if (!target) throw notFound('ไม่พบผู้ใช้');
      const temp = randomPassword(10);
      ctx.tx(() => {
        ctx.db
          .prepare(
            'UPDATE users SET password_hash = ?, must_change_password = 1, password_changed_at = ? WHERE id = ?',
          )
          .run(hashPassword(temp), ctx.now, id);
        destroyUserSessions(ctx.db, id);
        ctx.audit(admin.id, 'user.password_reset', { id, username: target.username });
      });
      return { ok: true, username: target.username, displayName: target.display_name, temporaryPassword: temp };
    },
  ],

  [
    'POST',
    '/api/admin/users/:id/erase',
    async (ctx) => {
      // PDPA: ลบข้อมูลส่วนบุคคลของนักเรียนตามคำขอผู้ปกครอง
      // ลบแถว users → ON DELETE CASCADE ลบ pets / focus_sessions / ledger / redemptions / sessions ตามไปด้วย
      const admin = requireAdmin(ctx);
      const id = int(ctx.params.id, { field: 'ผู้ใช้', min: 1 });
      if (id === admin.id) throw bad('ลบบัญชีตัวเองไม่ได้');
      const target = ctx.db.prepare('SELECT id, username, role, display_name FROM users WHERE id = ?').get(id);
      if (!target) throw notFound('ไม่พบผู้ใช้');
      if (target.role !== 'student') throw conflict('คำสั่งนี้ใช้ลบข้อมูลนักเรียนเท่านั้น', 'not_a_student');
      const reason = ctx.body.reason ? str(ctx.body.reason, { field: 'เหตุผล', min: 1, max: 200 }) : 'คำขอจากผู้ปกครอง';
      const alsoRoster = ctx.body.removeFromRoster === true;

      ctx.tx(() => {
        ctx.db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(id);
        ctx.db.prepare('DELETE FROM users WHERE id = ?').run(id);
        if (alsoRoster) ctx.db.prepare('DELETE FROM roster WHERE student_id = ?').run(target.username);
        // audit เก็บเฉพาะ "รหัสประจำตัว" ไว้ตรวจสอบย้อนหลัง ไม่เก็บชื่อ-นามสกุลซ้ำไว้ในระบบอีก
        ctx.audit(admin.id, 'user.erase', { username: target.username, reason, removedFromRoster: alsoRoster });
      });
      return { ok: true, username: target.username, removedFromRoster: alsoRoster };
    },
  ],
];
