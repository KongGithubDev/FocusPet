/**
 * เทสต์ของงาน production (P0/P1): นโยบายรหัสผ่าน, การบังคับเปลี่ยนรหัส, CORS,
 * คุกกี้ Secure หลัง reverse proxy, ตารางเรียนแยกห้อง, ทะเบียนในฐานข้อมูล และการลบข้อมูลตาม PDPA
 */
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';

let createApp;
let hashPassword;
let app;
let base;
let clock = Date.now();
let ipSeq = 0;

const STRONG = '7Kangaroo9';
const STRONG2 = 'Mocha4Bottle';

process.env.TRUST_PROXY = '1';
// ตั้งก่อน import server/app.js เพราะรายการ origin ถูกอ่านตอนโหลดโมดูล
process.env.ALLOWED_ORIGINS = 'https://focuspet.example.com';

before(async () => {
  ({ createApp } = await import('../server/app.js'));
  ({ hashPassword } = await import('../server/lib.js'));

  app = createApp({ dbPath: ':memory:', clock: () => clock });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${app.server.address().port}`;

  const db = app.db;
  const now = clock;
  db.prepare('INSERT INTO classes (name, code, created_at) VALUES (?, ?, ?)').run('ทดสอบ', 'TEST-A', now);
  db.prepare('INSERT INTO classes (name, code, created_at) VALUES (?, ?, ?)').run('ห้องอื่น', 'TEST-B', now);
  db.prepare(
    `INSERT INTO users (username, password_hash, role, display_name, class_id, created_at) VALUES ('teacher1', ?, 'teacher', 'ครูหนึ่ง', NULL, ?)`,
  ).run(hashPassword('teacher1234'), now);
  db.prepare(
    `INSERT INTO users (username, password_hash, role, display_name, class_id, created_at) VALUES ('root', ?, 'admin', 'ผู้ดูแล', NULL, ?)`,
  ).run(hashPassword('admin12345'), now);
  db.prepare(
    `INSERT INTO subjects (class_id, name, teacher_id, points_per_bottle, min_bottles, focus_seconds, daily_cap, active, created_at)
     VALUES (1, 'วิทยาศาสตร์', 1, 1, 1, 600, 8, 1, ?)`,
  ).run(now);
  db.prepare(
    `INSERT INTO subjects (class_id, name, teacher_id, points_per_bottle, min_bottles, focus_seconds, daily_cap, active, created_at)
     VALUES (2, 'ภาษาไทย', 1, 1, 1, 600, 8, 1, ?)`,
  ).run(now);
});

after(async () => {
  await app.close();
});

function client() {
  let cookie = '';
  const ip = `10.7.${++ipSeq >> 8}.${ipSeq & 255}`;
  const call = async (method, path, body, extraHeaders = {}) => {
    const headers = { 'x-forwarded-for': ip, ...extraHeaders };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (cookie) headers.cookie = cookie;
    const res = await fetch(base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookies = res.headers.getSetCookie?.() ?? [];
    for (const raw of setCookies) {
      if (raw.startsWith('fp_sid=') && !raw.includes('Max-Age=0')) cookie = raw.split(';')[0];
    }
    const data = await res.json().catch(() => null);
    return { status: res.status, data, headers: res.headers, setCookies };
  };
  return {
    call,
    get: (p, h) => call('GET', p, undefined, h),
    post: (p, b = {}, h) => call('POST', p, b, h),
    patch: (p, b = {}, h) => call('PATCH', p, b, h),
    get cookie() {
      return cookie;
    },
  };
}

async function registerStudent(username, classCode = 'TEST-A', password = STRONG) {
  const c = client();
  const res = await c.post('/api/auth/register', {
    username,
    password,
    displayName: username.toUpperCase(),
    classCode,
    petName: 'โมจิ',
    species: 'bunny',
    consent: true,
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return c;
}

async function adminClient() {
  const c = client();
  const res = await c.post('/api/auth/login', { username: 'root', password: 'admin12345' });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return c;
}

/* ------------------------------------------------------------ P0-1 รหัสผ่าน */

describe('นโยบายรหัสผ่าน (P0-1)', () => {
  test('รหัสผ่านตัวอย่างใช้สมัครไม่ได้', async () => {
    for (const weak of ['student1234', 'admin12345', '12345678', 'abcdefgh']) {
      const res = await client().post('/api/auth/register', {
        username: `weak${weak.slice(0, 3)}`,
        password: weak,
        displayName: 'ทดสอบ',
        classCode: 'TEST-A',
        petName: 'โมจิ',
        species: 'cat',
        consent: true,
      });
      assert.equal(res.status, 400, `${weak} ต้องถูกปฏิเสธ`);
      assert.equal(res.data.error.code, 'weak_password');
    }
  });

  test('รหัสผ่านต้องไม่มีรหัสประจำตัวของตัวเองอยู่ข้างใน', async () => {
    const res = await client().post('/api/auth/register', {
      username: 'somchai9',
      password: 'somchai9x1',
      displayName: 'สมชาย',
      classCode: 'TEST-A',
      petName: 'โมจิ',
      species: 'cat',
      consent: true,
    });
    assert.equal(res.status, 400);
    assert.equal(res.data.error.code, 'weak_password');
  });

  test('สมัครโดยไม่ยอมรับประกาศความเป็นส่วนตัวไม่ได้ (PDPA)', async () => {
    const res = await client().post('/api/auth/register', {
      username: 'noconsent',
      password: STRONG,
      displayName: 'ไม่ยินยอม',
      classCode: 'TEST-A',
      petName: 'โมจิ',
      species: 'cat',
    });
    assert.equal(res.status, 400);
    assert.equal(res.data.error.code, 'consent_required');

    const ok = await registerStudent('withconsent');
    const me = await ok.get('/api/me');
    assert.equal(me.status, 200);
    const row = app.db.prepare('SELECT consent_at FROM users WHERE username = ?').get('withconsent');
    assert.ok(row.consent_at > 0, 'ต้องบันทึกเวลาที่ให้ความยินยอม');
  });

  test('เปลี่ยนรหัสผ่านซ้ำกับรหัสเดิมไม่ได้ และรหัสใหม่ต้องแข็งแรง', async () => {
    const c = await registerStudent('reuse1');
    const same = await c.post('/api/auth/password', { currentPassword: STRONG, newPassword: STRONG });
    assert.equal(same.status, 400);
    assert.equal(same.data.error.code, 'password_reused');

    const weak = await c.post('/api/auth/password', { currentPassword: STRONG, newPassword: 'student1234' });
    assert.equal(weak.status, 400);
    assert.equal(weak.data.error.code, 'weak_password');

    const good = await c.post('/api/auth/password', { currentPassword: STRONG, newPassword: STRONG2 });
    assert.equal(good.status, 200, JSON.stringify(good.data));

    const oldPassword = await client().post('/api/auth/login', { username: 'reuse1', password: STRONG });
    assert.equal(oldPassword.status, 401, 'รหัสเดิมต้องใช้ไม่ได้อีก');
    const newPassword = await client().post('/api/auth/login', { username: 'reuse1', password: STRONG2 });
    assert.equal(newPassword.status, 200);
  });

  test('เปลี่ยนรหัสผ่านแล้วเครื่องอื่นหลุดทั้งหมด', async () => {
    await registerStudent('twodev');
    const phone = client();
    const tablet = client();
    assert.equal((await phone.post('/api/auth/login', { username: 'twodev', password: STRONG })).status, 200);
    assert.equal((await tablet.post('/api/auth/login', { username: 'twodev', password: STRONG })).status, 200);

    const changed = await phone.post('/api/auth/password', { currentPassword: STRONG, newPassword: STRONG2 });
    assert.equal(changed.status, 200);
    assert.equal((await phone.get('/api/me')).status, 200, 'เครื่องที่เปลี่ยนรหัสยังใช้งานต่อได้');
    assert.equal((await tablet.get('/api/me')).status, 401, 'เครื่องอื่นต้องหลุด');
  });

  test('ออกจากระบบทุกเครื่องได้ (P1-5)', async () => {
    await registerStudent('logoutall');
    const phone = client();
    const tablet = client();
    await phone.post('/api/auth/login', { username: 'logoutall', password: STRONG });
    await tablet.post('/api/auth/login', { username: 'logoutall', password: STRONG });

    const res = await phone.post('/api/auth/logout-all');
    assert.equal(res.status, 200);
    assert.equal((await tablet.get('/api/me')).status, 401);
    assert.equal((await phone.get('/api/me')).status, 401);
  });

  test('รหัสที่แอดมินรีเซ็ตให้ ต้องเปลี่ยนก่อนใช้งานส่วนอื่น', async () => {
    await registerStudent('resetme');
    const userId = app.db.prepare('SELECT id FROM users WHERE username = ?').get('resetme').id;

    const admin = await adminClient();
    const reset = await admin.post(`/api/admin/users/${userId}/password`);
    assert.equal(reset.status, 200, JSON.stringify(reset.data));
    const temp = reset.data.temporaryPassword;
    assert.ok(temp && temp.length >= 8);

    assert.equal(
      (await client().post('/api/auth/login', { username: 'resetme', password: STRONG })).status,
      401,
      'รหัสเดิมใช้ไม่ได้หลังรีเซ็ต',
    );

    const c = client();
    const login = await c.post('/api/auth/login', { username: 'resetme', password: temp });
    assert.equal(login.status, 200);
    assert.equal(login.data.mustChangePassword, true);

    // ประตูกั้น: API อื่นถูกปฏิเสธจนกว่าจะตั้งรหัสใหม่
    const blocked = await c.post('/api/focus/start', { subjectId: 1 });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.data.error.code, 'password_change_required');

    const me = await c.get('/api/me');
    assert.equal(me.status, 200, '/api/me ยังเรียกได้เพื่อแสดงจอเปลี่ยนรหัส');
    assert.equal(me.data.user.mustChangePassword, true);

    const changed = await c.post('/api/auth/password', { currentPassword: temp, newPassword: STRONG2 });
    assert.equal(changed.status, 200, JSON.stringify(changed.data));

    const after = await c.post('/api/focus/start', { subjectId: 1 });
    assert.equal(after.status, 200, 'เปลี่ยนรหัสแล้วใช้งานได้ปกติ');
    await c.post('/api/focus/cancel', { sessionId: after.data.session.id, reason: 'ทดสอบ' });
  });

  test('นักเรียนรีเซ็ตรหัสผ่านให้คนอื่นไม่ได้', async () => {
    const c = await registerStudent('notadmin');
    const victim = app.db.prepare('SELECT id FROM users WHERE username = ?').get('withconsent').id;
    const res = await c.post(`/api/admin/users/${victim}/password`);
    assert.equal(res.status, 403);
  });
});

/* ------------------------------------------------------- P1-1/P1-5 CORS + TLS */

describe('CORS และคุกกี้ (P1-1, P1-5)', () => {
  test('origin ของแอปและโดเมนที่ตั้งไว้ผ่าน ส่วน origin อื่นถูกปฏิเสธ', async () => {
    for (const origin of ['https://localhost', 'https://focuspet.example.com']) {
      const res = await client().get('/api/meta', { origin });
      assert.equal(res.status, 200, origin);
      assert.equal(res.headers.get('access-control-allow-origin'), origin);
      assert.equal(res.headers.get('vary'), 'origin');
    }

    const evil = await client().get('/api/meta', { origin: 'https://evil.example.com' });
    assert.equal(evil.status, 403);
    assert.equal(evil.data.error.code, 'origin_not_allowed');
    assert.equal(evil.headers.get('access-control-allow-origin'), null);
  });

  test('preflight จาก origin แปลกปลอมถูกปฏิเสธ', async () => {
    const ok = await fetch(`${base}/api/focus/start`, {
      method: 'OPTIONS',
      headers: { origin: 'https://localhost', 'access-control-request-method': 'POST' },
    });
    assert.equal(ok.status, 204);

    const bad = await fetch(`${base}/api/focus/start`, {
      method: 'OPTIONS',
      headers: { origin: 'http://attacker.test', 'access-control-request-method': 'POST' },
    });
    assert.equal(bad.status, 403);
  });

  test('คำขอ same-origin ไม่ต้องอยู่ในรายการอนุญาต', async () => {
    const res = await fetch(`${base}/api/meta`, { headers: { origin: base } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), base);
  });

  test('คุกกี้ได้ธง Secure เมื่ออยู่หลัง reverse proxy ที่เป็น https', async () => {
    await registerStudent('secure1');
    const res = await client().post(
      '/api/auth/login',
      { username: 'secure1', password: STRONG },
      { 'x-forwarded-proto': 'https' },
    );
    assert.equal(res.status, 200);
    const cookie = res.setCookies.find((c) => c.startsWith('fp_sid='));
    assert.ok(cookie, 'ต้องมีคุกกี้ fp_sid');
    assert.match(cookie, /Secure/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);

    const plain = await client().post('/api/auth/login', { username: 'secure1', password: STRONG });
    const plainCookie = plain.setCookies.find((c) => c.startsWith('fp_sid='));
    assert.doesNotMatch(plainCookie, /Secure/, 'บน http ล้วนต้องไม่ใส่ Secure ไม่งั้นเบราว์เซอร์ทิ้งคุกกี้');
  });
});

/* -------------------------------------------------------- P1-3 ตารางเรียนหลายห้อง */

describe('ตารางเรียนแยกตามห้อง (P1-3)', () => {
  const timetable = {
    school: 'โรงเรียนทดสอบ',
    klass: 'ทดสอบ',
    room: '101',
    term: 'ภาคเรียนที่ 2/2569',
    breakPeriod: 2,
    periods: [
      { no: 1, start: '08:30', end: '09:20', label: '08.30–09.20' },
      { no: 2, start: '12:05', end: '13:00', label: '12.05–13.00', break: true },
    ],
    days: [{ day: 1, name: 'จันทร์', short: 'จ', slots: { 1: { code: 'ว30101', detail: 'ครูหนึ่ง', room: '746' } } }],
  };

  test('แอดมินใส่ตารางได้ และนักเรียนเห็นตารางของห้องตัวเองเท่านั้น', async () => {
    const admin = await adminClient();
    const saved = await admin.patch('/api/admin/timetables/1', { timetable });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.periods, 2);

    const inClass = await registerStudent('ttA', 'TEST-A');
    const mine = await inClass.get('/api/timetable');
    assert.equal(mine.status, 200);
    assert.equal(mine.data.class.code, 'TEST-A');
    assert.equal(mine.data.timetable.days[0].slots['1'].code, 'ว30101');

    const otherClass = await registerStudent('ttB', 'TEST-B');
    const theirs = await otherClass.get('/api/timetable');
    assert.equal(theirs.status, 200);
    assert.equal(theirs.data.class.code, 'TEST-B');
    assert.equal(theirs.data.timetable, null, 'ห้องที่ยังไม่มีตารางต้องไม่เห็นตารางของห้องอื่น');

    // นักเรียนระบุ classId ของห้องอื่นไม่ได้ (เซิร์ฟเวอร์ยึดห้องของตัวเองเสมอ)
    const peek = await otherClass.get('/api/timetable?classId=1');
    assert.equal(peek.data.class.code, 'TEST-B');
  });

  test('ตารางที่ข้อมูลไม่ถูกต้องถูกปฏิเสธ', async () => {
    const admin = await adminClient();
    const broken = await admin.patch('/api/admin/timetables/2', {
      timetable: { ...timetable, days: [{ day: 1, name: 'จันทร์', slots: { 9: { code: 'X' } } }] },
    });
    assert.equal(broken.status, 400, JSON.stringify(broken.data));

    const badTime = await admin.patch('/api/admin/timetables/2', {
      timetable: { ...timetable, periods: [{ no: 1, start: '25:00', end: '09:20' }] },
    });
    assert.equal(badTime.status, 400);
  });

  test('นักเรียนแก้ตารางเรียนไม่ได้', async () => {
    const c = await registerStudent('ttHack', 'TEST-A');
    const res = await c.patch('/api/admin/timetables/1', { timetable });
    assert.equal(res.status, 403);
  });
});

/* ------------------------------------------------------ P1-4 ทะเบียนในฐานข้อมูล */

describe('ทะเบียนนักเรียนในฐานข้อมูล (P1-4)', () => {
  test('นำเข้าทะเบียนแล้วนักเรียนต่างห้องสมัครได้ถูกห้อง', async () => {
    const admin = await adminClient();
    const res = await admin.post('/api/admin/roster', {
      entries: [
        { id: '50001', name: 'ก ทดสอบ', classCode: 'M601', className: 'ม.6/1' },
        { id: '50002', name: 'ข ทดสอบ', classCode: 'M601', className: 'ม.6/1' },
        { id: '50003', name: 'ค ทดสอบ', classCode: 'M602', className: 'ม.6/2' },
      ],
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.count, 3);

    const lookup = await client().get('/api/auth/roster?id=50003');
    assert.equal(lookup.data.found, true);
    assert.equal(lookup.data.name, 'ค ทดสอบ');
    assert.equal(lookup.data.className, 'ม.6/2');

    for (const [id, className] of [
      ['50001', 'ม.6/1'],
      ['50003', 'ม.6/2'],
    ]) {
      const c = client();
      const reg = await c.post('/api/auth/register', {
        username: id,
        password: STRONG,
        petName: 'ขนมปัง',
        species: 'cat',
        consent: true,
      });
      assert.equal(reg.status, 200, JSON.stringify(reg.data));
      const me = await c.get('/api/me');
      assert.equal(me.data.user.class.name, className);
      assert.equal(me.data.user.displayName, id === '50001' ? 'ก ทดสอบ' : 'ค ทดสอบ');
    }
  });

  test('เมื่อทะเบียนในฐานข้อมูลมีข้อมูลแล้ว รหัสที่ไม่อยู่ในทะเบียนสมัครไม่ได้', async () => {
    const res = await client().post('/api/auth/register', {
      username: '47651',
      password: STRONG,
      petName: 'โมจิ',
      species: 'cat',
      consent: true,
    });
    assert.equal(res.status, 400);
    assert.equal(res.data.error.code, 'roster_not_found');
  });

  test('แอดมินดูและลบรายชื่อในทะเบียนได้', async () => {
    const admin = await adminClient();
    const list = await admin.get('/api/admin/roster?classCode=M601');
    assert.equal(list.status, 200);
    assert.equal(list.data.items.length, 2);
    assert.equal(list.data.items.find((i) => i.id === '50001').registered, true);

    const removed = await admin.post('/api/admin/roster/remove', { id: '50002' });
    assert.equal(removed.status, 200);
    assert.equal((await client().get('/api/auth/roster?id=50002')).data.found, false);
  });
});

/* ----------------------------------------------------------- P0-5 PDPA: ลบข้อมูล */

describe('ลบข้อมูลนักเรียนตามคำขอ (P0-5)', () => {
  test('ลบบัญชีแล้วข้อมูลที่เกี่ยวข้องหายทั้งหมด และมีบันทึกใน audit', async () => {
    const student = await registerStudent('eraseme', 'TEST-A');
    const start = await student.post('/api/focus/start', { subjectId: 1 });
    assert.equal(start.status, 200, JSON.stringify(start.data));
    clock += 600_000;
    const done = await student.post('/api/focus/complete', { sessionId: start.data.session.id, hiddenMs: 600_000 });
    assert.equal(done.data.ok, true);

    const userId = app.db.prepare('SELECT id FROM users WHERE username = ?').get('eraseme').id;
    assert.ok(app.db.prepare('SELECT COUNT(*) AS n FROM focus_sessions WHERE user_id = ?').get(userId).n > 0);

    const admin = await adminClient();
    const res = await admin.post(`/api/admin/users/${userId}/erase`, { reason: 'ผู้ปกครองขอถอนความยินยอม' });
    assert.equal(res.status, 200, JSON.stringify(res.data));

    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM users WHERE id = ?').get(userId).n, 0);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM focus_sessions WHERE user_id = ?').get(userId).n, 0);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM pets WHERE user_id = ?').get(userId).n, 0);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM xp_ledger WHERE user_id = ?').get(userId).n, 0);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = ?').get(userId).n, 0);

    const audit = app.db.prepare(`SELECT meta FROM audit WHERE action = 'user.erase' ORDER BY id DESC LIMIT 1`).get();
    assert.match(audit.meta, /eraseme/);
    assert.equal((await student.get('/api/me')).status, 401);
  });

  test('ลบได้เฉพาะบัญชีนักเรียน', async () => {
    const admin = await adminClient();
    const teacherId = app.db.prepare('SELECT id FROM users WHERE username = ?').get('teacher1').id;
    const res = await admin.post(`/api/admin/users/${teacherId}/erase`);
    assert.equal(res.status, 409);
    assert.equal(res.data.error.code, 'not_a_student');
  });

  test('ครูลบข้อมูลนักเรียนไม่ได้ (เฉพาะผู้ดูแลระบบ)', async () => {
    const teacher = client();
    await teacher.post('/api/auth/login', { username: 'teacher1', password: 'teacher1234' });
    const victim = app.db.prepare('SELECT id FROM users WHERE username = ?').get('withconsent').id;
    const res = await teacher.post(`/api/admin/users/${victim}/erase`);
    assert.equal(res.status, 403);
  });
});

/* ------------------------------------------------------------- admin endpoints */

describe('หน้าจัดการของผู้ดูแลระบบ', () => {
  test('รายการผู้ใช้ ห้องเรียน วิชา และตารางเรียน เรียกได้เฉพาะแอดมิน', async () => {
    const admin = await adminClient();
    for (const path of ['/api/admin/users', '/api/admin/classes', '/api/admin/subjects', '/api/admin/timetables']) {
      const res = await admin.get(path);
      assert.equal(res.status, 200, path);
      assert.ok(Array.isArray(res.data.items), path);
    }

    const teacher = client();
    await teacher.post('/api/auth/login', { username: 'teacher1', password: 'teacher1234' });
    for (const path of ['/api/admin/users', '/api/admin/timetables']) {
      assert.equal((await teacher.get(path)).status, 403, path);
    }
  });

  test('ค้นหาผู้ใช้ด้วยรหัสประจำตัวได้ และเห็นสถานะ "ต้องเปลี่ยนรหัส"', async () => {
    const admin = await adminClient();
    const res = await admin.get('/api/admin/users?q=50001');
    assert.equal(res.status, 200);
    assert.equal(res.data.items.length, 1);
    assert.equal(res.data.items[0].username, '50001');
    assert.equal(res.data.items[0].mustChangePassword, false);

    const id = res.data.items[0].id;
    await admin.post(`/api/admin/users/${id}/password`);
    const again = await admin.get('/api/admin/users?q=50001');
    assert.equal(again.data.items[0].mustChangePassword, true);
  });
});

/* --------------------------------------------- ย้ายวิชาไปให้ครูคนอื่น (แอดมิน) */

describe('เปลี่ยนครูผู้สอนของวิชา', () => {
  test('แอดมินย้ายวิชาให้ครูคนอื่นได้ ครูทั่วไปทำไม่ได้', async () => {
    const admin = await adminClient();
    const adminId = app.db.prepare("SELECT id FROM users WHERE username = 'root'").get().id;
    const moved = await admin.patch('/api/staff/subjects/1', { teacherId: adminId });
    assert.equal(moved.status, 200, JSON.stringify(moved.data));
    assert.equal(app.db.prepare('SELECT teacher_id FROM subjects WHERE id = 1').get().teacher_id, adminId);

    const teacher = client();
    await teacher.post('/api/auth/login', { username: 'teacher1', password: 'teacher1234' });
    const denied = await teacher.patch('/api/staff/subjects/2', { teacherId: adminId });
    assert.equal(denied.status, 403);

    const back = await admin.patch('/api/staff/subjects/1', { teacherId: 1 });
    assert.equal(back.status, 200);
  });

  test('ย้ายให้บัญชีที่ไม่มีหรือถูกปิดไม่ได้', async () => {
    const admin = await adminClient();
    const res = await admin.patch('/api/staff/subjects/1', { teacherId: 9999 });
    assert.equal(res.status, 404);
  });
});

/* ------------------------------------------------- สิทธิขอแก้ไขข้อมูล (PDPA) */

describe('แก้ชื่อ/ห้องของบัญชีที่สมัครแล้ว', () => {
  test('แอดมินแก้ชื่อที่แสดงได้ และทะเบียนอัปเดตตาม', async () => {
    const admin = await adminClient();
    const found = await admin.get('/api/admin/users?q=50003');
    const id = found.data.items[0].id;

    const res = await admin.patch(`/api/admin/users/${id}`, { displayName: 'ค ทดสอบใหม่' });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(app.db.prepare('SELECT display_name FROM users WHERE id = ?').get(id).display_name, 'ค ทดสอบใหม่');
    assert.equal(app.db.prepare("SELECT name FROM roster WHERE student_id = '50003'").get().name, 'ค ทดสอบใหม่');

    const moved = await admin.patch(`/api/admin/users/${id}`, { classId: 1 });
    assert.equal(moved.status, 200);
    assert.equal(app.db.prepare('SELECT class_id FROM users WHERE id = ?').get(id).class_id, 1);

    const nothing = await admin.patch(`/api/admin/users/${id}`, {});
    assert.equal(nothing.status, 400);

    const ghost = await admin.patch('/api/admin/users/99999', { displayName: 'ไม่มีตัวตน' });
    assert.equal(ghost.status, 404);
  });

  test('ครูแก้ชื่อนักเรียนไม่ได้', async () => {
    const teacher = client();
    await teacher.post('/api/auth/login', { username: 'teacher1', password: 'teacher1234' });
    const victim = app.db.prepare("SELECT id FROM users WHERE username = 'withconsent'").get().id;
    assert.equal((await teacher.patch(`/api/admin/users/${victim}`, { displayName: 'แก้มั่ว' })).status, 403);
  });
});
