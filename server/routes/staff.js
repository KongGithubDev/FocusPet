import { bad, conflict, forbidden, notFound, hashPassword, randomPassword, assertStrongPassword, int, num, str, oneOf, round2 } from '../lib.js';
import { RULES, levelFromMinutes, DEFAULT_SUBJECTS, classFromGradeRoom, ensureClass } from '../game.js';
import { destroyUserSessions } from '../session.js';

function requireStaff(ctx) {
  const user = ctx.requireUser();
  if (user.role === 'student') throw forbidden('ส่วนนี้สำหรับครูเท่านั้น');
  return user;
}

function subjectScope(user) {
  return user.role === 'admin'
    ? { clause: '1 = 1', params: [] }
    : { clause: 's.teacher_id = ?', params: [user.id] };
}

function loadManagedSubject(ctx, subjectId) {
  const user = requireStaff(ctx);
  const subject = ctx.db
    .prepare(
      `SELECT s.*, c.name AS class_name FROM subjects s JOIN classes c ON c.id = s.class_id WHERE s.id = ?`,
    )
    .get(int(subjectId, { field: 'วิชา', min: 1 }));
  if (!subject) throw notFound('ไม่พบวิชานี้');
  if (user.role !== 'admin' && subject.teacher_id !== user.id) throw forbidden('วิชานี้ไม่ใช่ของคุณ');
  return { user, subject };
}

const decide = (ctx, id, action, note) => {
  const { user } = ctx;
  const row = ctx.db
    .prepare(
      `SELECT r.*, s.name AS subject_name, s.teacher_id, s.points_per_bottle
         FROM redemptions r JOIN subjects s ON s.id = r.subject_id WHERE r.id = ?`,
    )
    .get(int(id, { field: 'รหัสคำขอ', min: 1 }));
  if (!row) throw notFound('ไม่พบคำขอนี้');
  if (user.role !== 'admin' && row.teacher_id !== user.id) throw forbidden('คำขอนี้ไม่ใช่วิชาของคุณ');
  if (row.status !== 'pending') throw conflict('คำขอนี้ถูกดำเนินการแล้ว', 'already_decided');

  if (action === 'approve') {
    const balance = ctx.db
      .prepare('SELECT COALESCE(SUM(delta),0) AS n FROM xp_ledger WHERE user_id = ? AND subject_id = ?')
      .get(row.user_id, row.subject_id).n;
    if (balance < row.bottles) throw conflict('นักเรียนมีขวดไม่พอให้แลกแล้ว', 'insufficient_bottles');
    ctx.tx(() => {
      ctx.db
        .prepare(`UPDATE redemptions SET status = 'approved', decided_by = ?, decided_at = ?, teacher_note = ? WHERE id = ?`)
        .run(user.id, ctx.now, note, row.id);
      ctx.db
        .prepare(
          `INSERT INTO xp_ledger (user_id, subject_id, delta, reason, ref, created_at)
           VALUES (?, ?, ?, 'redeem', ?, ?)`,
        )
        .run(row.user_id, row.subject_id, -row.bottles, String(row.id), ctx.now);
      ctx.audit(user.id, 'redeem.approve', { id: row.id, bottles: row.bottles, points: row.points });
    });
  } else {
    ctx.db
      .prepare(`UPDATE redemptions SET status = 'rejected', decided_by = ?, decided_at = ?, teacher_note = ? WHERE id = ?`)
      .run(user.id, ctx.now, note, row.id);
    ctx.audit(user.id, 'redeem.reject', { id: row.id });
  }
  return { ok: true, status: action === 'approve' ? 'approved' : 'rejected' };
};

