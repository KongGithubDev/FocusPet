/**
 * ดูข้อมูลนักเรียนหนึ่งคนแบบอ่านอย่างเดียว (ไม่แก้ฐานข้อมูล) — ใช้ตรวจว่าระบบนับขวดถูกไหม
 *
 *   node scripts/inspect-student.js 47651
 *   node scripts/inspect-student.js 47651 --limit 30
 *
 * รันขณะเซิร์ฟเวอร์ทำงานอยู่ได้ · ฐานข้อมูลอ่านจาก DB_PATH หรือ data/app.db
 */
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';

const args = process.argv.slice(2);
const username = String(args.find((a) => !a.startsWith('--')) ?? '').trim().toLowerCase();
const limitAt = args.indexOf('--limit');
const limit = limitAt >= 0 ? Math.max(1, Number(args[limitAt + 1]) || 20) : 20;
if (!username) {
  console.error('ใช้: node scripts/inspect-student.js <รหัสประจำตัว> [--limit 20]');
  process.exit(1);
}

const dbPath = process.env.DB_PATH ?? resolve('data/app.db');
if (!existsSync(dbPath)) {
  console.error(`! ไม่พบฐานข้อมูล ${dbPath} — รันจากโฟลเดอร์โปรเจกต์ หรือตั้ง DB_PATH`);
  process.exit(1);
}
const db = new DatabaseSync(dbPath, { readOnly: true });

const TZ = Number(process.env.TZ_OFFSET_MINUTES ?? 420);
const when = (ms) => {
  if (!ms) return '-';
  const d = new Date(ms + TZ * 60_000);
  return d.toISOString().slice(0, 19).replace('T', ' ');
};
const secs = (ms) => (ms === null || ms === undefined ? '-' : `${Math.round(ms / 1000)}s`);

const user = db
  .prepare(
    `SELECT u.id, u.username, u.display_name, u.role, u.disabled, u.created_at, c.name AS class_name, c.code AS class_code
       FROM users u LEFT JOIN classes c ON c.id = u.class_id WHERE u.username = ?`,
  )
  .get(username);
if (!user) {
  console.error(`! ไม่พบผู้ใช้ ${username}`);
  process.exit(1);
}

console.log('=== ผู้ใช้ ===');
console.log(`${user.display_name} (${user.username}) · ${user.role} · ห้อง ${user.class_name ?? '-'} [${user.class_code ?? '-'}]`);
console.log(`สมัครเมื่อ ${when(user.created_at)}${user.disabled ? ' · ปิดใช้งาน' : ''}`);

const pet = db.prepare('SELECT * FROM pets WHERE user_id = ?').get(user.id);
if (pet) {
  console.log(`สัตว์เลี้ยง: ${pet.name} (${pet.species}) · อิ่ม ${Math.round(pet.fullness)} · สุข ${Math.round(pet.happiness)}`);
}

const treats = db.prepare('SELECT COALESCE(SUM(delta),0) AS n FROM treat_ledger WHERE user_id = ?').get(user.id).n;
console.log(`ขนมคงเหลือ: ${treats}`);

console.log('\n=== ขวดแยกวิชา ===');
const wallets = db
  .prepare(
    `SELECT s.id, s.name, s.focus_seconds, s.daily_cap, s.active,
            COALESCE(SUM(x.delta),0) AS bottles,
            COALESCE(SUM(CASE WHEN x.delta > 0 THEN x.delta ELSE 0 END),0) AS earned
       FROM subjects s LEFT JOIN xp_ledger x ON x.subject_id = s.id AND x.user_id = ?
      WHERE s.class_id = (SELECT class_id FROM users WHERE id = ?)
      GROUP BY s.id ORDER BY s.id`,
  )
  .all(user.id, user.id);
for (const w of wallets) {
  console.log(
    `  ${w.name.padEnd(14)} คงเหลือ ${String(w.bottles).padStart(3)} · ได้รวม ${String(w.earned).padStart(3)} · ` +
      `รอบละ ${w.focus_seconds}s · วันละไม่เกิน ${w.daily_cap}${w.active ? '' : ' · ปิดวิชา'}`,
  );
}

console.log(`\n=== เซสชันล่าสุด ${limit} รายการ (เวลาไทย) ===`);
const sessions = db
  .prepare(
    `SELECT f.*, s.name AS subject_name FROM focus_sessions f JOIN subjects s ON s.id = f.subject_id
      WHERE f.user_id = ? ORDER BY f.started_at DESC LIMIT ?`,
  )
  .all(user.id, limit);
const counts = {};
for (const f of sessions) {
  counts[f.state] = (counts[f.state] ?? 0) + 1;
  const flags = f.flags ? JSON.parse(f.flags) : [];
  console.log(
    `  ${when(f.started_at)} · ${f.subject_name.padEnd(12)} · ${f.state.padEnd(9)} · ต้องการ ${f.required_seconds}s · ` +
      `นับได้ ${f.gap_seconds ?? '-'}s · ขวด ${f.reward_bottles}` +
      (f.fail_reason ? ` · เหตุ ${f.fail_reason}` : '') +
      (flags.length ? ` · ธง ${flags.join(',')}` : '') +
      ` · จบ ${when(f.ended_at)}` +
      (f.hidden_at ? ` · ปิดจอหลังเริ่ม ${secs(f.hidden_at - f.started_at)}` : ''),
  );
}
console.log(`  สรุป: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(' · ') || 'ยังไม่มีเซสชัน'}`);

console.log('\n=== บันทึกขวด/ขนมล่าสุด ===');
const ledger = db
  .prepare(
    `SELECT 'ขวด' AS kind, x.delta, x.reason, x.ref, x.created_at, s.name AS subject FROM xp_ledger x JOIN subjects s ON s.id = x.subject_id WHERE x.user_id = ?
     UNION ALL
     SELECT 'ขนม', t.delta, t.reason, t.ref, t.created_at, '' FROM treat_ledger t WHERE t.user_id = ?
     ORDER BY created_at DESC LIMIT ?`,
  )
  .all(user.id, user.id, limit);
for (const l of ledger) {
  console.log(`  ${when(l.created_at)} · ${l.kind} ${l.delta > 0 ? '+' : ''}${l.delta} · ${l.reason}${l.subject ? ` · ${l.subject}` : ''}`);
}

const pending = db
  .prepare(`SELECT COUNT(*) AS n FROM redemptions WHERE user_id = ? AND status = 'pending'`)
  .get(user.id).n;
console.log(`\nคำขอแลกคะแนนที่รออนุมัติ: ${pending}`);
db.close();
