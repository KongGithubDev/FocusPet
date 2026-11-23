/**
 * เตรียมฐานข้อมูลที่ใช้งานอยู่ให้พร้อมสำหรับข้อมูลจริง (P0-1)
 *
 *   node scripts/harden.js                ตรวจและแก้: รหัสผ่านตัวอย่าง → สุ่มใหม่, ปิดบัญชีเดโม
 *   node scripts/harden.js --dry-run      ดูว่าจะเปลี่ยนอะไรโดยไม่แก้จริง
 *   node scripts/harden.js --delete-demo  ลบบัญชีเดโมทิ้งแทนการปิดใช้งาน
 *   node scripts/harden.js --rotate-all   สุ่มรหัสผ่านใหม่ให้ทุกบัญชีครู/แอดมิน (ไม่ใช่แค่ที่อ่อน)
 *
 * ทุกบัญชีที่ถูกสุ่มรหัสใหม่จะถูกตั้ง `must_change_password = 1` และเซสชันเดิมถูกยกเลิกทั้งหมด
 */
import { writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, tx } from '../server/db.js';
import { hashPassword, verifyPassword, randomPassword, WEAK_PASSWORDS } from '../server/lib.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DB_PATH = process.env.DB_PATH ?? resolve('data/app.db');
const dryRun = process.argv.includes('--dry-run');
const deleteDemo = process.argv.includes('--delete-demo');
const rotateAll = process.argv.includes('--rotate-all');

/** บัญชีตัวอย่างที่มาจาก seed รุ่นเก่า — ห้ามเหลือไว้ในระบบที่มีข้อมูลเด็กจริง */
const DEMO_USERNAMES = [
  'student1',
  'student2',
  'student3',
  'student4',
  'student5',
  'student6',
  'teacher.pim',
  'teacher.nat',
  'teacher.kai',
  'teacher.demo',
];

const db = openDb(DB_PATH);
const now = Date.now();
const rotated = [];
const notes = [];

const users = db
  .prepare('SELECT id, username, role, display_name, password_hash, disabled, password_changed_at FROM users')
  .all();

tx(db, () => {
  for (const user of users) {
    const isDemo = DEMO_USERNAMES.includes(user.username.toLowerCase());
    // scrypt ช้า — ตรวจรหัสอ่อนเฉพาะบัญชีที่ยังไม่เคยเปลี่ยนรหัสด้วยตัวเอง
    const weak =
      user.password_changed_at === null &&
      [...WEAK_PASSWORDS].some((candidate) => verifyPassword(candidate, user.password_hash));

    if (isDemo) {
      if (deleteDemo) {
        notes.push(`ลบบัญชีเดโม ${user.username}`);
        if (!dryRun) {
          db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(user.id);
          db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
        }
      } else if (!user.disabled) {
        notes.push(`ปิดบัญชีเดโม ${user.username}`);
        if (!dryRun) {
          db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(user.id);
          db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(user.id);
        }
      } else {
        notes.push(`บัญชีเดโม ${user.username} ถูกปิดอยู่แล้ว`);
      }
      continue;
    }

    const needsRotate = weak || (rotateAll && user.role !== 'student');
    if (!needsRotate) continue;
    const password = randomPassword(12);
    rotated.push({ username: user.username, role: user.role, password, why: weak ? 'รหัสตัวอย่าง' : 'สุ่มใหม่ตามคำสั่ง' });
    if (!dryRun) {
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, password_changed_at = ? WHERE id = ?').run(
        hashPassword(password),
        now,
        user.id,
      );
      db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(user.id);
    }
  }

  // นักเรียนที่ยังใช้รหัสเดิมแต่ไม่เคยเปลี่ยนรหัสเอง → บังคับเปลี่ยนตอนเข้าครั้งถัดไป
  const forced = db
    .prepare(
      `UPDATE users SET must_change_password = 1
        WHERE role = 'student' AND disabled = 0 AND password_changed_at IS NULL AND must_change_password = 0`,
    );
  if (!dryRun) {
    const changes = forced.run().changes;
    if (changes) notes.push(`ตั้งค่า "ต้องเปลี่ยนรหัสผ่าน" ให้นักเรียน ${changes} คนที่ยังไม่เคยเปลี่ยนรหัสเอง`);
  }

  if (!dryRun) {
    db.prepare('INSERT INTO audit (actor_id, action, meta, created_at) VALUES (NULL, ?, ?, ?)').run(
      'system.harden',
      JSON.stringify({ rotated: rotated.length, demoHandled: deleteDemo ? 'deleted' : 'disabled' }),
      now,
    );
  }
});

for (const note of notes) console.log(`• ${note}`);

if (rotated.length) {
  const lines = [
    `FocusPet — รหัสผ่านใหม่จาก harden (${new Date(now).toISOString()})`,
    'ทุกบัญชีต้องตั้งรหัสผ่านใหม่ทันทีที่เข้าสู่ระบบครั้งถัดไป',
    '',
    ...rotated.map((r) => `${r.role.padEnd(8)} ${r.username.padEnd(16)} ${r.password}   (${r.why})`),
  ];
  console.log(`\n${lines.join('\n')}\n`);
  if (!dryRun) {
    const out = resolve(ROOT, 'data/rotated-credentials.txt');
    writeFileSync(out, `${lines.join('\n')}\n`, 'utf8');
    console.log(`• เขียนรหัสผ่านใหม่ลงไฟล์ ${out} (อยู่ใน .gitignore) — แจกแล้วลบไฟล์ทิ้ง`);
  }
} else {
  console.log('• ไม่พบบัญชีที่ใช้รหัสผ่านตัวอย่าง');
}

if (dryRun) console.log('\n(โหมด --dry-run: ยังไม่มีการแก้ไขฐานข้อมูล)');

const left = db
  .prepare(
    `SELECT COUNT(*) AS n FROM users WHERE disabled = 0 AND username IN (${DEMO_USERNAMES.map(() => '?').join(',')})`,
  )
  .get(...DEMO_USERNAMES).n;
console.log(`• บัญชีเดโมที่ยังเปิดใช้งานอยู่: ${left}`);

db.close();
