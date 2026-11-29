import { dayKey, shiftDayKey, TZ_OFFSET_MINUTES } from './db.js';

/** Playable species. `ears`/`accent` drive the SVG renderer on the client. */
export const SPECIES = [
  { id: 'cat', name: 'แมวน้อย', emoji: '🐱' },
  { id: 'bunny', name: 'กระต่าย', emoji: '🐰' },
  { id: 'fox', name: 'จิ้งจอก', emoji: '🦊' },
  { id: 'penguin', name: 'เพนกวิน', emoji: '🐧' },
  { id: 'frog', name: 'กบเขียว', emoji: '🐸' },
  { id: 'dragon', name: 'มังกรจิ๋ว', emoji: '🐲' },
];

export const SPECIES_IDS = SPECIES.map((s) => s.id);

export const RULES = {
  defaultFocusSeconds: 600, // 10 นาที
  minFocusSeconds: 60,
  maxFocusSeconds: 3600,
  bottlePerSession: 1,
  treatPerSession: 1,
  streakBonus3: 1,
  streakBonus7: 2,
  maxGapSeconds: 3 * 3600, // ปล่อยทิ้งไว้นานกว่านี้ถือว่า session ตาย
  staleBeatMs: 45_000, // heartbeat ล่าสุดเก่ากว่าที่ client แจ้ง = สัญญาณขาด
  staleSessionMs: 6 * 3600 * 1000,
  decayPerHourFullness: 14,
  decayPerHourHappiness: 8,
  feedFullness: 35,
  feedHappiness: 25,
  patHappiness: 3,
  patCooldownMs: 45_000,
};

const LEVEL_TITLES = [
  [1, 'ตัวจิ๋ว'],
  [3, 'เด็กน้อย'],
  [5, 'วัยซน'],
  [8, 'นักสำรวจ'],
  [12, 'ฮีโร่ห้องเรียน'],
  [17, 'ตำนานโรงเรียน'],
];

/** Total focus minutes needed to reach a level (level 1 = 0). */
export function minutesForLevel(level) {
  return (15 * (level - 1) * level) / 2;
}

export function levelFromMinutes(minutes) {
  let level = 1;
  while (minutes >= minutesForLevel(level + 1) && level < 99) level++;
  return level;
}

export function titleForLevel(level) {
  let title = LEVEL_TITLES[0][1];
  for (const [min, name] of LEVEL_TITLES) if (level >= min) title = name;
  return title;
}

export function applyDecay(pet, now) {
  const hours = Math.max(0, (now - pet.decays_at) / 3_600_000);
  if (hours < 0.01) return pet;
  return {
    ...pet,
    fullness: clamp(pet.fullness - hours * RULES.decayPerHourFullness, 0, 100),
    happiness: clamp(pet.happiness - hours * RULES.decayPerHourHappiness, 0, 100),
    decays_at: now,
  };
}

export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/**
 * บวกค่าความอิ่ม/ความสุขให้สัตว์เลี้ยง — คิดการลดลงตามเวลาที่ผ่านมาก่อนเสมอ
 * (ถ้าบวกจากค่าที่เก็บไว้ตรง ๆ แล้วตั้ง decays_at = now ค่าที่ลดลงระหว่างนั้นจะหายไปหมด)
 */
export function boostPet(db, userId, now, { fullness = 0, happiness = 0 } = {}) {
  const row = db.prepare('SELECT * FROM pets WHERE user_id = ?').get(userId);
  if (!row) return;
  const pet = applyDecay(row, now);
  db.prepare('UPDATE pets SET fullness = ?, happiness = ?, decays_at = ? WHERE user_id = ?').run(
    clamp(pet.fullness + fullness, 0, 100),
    clamp(pet.happiness + happiness, 0, 100),
    now,
    userId,
  );
}

/* --------------------------------------------------------------- pet state */

