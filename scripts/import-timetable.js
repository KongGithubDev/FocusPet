/**
 * นำเข้าตารางเรียนของห้องหนึ่งจากไฟล์ JSON (P1-3)
 *
 *   node scripts/import-timetable.js M613 public/data/timetable.json
 *   node scripts/import-timetable.js M613 timetable-m613.json --dry-run
 *   node scripts/import-timetable.js --list
 *
 * พารามิเตอร์ตัวแรกคือ "รหัสห้อง" (classes.code) ไม่ใช่ชื่อห้อง
 * รูปแบบไฟล์ดูได้จาก public/data/timetable.json (periods[] + days[].slots)
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { openDb } from '../server/db.js';
import { validateTimetable, saveTimetable } from '../server/routes/admin.js';

const DB_PATH = process.env.DB_PATH ?? resolve('data/app.db');
const dryRun = process.argv.includes('--dry-run');
const list = process.argv.includes('--list');
const [code, file] = process.argv.slice(2).filter((a) => !a.startsWith('--'));

const db = openDb(DB_PATH);

if (list || !code) {
  const rows = db
    .prepare(
      `SELECT c.code, c.name, t.updated_at,
              (SELECT COUNT(*) FROM users u WHERE u.class_id = c.id AND u.role='student' AND u.disabled=0) AS students
         FROM classes c LEFT JOIN timetables t ON t.class_id = c.id ORDER BY c.name`,
    )
    .all();
  console.log('ห้องเรียนในระบบ:');
  for (const r of rows) {
    const when = r.updated_at ? new Date(r.updated_at).toLocaleString('th-TH') : 'ยังไม่มีตารางเรียน';
    console.log(`  ${r.code.padEnd(10)} ${r.name.padEnd(12)} นักเรียน ${String(r.students).padStart(3)} · ${when}`);
  }
  if (!code) console.log('\nใช้: node scripts/import-timetable.js <รหัสห้อง> <ไฟล์.json>');
  db.close();
  process.exit(0);
}

if (!file) {
  console.error('! ต้องระบุไฟล์ JSON ของตารางเรียน');
  process.exit(1);
}
const path = resolve(file);
if (!existsSync(path)) {
  console.error(`! ไม่พบไฟล์ ${path}`);
  process.exit(1);
}

const klass = db.prepare('SELECT id, name, code FROM classes WHERE code = ?').get(String(code).toUpperCase());
if (!klass) {
  console.error(`! ไม่พบห้องรหัส ${code} — ดูรายการด้วย --list`);
  process.exit(1);
}

let data;
try {
  data = validateTimetable(JSON.parse(readFileSync(path, 'utf8')));
} catch (err) {
  console.error(`! ตารางเรียนไม่ถูกต้อง: ${err.message}`);
  process.exit(1);
}

console.log(`• ตารางเรียนของ ${klass.name} (${klass.code}): ${data.periods.length} คาบ · ${data.days.length} วัน`);
const filled = data.days.reduce((a, d) => a + Object.keys(d.slots).length, 0);
console.log(`  ช่องที่มีวิชา ${filled} ช่อง`);

if (dryRun) {
  console.log('(โหมด --dry-run: ยังไม่เขียนฐานข้อมูล)');
  db.close();
  process.exit(0);
}

const now = Date.now();
saveTimetable(db, klass.id, data, { now, userId: null });
db.prepare('INSERT INTO audit (actor_id, action, meta, created_at) VALUES (NULL, ?, ?, ?)').run(
  'timetable.import',
  JSON.stringify({ classCode: klass.code, file: path, periods: data.periods.length }),
  now,
);
console.log('• บันทึกตารางเรียนเรียบร้อย — นักเรียนห้องนี้จะเห็นตารางของตัวเองทันที');
db.close();
