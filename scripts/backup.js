/**
 * สำรองฐานข้อมูล (P0-2)
 *
 *   node scripts/backup.js                สำรองไปที่ backups/app-YYYYMMDD-HHmm.db
 *   node scripts/backup.js --keep 30      เก็บย้อนหลัง 30 วัน (ค่าตั้งต้น 14 วัน)
 *   node scripts/backup.js --out D:/bk    เปลี่ยนโฟลเดอร์ปลายทาง
 *
 * ขั้นตอน: wal_checkpoint(TRUNCATE) → คัดลอกไฟล์ → PRAGMA integrity_check กับไฟล์สำเนา → ลบไฟล์เก่าเกินกำหนด
 * ออกด้วย exit code 1 ถ้าสำเนาเสียหาย เพื่อให้ cron/Task Scheduler จับ error ได้
 */
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, mkdirSync, readdirSync, rmSync, statSync, existsSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DB_PATH = resolve(process.env.DB_PATH ?? resolve(ROOT, 'data/app.db'));

const argOf = (flag, fallback) => {
  const i = process.argv.indexOf(flag);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const keepDays = Number(argOf('--keep', process.env.BACKUP_KEEP_DAYS ?? 14));
const outDir = resolve(argOf('--out', process.env.BACKUP_DIR ?? resolve(ROOT, 'backups')));

if (!existsSync(DB_PATH)) {
  console.error(`! ไม่พบฐานข้อมูล ${DB_PATH}`);
  process.exit(1);
}

const stamp = (() => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
})();

mkdirSync(outDir, { recursive: true });
const target = join(outDir, `app-${stamp}.db`);

// 1) ย้ายข้อมูลใน -wal กลับเข้าไฟล์หลักก่อน ไม่งั้นสำเนาจะเป็นข้อมูลเก่า
{
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA busy_timeout = 10000;');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
}

// 2) คัดลอกไฟล์หลัก (หลัง checkpoint แล้ว -wal/-shm ไม่มีข้อมูลค้าง)
copyFileSync(DB_PATH, target);

// 3) ตรวจว่าไฟล์สำเนาเปิดได้และไม่เสียหาย
{
  const copy = new DatabaseSync(target, { readOnly: true });
  const result = copy.prepare('PRAGMA integrity_check').get();
  const verdict = Object.values(result)[0];
  const users = copy.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  const sessions = copy.prepare('SELECT COUNT(*) AS n FROM focus_sessions').get().n;
  copy.close();
  if (verdict !== 'ok') {
    rmSync(target);
    console.error(`! ไฟล์สำรองเสียหาย (${verdict}) — ลบไฟล์ทิ้งแล้ว ไม่ถือว่าสำรองสำเร็จ`);
    process.exit(1);
  }
  console.log(`• สำรองสำเร็จ: ${target}`);
  console.log(`  ผู้ใช้ ${users} คน · เซสชันโฟกัส ${sessions} รายการ · ${(statSync(target).size / 1024).toFixed(0)} KB`);
}

// 4) ลบไฟล์สำรองที่เก่ากว่ากำหนด
const cutoff = Date.now() - keepDays * 86_400_000;
let removed = 0;
for (const name of readdirSync(outDir)) {
  if (!/^app-\d{8}-\d{4}\.db$/.test(name)) continue;
  const file = join(outDir, name);
  if (statSync(file).mtimeMs < cutoff) {
    rmSync(file);
    removed++;
  }
}
const left = readdirSync(outDir).filter((n) => /^app-\d{8}-\d{4}\.db$/.test(n)).length;
console.log(`• ลบไฟล์เก่าเกิน ${keepDays} วัน: ${removed} ไฟล์ · เหลือทั้งหมด ${left} ไฟล์`);
