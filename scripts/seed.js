/**
 * Seed ข้อมูลเริ่มต้นของระบบ (รันซ้ำได้ ไม่ลบข้อมูลเดิม)
 *
 *   node scripts/seed.js                 สร้างห้อง/วิชา/ทะเบียน/ตารางเรียน + บัญชีผู้ดูแลระบบ
 *   node scripts/seed.js --demo          เพิ่มบัญชีครู/นักเรียนตัวอย่างสำหรับทดลองเล่น (ห้ามใช้กับข้อมูลจริง)
 *   node scripts/seed.js --reset         ลบฐานข้อมูลเดิมแล้วสร้างใหม่
 *
 * รหัสผ่านทุกบัญชีถูกสุ่มใหม่ทุกครั้งที่สร้าง และถูกตั้งเป็น "ต้องเปลี่ยนรหัสเมื่อเข้าครั้งแรก"
 * รหัสจะถูกพิมพ์ออกหน้าจอและเขียนลงไฟล์ `data/initial-credentials.txt` (ไฟล์นี้อยู่ใน .gitignore)
 */
import { rmSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, tx } from '../server/db.js';
import { hashPassword, randomPassword } from '../server/lib.js';
import { ROSTER, ROSTER_CLASS, rosterCount, upsertRosterEntry } from '../server/roster.js';
import { validateTimetable, saveTimetable } from '../server/routes/admin.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DB_PATH = process.env.DB_PATH ?? resolve('data/app.db');
const reset = process.argv.includes('--reset');
const withDemo = process.argv.includes('--demo');

if (reset) {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = DB_PATH + suffix;
    if (existsSync(file)) rmSync(file);
  }
  console.log('• ลบฐานข้อมูลเดิมแล้ว');
}

const db = openDb(DB_PATH);
const now = Date.now();
const created = [];

function createUser({ username, role, displayName, classId = null }) {
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (existing) return existing.id;
  const password = randomPassword(12);
  const id = Number(
    db
      .prepare(
        `INSERT INTO users (username, password_hash, role, display_name, class_id, created_at, must_change_password)
         VALUES (?, ?, ?, ?, ?, ?, 1)`,
      )
      .run(username, hashPassword(password), role, displayName, classId, now).lastInsertRowid,
  );
  created.push({ username, role, password });
  return id;
}

/* -------------------------------------------------- ห้องจริง + ทะเบียน + วิชา */

const ROOM_SUBJECTS = [
  { name: 'ภาษาไทย', points: 0.5, min: 2, cap: 8 },
  { name: 'คณิตศาสตร์', points: 0.5, min: 2, cap: 8 },
  { name: 'วิทยาศาสตร์', points: 1, min: 1, cap: 8 },
  { name: 'ภาษาอังกฤษ', points: 0.75, min: 1, cap: 6 },
  { name: 'สังคมศึกษา', points: 0.5, min: 1, cap: 6 },
];

const adminId = createUser({ username: 'admin', role: 'admin', displayName: 'ผู้ดูแลระบบ' });

const homeroomId = tx(db, () => {
  let klass = db.prepare('SELECT id FROM classes WHERE code = ?').get(ROSTER_CLASS.code);
  if (!klass) {
    klass = {
      id: Number(
        db
          .prepare('INSERT INTO classes (name, code, created_at) VALUES (?, ?, ?)')
          .run(ROSTER_CLASS.name, ROSTER_CLASS.code, now).lastInsertRowid,
      ),
    };
    console.log(`• สร้างห้อง ${ROSTER_CLASS.name} (${ROSTER_CLASS.code})`);
  }

  // ทะเบียนนักเรียน: ถ้ายังว่าง ให้ใส่ค่าตั้งต้นจาก server/roster.js
  // (รายชื่อจริงทั้งห้องให้ใช้ `npm run import:roster <ไฟล์.csv>`)
  if (rosterCount(db) === 0) {
    for (const s of ROSTER) {
      upsertRosterEntry(db, { id: s.id, name: s.name, classCode: ROSTER_CLASS.code, className: ROSTER_CLASS.name }, now);
    }
    console.log(`• ใส่ทะเบียนนักเรียนตั้งต้น ${ROSTER.length} คน`);
  }

  const teacher = db.prepare("SELECT id FROM users WHERE role = 'teacher' AND disabled = 0 ORDER BY id LIMIT 1").get();
  const has = db.prepare('SELECT 1 AS ok FROM subjects WHERE class_id = ? AND name = ?');
  const insert = db.prepare(
    `INSERT INTO subjects (class_id, name, teacher_id, points_per_bottle, min_bottles, focus_seconds, daily_cap, active, created_at)
     VALUES (?, ?, ?, ?, ?, 600, ?, 1, ?)`,
  );
  for (const s of ROOM_SUBJECTS) {
    if (has.get(klass.id, s.name)) continue;
    insert.run(klass.id, s.name, teacher?.id ?? adminId, s.points, s.min, s.cap, now);
    console.log(`• เพิ่มวิชา ${s.name} ให้ ${ROSTER_CLASS.name}`);
  }
  return klass.id;
});

