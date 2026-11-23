import { bad, conflict, forbidden, notFound, int, num, str, round2 } from '../lib.js';
import { RULES, SPECIES, loadPet, walletRows, streakFor, sessionsToday, leaderboard, levelFromMinutes } from '../game.js';

function subjectForUser(ctx, subjectId) {
  const user = ctx.requireStudent();
  const subject = ctx.db
    .prepare('SELECT * FROM subjects WHERE id = ? AND class_id = ? AND active = 1')
    .get(int(subjectId, { field: 'วิชา', min: 1 }), user.classId);
  if (!subject) throw notFound('ไม่พบวิชานี้ในห้องเรียนของคุณ');
  return subject;
}

function availableBottles(ctx, userId, subjectId) {
  const balance = ctx.db.prepare('SELECT COALESCE(SUM(delta),0) AS n FROM xp_ledger WHERE user_id = ? AND subject_id = ?').get(userId, subjectId).n;
  const held = ctx.db
    .prepare(`SELECT COALESCE(SUM(bottles),0) AS n FROM redemptions WHERE user_id = ? AND subject_id = ? AND status = 'pending'`)
    .get(userId, subjectId).n;
  return balance - held;
}

const redemptionView = (r) => ({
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
  decidedBy: r.decided_by_name ?? null,
});

