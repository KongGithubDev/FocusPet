/**
 * ทะเบียนนักเรียนของโรงเรียน — ใช้ยืนยันตัวตนด้วย "รหัสประจำตัว"
 *
 * แหล่งข้อมูลหลักคือ **ตาราง `roster` ในฐานข้อมูล** (นำเข้าด้วย `npm run import:roster <ไฟล์.csv>`)
 * รายการใน `ROSTER` ด้านล่างเป็นค่าตั้งต้นสำหรับห้องแรกเท่านั้น — ใช้เมื่อตารางยังว่าง
 * เพื่อให้ระบบที่ติดตั้งใหม่ยังล็อกอินได้ทันทีโดยไม่ต้อง import
 *
 * ชื่อที่ได้จากทะเบียนจะถูกใช้เป็นชื่อที่แสดงในเกมโดยอัตโนมัติ และนักเรียนจะถูกจัดเข้าห้องตามทะเบียน
 */

export const ROSTER_CLASS = { name: 'ม.6/13', code: 'M613' };

export const ROSTER = [
  { id: '47651', name: 'วัชรพงศ์ นามแสง' },
];

/** รหัสประจำตัวนักเรียน: ตัวเลข 5 หลัก */
export const STUDENT_ID = /^\d{5}$/;

const fallbackById = new Map(ROSTER.map((s) => [s.id, s]));

const shape = (row) => ({
  id: row.student_id,
  name: row.name,
  className: row.class_name,
  classCode: row.class_code,
});

/**
 * คืนข้อมูลนักเรียนจากรหัสประจำตัว หรือ null ถ้าไม่มีในทะเบียน
 * `db` ใส่หรือไม่ใส่ก็ได้ — ถ้าไม่ใส่จะค้นจากค่าตั้งต้นในไฟล์นี้เท่านั้น
 */
export function lookupStudent(db, id) {
  const key = String(id ?? '').trim();
  if (!STUDENT_ID.test(key)) return null;
  if (db) {
    const row = db.prepare('SELECT student_id, name, class_code, class_name FROM roster WHERE student_id = ?').get(key);
    if (row) return shape(row);
    // ถ้าทะเบียนในฐานข้อมูลมีข้อมูลแล้ว ให้ถือว่านั่นคือความจริงทั้งหมด (ไม่ fallback)
    if (rosterCount(db) > 0) return null;
  }
  const hit = fallbackById.get(key);
  if (!hit) return null;
  return { id: hit.id, name: hit.name, className: ROSTER_CLASS.name, classCode: ROSTER_CLASS.code };
}

export function rosterCount(db) {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM roster').get().n);
}

/** เพิ่ม/อัปเดตรายชื่อหนึ่งคนในทะเบียน (ใช้โดยสคริปต์ import และ API ของแอดมิน) */
export function upsertRosterEntry(db, { id, name, classCode, className }, now = Date.now()) {
  db.prepare(
    `INSERT INTO roster (student_id, name, class_code, class_name, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(student_id) DO UPDATE SET name = excluded.name, class_code = excluded.class_code, class_name = excluded.class_name`,
  ).run(String(id), name, String(classCode).toUpperCase(), className, now);
}

/** ห้องทั้งหมดที่ปรากฏในทะเบียน (code → name) — ใช้สร้างห้องเรียนให้ครบตอน import */
export function rosterClasses(db) {
  return db.prepare('SELECT class_code AS code, class_name AS name, COUNT(*) AS students FROM roster GROUP BY class_code, class_name ORDER BY class_name').all();
}