/* ----------------------------------------------------------- ตารางเรียนของห้อง */

const timetableFile = resolve(ROOT, 'public/data/timetable.json');
if (!db.prepare('SELECT 1 AS ok FROM timetables WHERE class_id = ?').get(homeroomId) && existsSync(timetableFile)) {
  try {
    const data = validateTimetable(JSON.parse(readFileSync(timetableFile, 'utf8')));
    saveTimetable(db, homeroomId, data, { now, userId: adminId });
    console.log(`• นำเข้าตารางเรียนของ ${ROSTER_CLASS.name} จาก public/data/timetable.json`);
  } catch (err) {
    console.warn(`! ข้ามการนำเข้าตารางเรียน: ${err.message}`);
  }
}

/* ----------------------------------------------------- บัญชีตัวอย่าง (--demo) */

if (withDemo) {
  const demoStudents = [
    { username: 'student1', displayName: 'น้องมีน', species: 'cat', petName: 'ขนมปัง' },
    { username: 'student2', displayName: 'น้องข้าวปั้น', species: 'bunny', petName: 'โมจิ' },
    { username: 'student3', displayName: 'น้องฟ้า', species: 'fox', petName: 'จิ้ง' },
  ];
  tx(db, () => {
    let klass = db.prepare('SELECT id FROM classes WHERE code = ?').get('DEMO-A');
    if (!klass) {
      klass = {
        id: Number(
          db.prepare('INSERT INTO classes (name, code, created_at) VALUES (?, ?, ?)').run('ห้องสาธิต', 'DEMO-A', now)
            .lastInsertRowid,
        ),
      };
    }
    const teacherId = createUser({ username: 'teacher.demo', role: 'teacher', displayName: 'ครูสาธิต' });
    const has = db.prepare('SELECT 1 AS ok FROM subjects WHERE class_id = ? AND name = ?');
    for (const s of ROOM_SUBJECTS.slice(0, 3)) {
      if (has.get(klass.id, s.name)) continue;
      db.prepare(
        `INSERT INTO subjects (class_id, name, teacher_id, points_per_bottle, min_bottles, focus_seconds, daily_cap, active, created_at)
         VALUES (?, ?, ?, ?, ?, 600, ?, 1, ?)`,
      ).run(klass.id, s.name, teacherId, s.points, s.min, s.cap, now);
    }
    const insertPet = db.prepare(
      'INSERT INTO pets (user_id, name, species, fullness, happiness, decays_at, born_at) VALUES (?, ?, ?, 70, 70, ?, ?)',
    );
    for (const s of demoStudents) {
      const id = createUser({ username: s.username, role: 'student', displayName: s.displayName, classId: klass.id });
      if (!db.prepare('SELECT 1 AS ok FROM pets WHERE user_id = ?').get(id)) {
        insertPet.run(id, s.petName, s.species, now, now);
      }
    }
  });
  console.log('• สร้างบัญชีตัวอย่างในห้องสาธิต (DEMO-A) — ปิดบัญชีเหล่านี้ก่อนใช้งานจริงด้วย npm run harden');
}

/* ------------------------------------------------------------------- สรุปผล */

if (created.length) {
  const lines = [
    `FocusPet — รหัสผ่านเริ่มต้น (สร้างเมื่อ ${new Date(now).toISOString()})`,
    'ทุกบัญชีต้องตั้งรหัสผ่านใหม่ทันทีที่เข้าสู่ระบบครั้งแรก',
    '',
    ...created.map((c) => `${c.role.padEnd(8)} ${c.username.padEnd(16)} ${c.password}`),
    '',
    'เก็บไฟล์นี้ให้ปลอดภัย และลบทิ้งเมื่อแจกรหัสครบแล้ว',
  ];
  const out = resolve(ROOT, 'data/initial-credentials.txt');
  writeFileSync(out, `${lines.join('\n')}\n`, 'utf8');
  console.log(`\n${lines.join('\n')}\n`);
  console.log(`• เขียนรหัสผ่านลงไฟล์ ${out} (อยู่ใน .gitignore)`);
} else {
  console.log('• บัญชีผู้ใช้ครบแล้ว ไม่ได้สร้างรหัสผ่านใหม่');
}
console.log(`• ฐานข้อมูล: ${DB_PATH}`);

db.close();