export default [
  [
    'GET',
    '/api/staff/overview',
    async (ctx) => {
      const user = requireStaff(ctx);
      const scope = subjectScope(user);
      const subjects = ctx.db
        .prepare(
          `SELECT s.*, c.name AS class_name, t.display_name AS teacher_name,
                  (SELECT COUNT(*) FROM redemptions r WHERE r.subject_id = s.id AND r.status = 'pending') AS pending,
                  (SELECT COUNT(DISTINCT u.id) FROM users u WHERE u.class_id = s.class_id AND u.role = 'student') AS students,
                  (SELECT COALESCE(SUM(l.delta),0) FROM xp_ledger l WHERE l.subject_id = s.id) AS bottles_out
             FROM subjects s JOIN classes c ON c.id = s.class_id
             LEFT JOIN users t ON t.id = s.teacher_id
            WHERE ${scope.clause} ORDER BY c.name, s.name`,
        )
        .all(...scope.params);
      return {
        subjects: subjects.map((s) => ({
          id: s.id,
          name: s.name,
          className: s.class_name,
          teacherId: s.teacher_id,
          teacherName: s.teacher_name,
          pointsPerBottle: s.points_per_bottle,
          minBottles: s.min_bottles,
          focusSeconds: s.focus_seconds,
          dailyCap: s.daily_cap,
          active: Boolean(s.active),
          pending: s.pending,
          students: s.students,
          bottlesOut: s.bottles_out,
        })),
        pendingTotal: subjects.reduce((a, s) => a + s.pending, 0),
      };
    },
  ],

  [
    'GET',
    '/api/staff/redemptions',
    async (ctx) => {
      const user = requireStaff(ctx);
      const status = oneOf(String(ctx.query.status ?? 'pending'), ['pending', 'approved', 'rejected', 'cancelled', 'all'], 'สถานะ');
      const scope = subjectScope(user);
      const where = [scope.clause];
      const params = [...scope.params];
      if (status !== 'all') {
        where.push('r.status = ?');
        params.push(status);
      }
      if (ctx.query.subjectId) {
        where.push('r.subject_id = ?');
        params.push(int(ctx.query.subjectId, { field: 'วิชา', min: 1 }));
      }
      const rows = ctx.db
        .prepare(
          `SELECT r.*, s.name AS subject_name, u.display_name AS student_name, d.display_name AS decided_by_name
             FROM redemptions r
             JOIN subjects s ON s.id = r.subject_id
             JOIN users u ON u.id = r.user_id
             LEFT JOIN users d ON d.id = r.decided_by
            WHERE ${where.join(' AND ')}
            ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.created_at DESC
            LIMIT 200`,
        )
        .all(...params);
      return {
        items: rows.map((r) => ({
          id: r.id,
          subjectId: r.subject_id,
          subjectName: r.subject_name,
          studentName: r.student_name,
          bottles: r.bottles,
          points: r.points,
          status: r.status,
          studentNote: r.student_note,
          teacherNote: r.teacher_note,
          createdAt: r.created_at,
          decidedAt: r.decided_at,
          decidedByName: r.decided_by_name,
        })),
      };
    },
  ],

  [
    'POST',
    '/api/staff/redemptions/:id/decide',
    async (ctx) => {
      requireStaff(ctx);
      const action = oneOf(ctx.body.action, ['approve', 'reject'], 'การตัดสินใจ');
      const note = ctx.body.note ? str(ctx.body.note, { field: 'หมายเหตุ', min: 1, max: 200 }) : null;
      return decide(ctx, ctx.params.id, action, note);
    },
  ],

  [
    'GET',
    '/api/staff/students',
    async (ctx) => {
      const user = requireStaff(ctx);
      if (!ctx.query.subjectId) throw bad('ต้องระบุวิชา');
      const { subject } = loadManagedSubject(ctx, ctx.query.subjectId);
      const rows = ctx.db
        .prepare(
          `SELECT u.id, u.display_name, u.username, p.species, p.name AS pet_name,
                  COALESCE(w.bottles, 0) AS bottles,
                  COALESCE(w.lifetime, 0) AS lifetime,
                  COALESCE(pending.n, 0) AS pending_count,
                  COALESCE(approved.points, 0) AS points_granted,
                  COALESCE(focus.seconds, 0) AS focus_seconds,
                  COALESCE(focus.sessions, 0) AS sessions,
                  COALESCE(focus.flagged, 0) AS flagged
             FROM users u
             LEFT JOIN pets p ON p.user_id = u.id
             LEFT JOIN (
               SELECT user_id, SUM(delta) AS bottles, SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END) AS lifetime
                 FROM xp_ledger WHERE subject_id = ? GROUP BY user_id
             ) w ON w.user_id = u.id
             LEFT JOIN (SELECT user_id, COUNT(*) AS n FROM redemptions WHERE subject_id = ? AND status = 'pending' GROUP BY user_id) pending ON pending.user_id = u.id
             LEFT JOIN (SELECT user_id, SUM(points) AS points FROM redemptions WHERE subject_id = ? AND status = 'approved' GROUP BY user_id) approved ON approved.user_id = u.id
             LEFT JOIN (
               SELECT user_id, SUM(gap_seconds) AS seconds, COUNT(*) AS sessions,
                      SUM(CASE WHEN flags IS NOT NULL THEN 1 ELSE 0 END) AS flagged
                 FROM focus_sessions WHERE subject_id = ? AND state = 'completed' GROUP BY user_id
             ) focus ON focus.user_id = u.id
            WHERE u.class_id = ? AND u.role = 'student' AND u.disabled = 0
            ORDER BY bottles DESC, u.display_name`,
        )
        .all(subject.id, subject.id, subject.id, subject.id, subject.class_id);
      return {
        subject: { id: subject.id, name: subject.name, className: subject.class_name },
        totals: {
          students: rows.length,
          bottles: rows.reduce((a, r) => a + r.bottles, 0),
          pointsGranted: round2(rows.reduce((a, r) => a + r.points_granted, 0)),
          focusMinutes: Math.round(rows.reduce((a, r) => a + r.focus_seconds, 0) / 60),
        },
        students: rows.map((r) => ({
          id: r.id,
          displayName: r.display_name,
          username: r.username,
          species: r.species,
          petName: r.pet_name,
          bottles: r.bottles,
          lifetime: r.lifetime,
          pending: r.pending_count,
          pointsGranted: round2(r.points_granted),
          focusMinutes: Math.round(r.focus_seconds / 60),
          sessions: r.sessions,
          flagged: r.flagged,
          level: levelFromMinutes(Math.floor(r.focus_seconds / 60)),
        })),
        weekly: weeklySeries(ctx, subject.id),
        overall: { staff: user.role },
      };
    },
  ],

  [
    'GET',
    '/api/staff/sessions',
    async (ctx) => {
      requireStaff(ctx);
      if (!ctx.query.subjectId) throw bad('ต้องระบุวิชา');
      const { subject } = loadManagedSubject(ctx, ctx.query.subjectId);
      const onlyFlagged = String(ctx.query.flagged ?? '') === '1';
      const rows = ctx.db
        .prepare(
          `SELECT s.*, u.display_name
             FROM focus_sessions s JOIN users u ON u.id = s.user_id
            WHERE s.subject_id = ? ${onlyFlagged ? 'AND s.flags IS NOT NULL' : ''}
            ORDER BY s.started_at DESC LIMIT 100`,
        )
        .all(subject.id);
      return {
        items: rows.map((r) => ({
          id: r.id,
          studentName: r.display_name,
          state: r.state,
          startedAt: r.started_at,
          endedAt: r.ended_at,
          seconds: r.gap_seconds ?? 0,
          requiredSeconds: r.required_seconds,
          failReason: r.fail_reason,
          flags: r.flags ? JSON.parse(r.flags) : [],
        })),
      };
    },
  ],

  [
    'POST',
    '/api/staff/subjects',
    async (ctx) => {
      // ครูเพิ่ม "วิชาที่ฉันสอน" เอง: เลือกชั้น/ห้อง + ชื่อวิชา
      // ห้องยังไม่มี → สร้างให้ · วิชาชื่อเดียวกันที่ยังไม่มีครู → รับมาดูแล · มีครูคนอื่นแล้ว → แจ้งเตือน
      const user = requireStaff(ctx);
      ctx.limiter.check(`staff:subject:${user.id}`, 60, 3600_000);
      const grade = int(ctx.body.grade, { field: 'ชั้น', min: 1, max: 6 });
      const room = int(ctx.body.room, { field: 'ห้องที่', min: 1, max: 99 });
      const name = str(ctx.body.name, { field: 'ชื่อวิชา', min: 1, max: 60 });
      const klass = classFromGradeRoom(grade, room);
      const defaults = DEFAULT_SUBJECTS.find((d) => d.name === name);

      let result;
      ctx.tx(() => {
        const { id: classId } = ensureClass(ctx.db, klass, ctx.now);
        const existing = ctx.db.prepare('SELECT * FROM subjects WHERE class_id = ? AND name = ?').get(classId, name);
        if (existing) {
          if (existing.teacher_id && existing.teacher_id !== user.id) {
            const owner = ctx.db.prepare('SELECT display_name FROM users WHERE id = ?').get(existing.teacher_id);
            // เจ้าของเป็นครูที่ยังใช้งานอยู่เท่านั้นที่กันไว้ — วิชาที่ผู้ดูแลระบบถือไว้แทน (เช่น จาก seed) ครูรับไปได้
            const ownerActive = ctx.db
              .prepare("SELECT 1 AS ok FROM users WHERE id = ? AND disabled = 0 AND role = 'teacher'")
              .get(existing.teacher_id);
            if (ownerActive) {
              throw conflict(
                `วิชา${name} ของ ${klass.name} มี${/^ครู/.test(owner?.display_name ?? '') ? '' : 'ครู'}${owner?.display_name ?? 'ท่านอื่น'}ดูแลอยู่แล้ว ติดต่อผู้ดูแลระบบถ้าต้องการย้าย`,
                'subject_owned',
              );
            }
          }
          ctx.db.prepare('UPDATE subjects SET teacher_id = ?, active = 1 WHERE id = ?').run(user.id, existing.id);
          ctx.audit(user.id, 'subject.claim', { subjectId: existing.id, className: klass.name, name });
          result = { id: existing.id, created: false };
        } else {
          const id = Number(
            ctx.db
              .prepare(
                `INSERT INTO subjects (class_id, name, teacher_id, points_per_bottle, min_bottles, focus_seconds, daily_cap, active, created_at)
                 VALUES (?, ?, ?, ?, ?, 600, ?, 1, ?)`,
              )
              .run(classId, name, user.id, defaults?.points ?? 1, defaults?.min ?? 1, defaults?.cap ?? 8, ctx.now).lastInsertRowid,
          );
          ctx.audit(user.id, 'subject.create', { subjectId: id, className: klass.name, name });
          result = { id, created: true };
        }
      });
      return { ok: true, ...result, className: klass.name, classCode: klass.code };
    },
  ],

  [
    'POST',
    '/api/staff/students/:id/password',
    async (ctx) => {
      // ครูรีเซ็ตรหัสผ่านให้นักเรียนที่ลืมรหัส — เฉพาะนักเรียนในห้องที่ครูสอนอยู่
      const user = requireStaff(ctx);
      ctx.limiter.check(`staff:reset:${user.id}`, 30, 3600_000);
      const id = int(ctx.params.id, { field: 'นักเรียน', min: 1 });
      const target = ctx.db
        .prepare("SELECT id, username, display_name, class_id FROM users WHERE id = ? AND role = 'student'")
        .get(id);
      if (!target) throw notFound('ไม่พบนักเรียนคนนี้');
      if (user.role !== 'admin') {
        // ต้องเป็นวิชาที่ผู้ดูแลระบบมอบหมาย — วิชาที่ครูเพิ่ม/รับเองผ่าน "เพิ่มวิชาที่ฉันสอน" ไม่นับ
        // (ไม่งั้นครูคนไหนก็เพิ่มวิชาเข้าห้องใดก็ได้ แล้วรีเซ็ตรหัสยึดบัญชีนักเรียนห้องนั้น)
        const teaches = ctx.db
          .prepare(
            `SELECT 1 AS ok FROM subjects s
              WHERE s.class_id = ? AND s.teacher_id = ? AND s.active = 1
                AND NOT EXISTS (
                  SELECT 1 FROM audit a
                   WHERE a.actor_id = s.teacher_id AND a.action IN ('subject.create', 'subject.claim')
                     AND json_extract(a.meta, '$.subjectId') = s.id)`,
          )
          .get(target.class_id, user.id);
        if (!teaches) {
          throw forbidden('รีเซ็ตได้เฉพาะนักเรียนในห้องที่ผู้ดูแลระบบมอบหมายให้คุณสอน ห้องอื่นให้ผู้ดูแลระบบรีเซ็ตให้');
        }
      }
      const temp = randomPassword(8);
      ctx.tx(() => {
        ctx.db
          .prepare('UPDATE users SET password_hash = ?, must_change_password = 1, password_changed_at = ? WHERE id = ?')
          .run(hashPassword(temp), ctx.now, id);
        destroyUserSessions(ctx.db, id);
        ctx.audit(user.id, 'user.password_reset', { id, username: target.username, by: user.role });
      });
      return { ok: true, username: target.username, displayName: target.display_name, temporaryPassword: temp };
    },
  ],

  [
    'PATCH',
    '/api/staff/subjects/:id',
    async (ctx) => {
      const { user, subject } = loadManagedSubject(ctx, ctx.params.id);
      const patch = {};
      if (ctx.body.name !== undefined) patch.name = str(ctx.body.name, { field: 'ชื่อวิชา', min: 1, max: 60 });
      if (ctx.body.pointsPerBottle !== undefined) {
        if (user.role !== 'admin') throw forbidden('เฉพาะผู้ดูแลระบบแก้คะแนนต่อขวดได้');
        patch.points_per_bottle = round2(num(ctx.body.pointsPerBottle, { field: 'คะแนนต่อขวด', min: 0, max: 1000 }));
      }
      if (ctx.body.teacherId !== undefined) {
        // ย้ายวิชาไปให้ครูคนอื่น (เช่น ครูเดิมลาออกหรือบัญชีเดโมถูกปิด)
        if (user.role !== 'admin') throw forbidden('เฉพาะผู้ดูแลระบบเปลี่ยนครูผู้สอนได้');
        if (ctx.body.teacherId === null) patch.teacher_id = null;
        else {
          const teacherId = int(ctx.body.teacherId, { field: 'ครูผู้สอน', min: 1 });
          const teacher = ctx.db
            .prepare(`SELECT id FROM users WHERE id = ? AND role IN ('teacher','admin') AND disabled = 0`)
            .get(teacherId);
          if (!teacher) throw notFound('ไม่พบครูคนนี้ (หรือบัญชีถูกปิดอยู่)');
          patch.teacher_id = teacherId;
        }
      }
      if (ctx.body.minBottles !== undefined) patch.min_bottles = int(ctx.body.minBottles, { field: 'ขวดขั้นต่ำ', min: 1, max: 99 });
      if (ctx.body.focusSeconds !== undefined)
        patch.focus_seconds = int(ctx.body.focusSeconds, { field: 'เวลาโฟกัส', min: RULES.minFocusSeconds, max: RULES.maxFocusSeconds });
      if (ctx.body.dailyCap !== undefined) patch.daily_cap = int(ctx.body.dailyCap, { field: 'ขวดต่อวัน', min: 1, max: 48 });
      if (ctx.body.active !== undefined) patch.active = [true, 1, '1', 'true'].includes(ctx.body.active) ? 1 : 0;
      const keys = Object.keys(patch);
      if (!keys.length) throw bad('ไม่มีข้อมูลที่จะแก้ไข');
      ctx.db.prepare(`UPDATE subjects SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => patch[k]), subject.id);
      ctx.audit(user.id, 'subject.update', { subjectId: subject.id, patch });
      return { ok: true };
    },
  ],

  /* -------------------------------------------------------------- admin API */

  [
    'GET',
    '/api/admin/overview',
    async (ctx) => {
      const user = ctx.requireUser();
      if (user.role !== 'admin') throw forbidden();
      const counts = ctx.db
        .prepare(
          `SELECT
             (SELECT COUNT(*) FROM users WHERE role = 'student' AND disabled = 0) AS students,
             (SELECT COUNT(*) FROM users WHERE role = 'teacher' AND disabled = 0) AS teachers,
             (SELECT COUNT(*) FROM classes) AS classes,
             (SELECT COUNT(*) FROM subjects WHERE active = 1) AS subjects,
             (SELECT COUNT(*) FROM focus_sessions WHERE state = 'completed') AS sessions,
             (SELECT COALESCE(SUM(gap_seconds),0) FROM focus_sessions WHERE state = 'completed') AS seconds,
             (SELECT COUNT(*) FROM redemptions WHERE status = 'pending') AS pending`,
        )
        .get();
      const classes = ctx.db
        .prepare(
          `SELECT c.*, (SELECT COUNT(*) FROM users u WHERE u.class_id = c.id AND u.role='student') AS students,
                  (SELECT COUNT(*) FROM subjects s WHERE s.class_id = c.id AND s.active=1) AS subjects
             FROM classes c ORDER BY c.name`,
        )
        .all();
      const audit = ctx.db
        .prepare(
          `SELECT a.*, u.display_name FROM audit a LEFT JOIN users u ON u.id = a.actor_id
            ORDER BY a.id DESC LIMIT 50`,
        )
        .all();
      const teachers = ctx.db
        .prepare(`SELECT id, display_name FROM users WHERE role IN ('teacher','admin') AND disabled = 0 ORDER BY display_name`)
        .all();
      return {
        counts: { ...counts, minutes: Math.round(counts.seconds / 60) },
        classes,
        teachers: teachers.map((t) => ({ id: t.id, name: t.display_name })),
        audit: audit.map((a) => ({
          id: a.id,
          actor: a.display_name,
          action: a.action,
          meta: a.meta ? JSON.parse(a.meta) : null,
          at: a.created_at,
        })),
      };
    },
  ],

  [
    'POST',
    '/api/admin/classes',
    async (ctx) => {
      const user = ctx.requireUser();
      if (user.role !== 'admin') throw forbidden();
      const name = str(ctx.body.name, { field: 'ชื่อห้อง', min: 1, max: 40 });
      const code = str(ctx.body.code, { field: 'รหัสห้อง', min: 3, max: 24 }).toUpperCase();
      if (ctx.db.prepare('SELECT id FROM classes WHERE code = ?').get(code)) throw conflict('รหัสห้องนี้ถูกใช้แล้ว');
      const id = Number(ctx.db.prepare('INSERT INTO classes (name, code, created_at) VALUES (?, ?, ?)').run(name, code, ctx.now).lastInsertRowid);
      ctx.audit(user.id, 'class.create', { id, name, code });
      return { id, name, code };
    },
  ],

  [
    'POST',
    '/api/admin/users',
    async (ctx) => {
      const user = ctx.requireUser();
      if (user.role !== 'admin') throw forbidden();
      const username = str(ctx.body.username, { field: 'ชื่อผู้ใช้', min: 3, max: 24, pattern: /^[a-zA-Z0-9._-]+$/ }).toLowerCase();
      // บัญชีครู/แอดมินใช้นโยบายรหัสผ่านเข้ม และต้องเปลี่ยนรหัสเองตอนเข้าครั้งแรก
      const password = assertStrongPassword(ctx.body.password, { username, field: 'รหัสผ่าน' });
      const displayName = str(ctx.body.displayName, { field: 'ชื่อที่แสดง', min: 2, max: 40 });
      const role = oneOf(ctx.body.role ?? 'teacher', ['teacher', 'admin'], 'บทบาท');
      const classId = ctx.body.classId ? int(ctx.body.classId, { field: 'ห้อง', min: 1 }) : null;
      if (classId && !ctx.db.prepare('SELECT 1 AS ok FROM classes WHERE id = ?').get(classId)) throw notFound('ไม่พบห้องเรียนนี้');
      if (ctx.db.prepare('SELECT id FROM users WHERE username = ?').get(username)) throw conflict('ชื่อผู้ใช้นี้ถูกใช้แล้ว');
      const id = Number(
        ctx.db
          .prepare(
            `INSERT INTO users (username, password_hash, role, display_name, class_id, created_at, must_change_password)
             VALUES (?, ?, ?, ?, ?, ?, 1)`,
          )
          .run(username, hashPassword(password), role, displayName, classId, ctx.now).lastInsertRowid,
      );
      ctx.audit(user.id, 'user.create', { id, username, role });
      return { id, username, role, displayName };
    },
  ],

  [
    'POST',
    '/api/admin/subjects',
    async (ctx) => {
      const user = ctx.requireUser();
      if (user.role !== 'admin') throw forbidden();
      const classId = int(ctx.body.classId, { field: 'ห้องเรียน', min: 1 });
      if (!ctx.db.prepare('SELECT id FROM classes WHERE id = ?').get(classId)) throw notFound('ไม่พบห้องเรียน');
      const name = str(ctx.body.name, { field: 'ชื่อวิชา', min: 1, max: 60 });
      const teacherId = ctx.body.teacherId ? int(ctx.body.teacherId, { field: 'ครูผู้สอน', min: 1 }) : null;
      if (teacherId) {
        const teacher = ctx.db.prepare(`SELECT id FROM users WHERE id = ? AND role IN ('teacher','admin')`).get(teacherId);
        if (!teacher) throw notFound('ไม่พบครูคนนี้');
      }
      const pointsPerBottle = round2(num(ctx.body.pointsPerBottle ?? 1, { field: 'คะแนนต่อขวด', min: 0, max: 1000 }));
      const focusSeconds = int(ctx.body.focusSeconds ?? RULES.defaultFocusSeconds, {
        field: 'เวลาโฟกัส',
        min: RULES.minFocusSeconds,
        max: RULES.maxFocusSeconds,
      });
      const dailyCap = int(ctx.body.dailyCap ?? 8, { field: 'ขวดต่อวัน', min: 1, max: 48 });
      const minBottles = int(ctx.body.minBottles ?? 1, { field: 'ขวดขั้นต่ำ', min: 1, max: 99 });
      const id = Number(
        ctx.db
          .prepare(
            `INSERT INTO subjects (class_id, name, teacher_id, points_per_bottle, min_bottles, focus_seconds, daily_cap, active, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
          )
          .run(classId, name, teacherId, pointsPerBottle, minBottles, focusSeconds, dailyCap, ctx.now).lastInsertRowid,
      );
      ctx.audit(user.id, 'subject.create', { id, name, classId, teacherId });
      return { id, name };
    },
  ],

  [
    'POST',
    '/api/admin/users/:id/disable',
    async (ctx) => {
      const user = ctx.requireUser();
      if (user.role !== 'admin') throw forbidden();
      const id = int(ctx.params.id, { field: 'ผู้ใช้', min: 1 });
      if (id === user.id) throw bad('ปิดบัญชีตัวเองไม่ได้');
      const disabled = ctx.body.disabled === false ? 0 : 1;
      const changes = ctx.db.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(disabled, id).changes;
      if (!changes) throw notFound('ไม่พบผู้ใช้');
      if (disabled) ctx.db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(id);
      ctx.audit(user.id, disabled ? 'user.disable' : 'user.enable', { id });
      return { ok: true, disabled: Boolean(disabled) };
    },
  ],
];

/** Bottles earned per day for the last 7 days (for the teacher chart). */
function weeklySeries(ctx, subjectId) {
  const start = ctx.startOfToday - 6 * 86_400_000;
  const rows = ctx.db
    .prepare(
      `SELECT created_at, delta FROM xp_ledger WHERE subject_id = ? AND created_at >= ? ORDER BY created_at`,
    )
    .all(subjectId, start);
  const buckets = new Map();
  for (let i = 0; i < 7; i++) buckets.set(ctx.dayKey(start + i * 86_400_000), 0);
  for (const row of rows) {
    const key = ctx.dayKey(row.created_at);
    if (buckets.has(key)) buckets.set(key, buckets.get(key) + row.delta);
  }
  return [...buckets].map(([day, bottles]) => ({ day, bottles: Math.max(0, bottles) }));
}