export function loadPet(db, userId, now) {
  const row = db.prepare('SELECT * FROM pets WHERE user_id = ?').get(userId);
  if (!row) return null;
  const pet = applyDecay(row, now);
  const stats = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN state = 'completed' THEN gap_seconds ELSE 0 END), 0) AS seconds,
         COUNT(CASE WHEN state = 'completed' THEN 1 END) AS sessions
       FROM focus_sessions WHERE user_id = ?`,
    )
    .get(userId);
  const treats = db.prepare('SELECT COALESCE(SUM(delta), 0) AS n FROM treat_ledger WHERE user_id = ?').get(userId).n;
  const minutes = Math.floor(stats.seconds / 60);
  const level = levelFromMinutes(minutes);
  const nextAt = minutesForLevel(level + 1);
  return {
    name: pet.name,
    species: pet.species,
    fullness: Math.round(pet.fullness),
    happiness: Math.round(pet.happiness),
    treats,
    minutes,
    sessions: stats.sessions,
    level,
    title: titleForLevel(level),
    levelStartMinutes: minutesForLevel(level),
    nextLevelMinutes: nextAt,
    progress: nextAt > minutesForLevel(level) ? (minutes - minutesForLevel(level)) / (nextAt - minutesForLevel(level)) : 0,
    bornAt: pet.born_at,
  };
}

/* ------------------------------------------------------------------ wallet */

/** Bottles per subject for one student, with pending (held) amounts. */
export function walletRows(db, userId) {
  const user = db.prepare('SELECT class_id FROM users WHERE id = ?').get(userId);
  if (!user?.class_id) return [];
  return db
    .prepare(
      `SELECT s.id, s.name, s.points_per_bottle, s.min_bottles, s.focus_seconds, s.daily_cap,
              s.teacher_id, t.display_name AS teacher_name,
              COALESCE(w.bottles, 0) AS bottles,
              COALESCE(w.lifetime, 0) AS lifetime,
              COALESCE(h.held, 0) AS held
         FROM subjects s
         LEFT JOIN users t ON t.id = s.teacher_id
         LEFT JOIN (
            SELECT subject_id, SUM(delta) AS bottles, SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END) AS lifetime
              FROM xp_ledger WHERE user_id = ? GROUP BY subject_id
         ) w ON w.subject_id = s.id
         LEFT JOIN (
            SELECT subject_id, SUM(bottles) AS held FROM redemptions
             WHERE user_id = ? AND status = 'pending' GROUP BY subject_id
         ) h ON h.subject_id = s.id
        WHERE s.class_id = ? AND s.active = 1
        ORDER BY s.name COLLATE NOCASE`,
    )
    .all(userId, userId, user.class_id)
    .map((r) => ({
      subjectId: r.id,
      name: r.name,
      teacherName: r.teacher_name,
      pointsPerBottle: r.points_per_bottle,
      minBottles: r.min_bottles,
      focusSeconds: r.focus_seconds,
      dailyCap: r.daily_cap,
      bottles: r.bottles,
      lifetime: r.lifetime,
      held: r.held,
      available: Math.max(0, r.bottles - r.held),
      pointsValue: Math.round(Math.max(0, r.bottles - r.held) * r.points_per_bottle * 100) / 100,
    }));
}

/* ------------------------------------------------------------------ streak */

export function streakFor(db, userId, now) {
  const rows = db
    .prepare(
      `SELECT DISTINCT ended_at FROM focus_sessions
        WHERE user_id = ? AND state = 'completed' AND ended_at IS NOT NULL
        ORDER BY ended_at DESC LIMIT 800`,
    )
    .all(userId);
  const days = new Set(rows.map((r) => dayKey(r.ended_at)));
  if (!days.size) return { current: 0, best: 0, today: false };

  const today = dayKey(now);
  let cursor = days.has(today) ? today : shiftDayKey(today, -1);
  let current = 0;
  while (days.has(cursor)) {
    current++;
    cursor = shiftDayKey(cursor, -1);
  }

  // best streak over the whole history
  const sorted = [...days].sort();
  let best = 0;
  let run = 0;
  let prev = null;
  for (const day of sorted) {
    run = prev && shiftDayKey(prev, 1) === day ? run + 1 : 1;
    best = Math.max(best, run);
    prev = day;
  }
  return { current, best, today: days.has(today) };
}

export function sessionsToday(db, userId, now) {
  const start = startOfDayMs(now);
  return db
    .prepare(`SELECT COUNT(*) AS n FROM focus_sessions WHERE user_id = ? AND state = 'completed' AND ended_at >= ?`)
    .get(userId, start).n;
}

export function startOfDayMs(now) {
  const offset = TZ_OFFSET_MINUTES * 60_000;
  const shifted = now + offset;
  return shifted - (shifted % 86_400_000) - offset;
}

/* ------------------------------------------------------------- leaderboard */

export function leaderboard(db, subjectId, now, limit = 20) {
  const subject = db.prepare('SELECT id, class_id, name FROM subjects WHERE id = ?').get(subjectId);
  if (!subject) return null;
  const rows = db
    .prepare(
      `SELECT u.id, u.display_name, p.species, p.name AS pet_name,
              COALESCE(SUM(l.delta), 0) AS bottles
         FROM users u
         JOIN subjects s ON s.class_id = u.class_id AND s.id = ?
         LEFT JOIN xp_ledger l ON l.user_id = u.id AND l.subject_id = s.id
         LEFT JOIN pets p ON p.user_id = u.id
        WHERE u.role = 'student' AND u.disabled = 0
        GROUP BY u.id
        ORDER BY bottles DESC, u.display_name
        LIMIT ?`,
    )
    .all(subjectId, limit);
  const minutes = new Map(
    db
      .prepare(
        `SELECT user_id, COALESCE(SUM(gap_seconds), 0) AS s FROM focus_sessions
          WHERE state = 'completed' GROUP BY user_id`,
      )
      .all()
      .map((r) => [r.user_id, r.s]),
  );
  return {
    subject: { id: subject.id, name: subject.name },
    rows: rows.map((r, i) => ({
      rank: i + 1,
      userId: r.id,
      displayName: r.display_name,
      species: r.species,
      petName: r.pet_name,
      bottles: r.bottles,
      level: levelFromMinutes(Math.floor((minutes.get(r.id) ?? 0) / 60)),
      isToday: false,
    })),
  };
}

/** วิชาตั้งต้นของห้องใหม่ (ใช้ทั้ง seed และตอนนักเรียนสมัครเข้าห้องที่ยังไม่มีในระบบ) */
export const DEFAULT_SUBJECTS = [
  { name: 'ภาษาไทย', points: 0.5, min: 2, cap: 8 },
  { name: 'คณิตศาสตร์', points: 0.5, min: 2, cap: 8 },
  { name: 'วิทยาศาสตร์', points: 1, min: 1, cap: 8 },
  { name: 'ภาษาอังกฤษ', points: 0.75, min: 1, cap: 6 },
  { name: 'สังคมศึกษา', points: 0.5, min: 1, cap: 6 },
];

/**
 * เพิ่มวิชาตั้งต้นให้ห้อง (ข้ามวิชาที่มีชื่อซ้ำ) — คืนจำนวนวิชาที่เพิ่ม
 * วิชาที่สร้างแบบนี้ยัง "ไม่มีครูผู้สอน" ครูกด "เพิ่มวิชาที่ฉันสอน" ด้วยชื่อเดียวกันเพื่อรับไปดูแล
 * (ระหว่างนั้นผู้ดูแลระบบเห็นและอนุมัติคำขอแลกคะแนนได้)
 */
export function addDefaultSubjects(db, classId, now = Date.now()) {
  const has = db.prepare('SELECT 1 AS ok FROM subjects WHERE class_id = ? AND name = ?');
  const insert = db.prepare(
    `INSERT INTO subjects (class_id, name, teacher_id, points_per_bottle, min_bottles, focus_seconds, daily_cap, active, created_at)
     VALUES (?, ?, NULL, ?, ?, 600, ?, 1, ?)`,
  );
  let added = 0;
  for (const s of DEFAULT_SUBJECTS) {
    if (has.get(classId, s.name)) continue;
    insert.run(classId, s.name, s.points, s.min, s.cap, now);
    added++;
  }
  return added;
}

/** ชั้น (ม.1–6) + ห้องที่ (1–99) → รหัส/ชื่อห้องรูปแบบเดียวกับทะเบียน เช่น M613 / ม.6/13 */
export function classFromGradeRoom(grade, room) {
  return { code: `M${grade}${room}`, name: `ม.${grade}/${room}` };
}

/** หาห้องจากรหัส ถ้าไม่มีให้สร้าง — คืน { id, created } (เรียกใน transaction) */
export function ensureClass(db, { code, name }, now = Date.now()) {
  const found = db.prepare('SELECT id FROM classes WHERE code = ?').get(code);
  if (found) return { id: found.id, created: false };
  const id = Number(db.prepare('INSERT INTO classes (name, code, created_at) VALUES (?, ?, ?)').run(name, code, now).lastInsertRowid);
  return { id, created: true };
}
