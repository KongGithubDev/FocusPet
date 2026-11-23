/**
 * นำเข้าทะเบียนนักเรียนจากไฟล์ CSV ที่ฝ่ายทะเบียนให้มา (P1-4)
 *
 *   node scripts/import-roster.js roster.csv
 *   node scripts/import-roster.js roster.csv --dry-run
 *   node scripts/import-roster.js roster.csv --replace      ลบทะเบียนเดิมทั้งหมดก่อนนำเข้า
 *
 * รูปแบบไฟล์ (มีหรือไม่มีบรรทัดหัวตารางก็ได้ · คั่นด้วย , หรือ ; หรือ tab):
 *   รหัสประจำตัว,ชื่อ-นามสกุล,รหัสห้อง,ชื่อห้อง
 *   47651,วัชรพงศ์ นามแสง,M613,ม.6/13
 *
 * ถ้าไม่มีคอลัมน์ "ชื่อห้อง" จะใช้รหัสห้องเป็นชื่อห้องไปก่อน
 * ห้องที่ยังไม่มีในระบบจะถูกสร้างให้อัตโนมัติ · ไฟล์ต้องเป็น UTF-8
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { openDb, tx } from '../server/db.js';
import { STUDENT_ID, upsertRosterEntry, rosterClasses } from '../server/roster.js';

const DB_PATH = process.env.DB_PATH ?? resolve('data/app.db');
const file = process.argv[2];
const dryRun = process.argv.includes('--dry-run');
const replace = process.argv.includes('--replace');

if (!file || file.startsWith('--')) {
  console.error('ใช้: node scripts/import-roster.js <ไฟล์.csv> [--dry-run] [--replace]');
  process.exit(1);
}
const path = resolve(file);
if (!existsSync(path)) {
  console.error(`! ไม่พบไฟล์ ${path}`);
  process.exit(1);
}

/** แยกบรรทัด CSV แบบรองรับเครื่องหมายคำพูด "..." และตัวคั่น , ; tab */
function splitLine(line) {
  const delimiter = line.includes('\t') ? '\t' : line.includes(';') && !line.includes(',') ? ';' : ',';
  const out = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else current += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      out.push(current.trim());
      current = '';
    } else current += ch;
  }
  out.push(current.trim());
  return out;
}

const raw = readFileSync(path, 'utf8').replace(/^﻿/, '');
const lines = raw.split(/\r?\n/).filter((l) => l.trim().length);
if (!lines.length) {
  console.error('! ไฟล์ว่าง');
  process.exit(1);
}

const entries = [];
const skipped = [];
for (const [index, line] of lines.entries()) {
  const cols = splitLine(line);
  const [id, name, classCode, className] = cols;
  if (!STUDENT_ID.test(String(id ?? '').trim())) {
    // บรรทัดหัวตารางหรือบรรทัดเสีย
    skipped.push({ line: index + 1, text: line.slice(0, 60) });
    continue;
  }
  if (!name || name.length < 2) {
    skipped.push({ line: index + 1, text: `${id} — ไม่มีชื่อ` });
    continue;
  }
  if (!classCode) {
    skipped.push({ line: index + 1, text: `${id} — ไม่มีรหัสห้อง` });
    continue;
  }
  entries.push({
    id: String(id).trim(),
    name: name.trim(),
    classCode: classCode.trim().toUpperCase(),
    className: (className || classCode).trim(),
  });
}

const unique = new Map(entries.map((e) => [e.id, e]));
console.log(`• อ่านได้ ${unique.size} รายชื่อ (ข้าม ${skipped.length} บรรทัด)`);
for (const s of skipped.slice(0, 5)) console.log(`  ข้ามบรรทัด ${s.line}: ${s.text}`);
if (skipped.length > 5) console.log(`  … และอีก ${skipped.length - 5} บรรทัด`);

if (!unique.size) {
  console.error('! ไม่มีรายชื่อที่ใช้ได้ (รหัสประจำตัวต้องเป็นตัวเลข 5 หลัก)');
  process.exit(1);
}

if (dryRun) {
  const byClass = new Map();
  for (const e of unique.values()) byClass.set(e.classCode, (byClass.get(e.classCode) ?? 0) + 1);
  for (const [code, n] of byClass) console.log(`  ${code}: ${n} คน`);
  console.log('(โหมด --dry-run: ยังไม่เขียนฐานข้อมูล)');
  process.exit(0);
}

const db = openDb(DB_PATH);
const now = Date.now();

tx(db, () => {
  if (replace) {
    const removed = db.prepare('DELETE FROM roster').run().changes;
    console.log(`• ลบทะเบียนเดิม ${removed} รายชื่อ`);
  }
  const findClass = db.prepare('SELECT id FROM classes WHERE code = ?');
  const insertClass = db.prepare('INSERT INTO classes (name, code, created_at) VALUES (?, ?, ?)');
  for (const entry of unique.values()) {
    upsertRosterEntry(db, entry, now);
    if (!findClass.get(entry.classCode)) {
      insertClass.run(entry.className, entry.classCode, now);
      console.log(`• สร้างห้อง ${entry.className} (${entry.classCode})`);
    }
  }
  db.prepare('INSERT INTO audit (actor_id, action, meta, created_at) VALUES (NULL, ?, ?, ?)').run(
    'roster.import',
    JSON.stringify({ file: path, count: unique.size, replace }),
    now,
  );
});

console.log(`• นำเข้าทะเบียนสำเร็จ ${unique.size} รายชื่อ`);
for (const c of rosterClasses(db)) console.log(`  ${c.code} · ${c.name} · ${c.students} คน`);
console.log('• นักเรียนสมัครได้ทันทีด้วยรหัสประจำตัวของตัวเอง');
db.close();
