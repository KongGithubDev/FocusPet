/**
 * ตารางเรียน "เต็มทุกเวลา" สำหรับทดสอบระบบ — เปิดด้วยตัวแปรสภาพแวดล้อม FULL_TIMETABLE=1
 *
 * เปิดแล้วทุกห้องจะถือว่า "อยู่ในคาบเรียน" ตลอด 24 ชั่วโมง ทุกวัน (แทนตารางจริงในฐานข้อมูล)
 * แต่ละคาบผูกกับวิชาของห้องนั้นวนไปตามลำดับ → โหมดอัตโนมัติเริ่มได้ทุกเวลา และขวดเข้าวิชาตามคาบ
 * ไม่แตะข้อมูลตารางจริง — ปิดตัวแปรนี้แล้วรีสตาร์ต ระบบก็กลับไปใช้ตารางเดิมทันที
 *
 * ห้ามเปิดบนเซิร์ฟเวอร์ที่ใช้งานจริงกับนักเรียน
 */

export function fullTimetableEnabled() {
  return ['1', 'true', 'yes'].includes(String(process.env.FULL_TIMETABLE ?? '').toLowerCase());
}

/** 20 คาบ × 72 นาที = ครอบคลุม 00:00–23:59 (นาทีสุดท้ายของวันได้ช่วงผ่อนผันหลังคาบ) */
const PERIOD_MINUTES = 72;
const PERIOD_COUNT = 20;
const DAY_NAMES = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];
const DAY_SHORT = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];

const hhmm = (minutes) => {
  const m = Math.min(minutes, 23 * 60 + 59);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/** สร้างตารางเต็มทุกเวลาให้ห้องนี้ จากวิชาที่เปิดอยู่ของห้อง (null = ห้องยังไม่มีวิชา) */
export function buildFullTimetable(db, classId) {
  const subjects = db
    .prepare('SELECT id, name FROM subjects WHERE class_id = ? AND active = 1 ORDER BY id')
    .all(classId);
  if (!subjects.length) return null;

  const periods = Array.from({ length: PERIOD_COUNT }, (_, i) => {
    const start = hhmm(i * PERIOD_MINUTES);
    const end = hhmm((i + 1) * PERIOD_MINUTES);
    return { no: i + 1, start, end, label: `${start.replace(':', '.')}–${end.replace(':', '.')}` };
  });
  const days = DAY_NAMES.map((name, day) => {
    const slots = {};
    for (const p of periods) {
      // เลื่อนวิชาตามวันด้วย จะได้ไม่ใช่วิชาเดิมเวลาเดิมทุกวัน
      const subject = subjects[(p.no - 1 + day) % subjects.length];
      slots[String(p.no)] = { code: subject.name, detail: 'ตารางทดสอบ', subjectId: subject.id };
    }
    return { day, name, short: DAY_SHORT[day], slots };
  });
  return { school: 'ตารางทดสอบ (เต็มทุกเวลา)', klass: '', term: 'นับเป็นคาบเรียนทุกเวลา', periods, days };
}

/** ตารางที่ระบบใช้จริงของห้องนี้: ตารางทดสอบ (ถ้าเปิด) หรือข้อมูลในฐานข้อมูล — คืน { data, updatedAt } หรือ null */
export function effectiveTimetable(db, classId) {
  if (fullTimetableEnabled()) {
    const data = buildFullTimetable(db, classId);
    if (data) return { data, updatedAt: null, test: true };
  }
  const row = db.prepare('SELECT data, updated_at FROM timetables WHERE class_id = ?').get(classId);
  if (!row) return null;
  try {
    return { data: JSON.parse(row.data), updatedAt: row.updated_at, test: false };
  } catch {
    return null;
  }
}
