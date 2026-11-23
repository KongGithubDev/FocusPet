/**
 * กู้คืนฐานข้อมูลจากไฟล์สำรอง (P0-2 — ทดสอบการกู้คืนอย่างน้อย 1 ครั้งก่อนใช้งานจริง)
 *
 *   node scripts/restore.js                       แสดงรายการไฟล์สำรองที่มี
 *   node scripts/restore.js backups/app-....db    ดูว่าไฟล์นั้นมีข้อมูลอะไร (ยังไม่เขียนทับ)
 *   node scripts/restore.js backups/app-....db --yes   กู้คืนจริง
 *
 * ก่อนเขียนทับ ไฟล์ปัจจุบันจะถูกย้ายไปเป็น <db>.before-restore-<เวลา> เสมอ
 * ต้องหยุดเซิร์ฟเวอร์ก่อนกู้คืน (ไม่งั้นไฟล์ที่เปิดค้างอยู่จะทำให้ข้อมูลไม่ตรง)
 */
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DB_PATH = resolve(process.env.DB_PATH ?? resolve(ROOT, 'data/app.db'));
const BACKUP_DIR = resolve(process.env.BACKUP_DIR ?? resolve(ROOT, 'backups'));

const args = process.argv.slice(2).filter((a) => a !== '--yes');
const confirmed = process.argv.includes('--yes');
const source = args[0] ? resolve(args[0]) : null;

if (!source) {
  if (!existsSync(BACKUP_DIR)) {
    console.error(`! ยังไม่มีโฟลเดอร์สำรอง ${BACKUP_DIR} — รัน npm run backup ก่อน`);
    process.exit(1);
  }
  const files = readdirSync(BACKUP_DIR)
    .filter((n) => /^app-\d{8}-\d{4}\.db$/.test(n))
    .sort()
    .reverse();
  console.log(`ไฟล์สำรองใน ${BACKUP_DIR}:`);
  for (const name of files) {
    const s = statSync(join(BACKUP_DIR, name));
    console.log(`  ${name}  ${(s.size / 1024).toFixed(0)} KB  ${new Date(s.mtimeMs).toLocaleString('th-TH')}`);
  }
  if (!files.length) console.log('  (ยังไม่มีไฟล์สำรอง)');
  console.log('\nกู้คืนด้วย: node scripts/restore.js <ไฟล์> --yes');
  process.exit(0);
}

if (!existsSync(source)) {
  console.error(`! ไม่พบไฟล์ ${source}`);
  process.exit(1);
}

// ตรวจไฟล์สำรองก่อน — ถ้าเสียหายจะไม่แตะไฟล์ที่ใช้งานอยู่
{
  const db = new DatabaseSync(source, { readOnly: true });
  const verdict = Object.values(db.prepare('PRAGMA integrity_check').get())[0];
  const version = db.prepare('PRAGMA user_version').get().user_version;
  const counts = db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM classes) AS classes,
              (SELECT COUNT(*) FROM subjects) AS subjects, (SELECT COUNT(*) FROM focus_sessions) AS sessions,
              (SELECT COALESCE(SUM(delta),0) FROM xp_ledger) AS bottles`,
    )
    .get();
  db.close();
  if (verdict !== 'ok') {
    console.error(`! ไฟล์สำรองเสียหาย: ${verdict} — ไม่กู้คืน`);
    process.exit(1);
  }
  console.log(`ไฟล์สำรอง: ${source}`);
  console.log(
    `  schema v${version} · ผู้ใช้ ${counts.users} · ห้อง ${counts.classes} · วิชา ${counts.subjects} · เซสชัน ${counts.sessions} · ขวดคงเหลือ ${counts.bottles}`,
  );
}

if (!confirmed) {
  console.log(`\nยังไม่ได้กู้คืน (ไม่มี --yes) · ปลายทางที่จะถูกเขียนทับ: ${DB_PATH}`);
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
if (existsSync(DB_PATH)) {
  renameSync(DB_PATH, `${DB_PATH}.before-restore-${stamp}`);
  console.log(`• ย้ายไฟล์เดิมไปเป็น ${DB_PATH}.before-restore-${stamp}`);
}
for (const suffix of ['-wal', '-shm']) {
  if (existsSync(DB_PATH + suffix)) rmSync(DB_PATH + suffix);
}

copyFileSync(source, DB_PATH);

// เปิดด้วยการตั้งค่าเดียวกับเซิร์ฟเวอร์เพื่อยืนยันว่าใช้งานต่อได้
{
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  const users = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  db.close();
  console.log(`• กู้คืนสำเร็จ: ${DB_PATH} (ผู้ใช้ ${users} คน)`);
}
console.log('• เริ่มเซิร์ฟเวอร์ใหม่ แล้วตรวจ /healthz กับการล็อกอินหนึ่งบัญชี');