export default [
  [
    'GET',
    '/api/me',
    async (ctx) => {
      const user = ctx.requireUser();
      const klass = user.classId ? ctx.db.prepare('SELECT id, name, code FROM classes WHERE id = ?').get(user.classId) : null;
      const base = {
        user: { ...user, class: klass ? { id: klass.id, name: klass.name } : null },
        rules: {
          focusSeconds: RULES.defaultFocusSeconds,
          bottlePerSession: RULES.bottlePerSession,
          treatPerSession: RULES.treatPerSession,
          maxGapHours: RULES.maxGapSeconds / 3600,
        },
        species: SPECIES,
      };
      if (user.role !== 'student') return { ...base, pet: null, wallets: [], streak: null, today: null };

      const wallets = walletRows(ctx.db, user.id);
      const history = ctx.db
        .prepare(
          `SELECT s.*, sub.name AS subject_name FROM focus_sessions s JOIN subjects sub ON sub.id = s.subject_id
            WHERE s.user_id = ? ORDER BY s.started_at DESC LIMIT 8`,
        )
        .all(user.id);
      return {
        ...base,
        pet: loadPet(ctx.db, user.id, ctx.now),
        wallets,
        streak: streakFor(ctx.db, user.id, ctx.now),
        today: {
          sessions: sessionsToday(ctx.db, user.id, ctx.now),
          bottles: ctx.db
            .prepare('SELECT COALESCE(SUM(delta),0) AS n FROM xp_ledger WHERE user_id = ? AND created_at >= ?')
            .get(user.id, ctx.startOfToday).n,
        },
        recent: history.map((r) => ({
          id: r.id,
          subjectName: r.subject_name,
          state: r.state,
          minutes: r.gap_seconds ? Math.floor(r.gap_seconds / 60) : 0,
          startedAt: r.started_at,
          flagged: Boolean(r.flags),
        })),
      };
    },
  ],

  [
    'GET',
    '/api/leaderboard',
    async (ctx) => {
      const user = ctx.requireStudent();
      const subjectId = int(ctx.query.subjectId, { field: 'วิชา', min: 1 });
      const subject = ctx.db.prepare('SELECT * FROM subjects WHERE id = ? AND class_id = ?').get(subjectId, user.classId);
      if (!subject) throw notFound('ไม่พบวิชานี้ในห้องเรียนของคุณ');
      const board = leaderboard(ctx.db, subject.id, ctx.now);
      const mine = board.rows.find((r) => r.userId === user.id);
      return { ...board, me: mine ? mine.rank : null };
    },
  ],

  [
    'GET',
    '/api/redemptions',
    async (ctx) => {
      const user = ctx.requireStudent();
      const rows = ctx.db
        .prepare(
          `SELECT r.*, s.name AS subject_name, d.display_name AS decided_by_name
             FROM redemptions r JOIN subjects s ON s.id = r.subject_id
             LEFT JOIN users d ON d.id = r.decided_by
            WHERE r.user_id = ? ORDER BY r.created_at DESC LIMIT 50`,
        )
        .all(user.id);
      return { items: rows.map(redemptionView) };
    },
  ],

  [
    'POST',
    '/api/redemptions',
    async (ctx) => {
      const user = ctx.requireStudent();
      const subject = subjectForUser(ctx, ctx.body.subjectId);
      const bottles = int(ctx.body.bottles, { field: 'จำนวนขวด', min: 1, max: 999 });
      const note = ctx.body.note ? str(ctx.body.note, { field: 'หมายเหตุ', min: 1, max: 200 }) : null;

      if (bottles < subject.min_bottles) {
        throw bad(`วิชานี้แลกขั้นต่ำ ${subject.min_bottles} ขวด`);
      }
      const available = availableBottles(ctx, user.id, subject.id);
      if (bottles > available) throw conflict(`ขวดไม่พอ (มีอยู่ ${available} ขวดที่ใช้ได้)`, 'insufficient_bottles');

      const pendingCount = ctx.db
        .prepare(`SELECT COUNT(*) AS n FROM redemptions WHERE user_id = ? AND status = 'pending'`)
        .get(user.id).n;
      if (pendingCount >= 5) throw bad('มีคำขอรออนุมัติเยอะแล้ว รอครูตรวจก่อนนะ', 'too_many_pending');

      const points = round2(bottles * subject.points_per_bottle);
      const id = Number(
        ctx.db
          .prepare(
            `INSERT INTO redemptions (user_id, subject_id, bottles, points, status, student_note, created_at)
             VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
          )
          .run(user.id, subject.id, bottles, points, note, ctx.now).lastInsertRowid,
      );
      ctx.audit(user.id, 'redeem.request', { subjectId: subject.id, bottles, points });
      return { id, points, bottles, subjectName: subject.name };
    },
  ],

  [
    'POST',
    '/api/redemptions/:id/cancel',
    async (ctx) => {
      const user = ctx.requireStudent();
      const id = int(ctx.params.id, { field: 'รหัสคำขอ', min: 1 });
      const row = ctx.db.prepare('SELECT * FROM redemptions WHERE id = ?').get(id);
      if (!row) throw notFound('ไม่พบคำขอนี้');
      if (row.user_id !== user.id) throw forbidden();
      if (row.status !== 'pending') throw conflict('คำขอนี้ถูกดำเนินการแล้ว', 'already_decided');
      ctx.db.prepare(`UPDATE redemptions SET status = 'cancelled', decided_at = ? WHERE id = ?`).run(ctx.now, id);
      ctx.audit(user.id, 'redeem.cancel', { id });
      return { ok: true };
    },
  ],

  [
    'POST',
    '/api/pet/feed',
    async (ctx) => {
      const user = ctx.requireStudent();
      const pet = loadPet(ctx.db, user.id, ctx.now);
      if (!pet) throw notFound('ยังไม่มีสัตว์เลี้ยง');
      if (pet.treats < 1) throw conflict('ขนมหมดแล้ว! ไปนอนหลับเก็บขวดเพิ่มก่อนนะ', 'no_treats');
      ctx.tx(() => {
        ctx.db.prepare('INSERT INTO treat_ledger (user_id, delta, reason, created_at) VALUES (?, -1, ?, ?)').run(user.id, 'feed', ctx.now);
        ctx.db
          .prepare('UPDATE pets SET fullness = MIN(100, fullness + ?), happiness = MIN(100, happiness + ?), decays_at = ? WHERE user_id = ?')
          .run(RULES.feedFullness, RULES.feedHappiness, ctx.now, user.id);
      });
      return { ok: true, pet: loadPet(ctx.db, user.id, ctx.now) };
    },
  ],

  [
    'POST',
    '/api/pet/pat',
    async (ctx) => {
      const user = ctx.requireStudent();
      ctx.limiter.check(`pat:${user.id}`, 30, 300_000);
      const last = ctx.db
        .prepare(`SELECT created_at FROM audit WHERE actor_id = ? AND action = 'pet.pat' ORDER BY id DESC LIMIT 1`)
        .get(user.id);
      if (last && ctx.now - last.created_at < RULES.patCooldownMs) {
        throw conflict('ใจดีเกินไปแล้ว! ให้เขาหายใจก่อนนะ', 'pat_cooldown');
      }
      ctx.tx(() => {
        ctx.db
          .prepare('UPDATE pets SET happiness = MIN(100, happiness + ?), decays_at = ? WHERE user_id = ?')
          .run(RULES.patHappiness, ctx.now, user.id);
        ctx.audit(user.id, 'pet.pat', {});
      });
      return { ok: true, pet: loadPet(ctx.db, user.id, ctx.now) };
    },
  ],

  [
    'POST',
    '/api/pet/rename',
    async (ctx) => {
      const user = ctx.requireStudent();
      const name = str(ctx.body.name, { field: 'ชื่อสัตว์เลี้ยง', min: 1, max: 20 });
      const changes = ctx.db.prepare('UPDATE pets SET name = ? WHERE user_id = ?').run(name, user.id).changes;
      if (!changes) throw notFound('ยังไม่มีสัตว์เลี้ยง');
      return { ok: true, pet: loadPet(ctx.db, user.id, ctx.now) };
    },
  ],

  [
    'GET',
    '/api/subjects/:id/summary',
    async (ctx) => {
      const user = ctx.requireStudent();
      const subject = subjectForUser(ctx, ctx.params.id);
      const board = leaderboard(ctx.db, subject.id, ctx.now);
      const mine = board.rows.find((r) => r.userId === user.id);
      return {
        subject: {
          id: subject.id,
          name: subject.name,
          pointsPerBottle: subject.points_per_bottle,
          minBottles: subject.min_bottles,
          focusSeconds: subject.focus_seconds,
          dailyCap: subject.daily_cap,
        },
        me: mine ?? { bottles: 0, rank: null },
        leaderboard: board.rows.slice(0, 10),
        levelHint: levelFromMinutes(0),
      };
    },
  ],
];
