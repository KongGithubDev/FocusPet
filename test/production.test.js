/**
 * เทสต์ของงาน production (P0/P1): นโยบายรหัสผ่าน, การบังคับเปลี่ยนรหัส, CORS,
 * คุกกี้ Secure หลัง reverse proxy, ตารางเรียนแยกห้อง, ทะเบียนในฐานข้อมูล และการลบข้อมูลตาม PDPA
 */
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';

let createApp;
let hashPassword;
let TEST_MODE;
let app;
let base;
let clock = Date.now();
let ipSeq = 0;

const STRONG = '7Kangaroo9';
const STRONG2 = 'Mocha4Bottle';

process.env.TRUST_PROXY = '1';
// ตั้งก่อน import server/app.js เพราะรายการ origin ถูกอ่านตอนโหลดโมดูล
process.env.ALLOWED_ORIGINS = 'https://focuspet.example.com';
// เช่นเดียวกัน: TEST_MODE ถูกอ่านตอนโหลด server/routes/focus.js จึงต้องตั้งก่อน import
process.env.TEST_MODE = '1';

before(async () => {
  ({ createApp } = await import('../server/app.js'));
  ({ hashPassword } = await import('../server/lib.js'));
  ({ TEST_MODE } = await import('../server/routes/focus.js'));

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
  test('รหัสผ่านนักเรียน: สั้นกว่า 6 ตัว / ตัวเดียวซ้ำ ใช้สมัครไม่ได้', async () => {
    for (const weak of ['12345', 'aaaaaaa', '000000']) {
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
    }
    // ไม่ต้องมีทั้งตัวอักษรและตัวเลขแล้ว
    await registerStudent('easypw', 'TEST-A', '123456');
  });

  test('รหัสผ่านต้องไม่เหมือนรหัสประจำตัวของตัวเอง', async () => {
    const res = await client().post('/api/auth/register', {
      username: 'somchai9',
      password: 'somchai9',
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

    const weak = await c.post('/api/auth/password', { currentPassword: STRONG, newPassword: '1111111' });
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

  test('รหัสที่ไม่อยู่ในทะเบียน ต้องกรอกชื่อเองถึงจะสมัครได้', async () => {
    const res = await client().post('/api/auth/register', {
      username: '47651',
      password: STRONG,
      petName: 'โมจิ',
      species: 'cat',
      consent: true,
    });
    assert.equal(res.status, 400);
    assert.match(res.data.error.message, /ชื่อ/);
  });

  test('รหัสที่ไม่อยู่ในทะเบียนสมัครได้ เมื่อกรอกชื่อ-นามสกุล ชั้น และห้องเอง', async () => {
    const c = client();
    const res = await c.post('/api/auth/register', {
      username: '47652',
      password: STRONG,
      displayName: 'นักเรียน ย้ายเข้าใหม่',
      classCode: 'M601',
      petName: 'โมจิ',
      species: 'cat',
      consent: true,
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const me = await c.get('/api/me');
    assert.equal(me.data.user.displayName, 'นักเรียน ย้ายเข้าใหม่');
    assert.equal(me.data.user.class.name, 'ม.6/1');

    // เลือกชั้น/ห้องที่ยังไม่มีในระบบ → สร้างห้องให้เอง
    const fresh = client();
    const created = await fresh.post('/api/auth/register', {
      username: '47653',
      password: '123456',
      displayName: 'นักเรียน ห้องใหม่',
      grade: 5,
      room: 12,
      petName: 'โมจิ',
      species: 'cat',
      consent: true,
    });
    assert.equal(created.status, 200, JSON.stringify(created.data));
    const freshMe = await fresh.get('/api/me');
    assert.equal(freshMe.data.user.class.name, 'ม.5/12');
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM classes WHERE code = 'M512'").get().n, 1);

    // ห้องที่มีอยู่แล้วต้องใช้ห้องเดิม ไม่สร้างซ้ำ
    const again = await client().post('/api/auth/register', {
      username: '47654',
      password: '654321',
      displayName: 'นักเรียน ห้องเดิม',
      grade: 5,
      room: 12,
      petName: 'โมจิ',
      species: 'cat',
      consent: true,
    });
    assert.equal(again.status, 200, JSON.stringify(again.data));
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM classes WHERE code = 'M512'").get().n, 1);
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

/* ------------------------------------------- โหมดอัตโนมัติ (auto mode) */

/**
 * เวลาในเทสต์ชุดนี้ต้องคิดเป็น "เวลาโรงเรียน" (TZ_OFFSET_MINUTES = 420)
 * Date.UTC(2027, 0, 4, 3, 30) + 7 ชม. = จันทร์ 4 ม.ค. 2027 เวลา 10:30 → อยู่ในคาบ 3 (10:20–11:10)
 */
const MONDAY_IN_PERIOD_3 = Date.UTC(2027, 0, 4, 3, 30);

/** ตารางเรียนตัวอย่าง: คาบ 1 = ว30101, คาบ 3 = ค33202 (ผูกกับ subjectId ที่ส่งมา) */
function autoTimetable(subjectId) {
  return {
    school: 'โรงเรียนทดสอบ',
    klass: 'ห้องอัตโนมัติ',
    periods: [
      { no: 1, start: '08:30', end: '09:20' },
      { no: 3, start: '10:20', end: '11:10' },
    ],
    days: [
      {
        day: 1,
        name: 'จันทร์',
        short: 'จ',
        slots: {
          1: { code: 'ว30101', detail: 'อัจจรา' },
          3: { code: 'ค33202', detail: 'สุภัทรา', subjectId },
        },
      },
    ],
  };
}

function makeClass(code, name) {
  return Number(
    app.db.prepare('INSERT INTO classes (name, code, created_at) VALUES (?, ?, ?)').run(name, code, clock)
      .lastInsertRowid,
  );
}

function makeSubject(classId, name, { dailyCap = 8, focusSeconds = 600 } = {}) {
  return Number(
    app.db
      .prepare(
        `INSERT INTO subjects (class_id, name, teacher_id, points_per_bottle, min_bottles, focus_seconds, daily_cap, active, created_at)
         VALUES (?, ?, NULL, 1, 1, ?, ?, 1, ?)`,
      )
      .run(classId, name, focusSeconds, dailyCap, clock).lastInsertRowid,
  );
}

describe('โหมดอัตโนมัติ: แนะนำวิชาและเริ่มเซสชันเอง', () => {
  test('suggest ใช้วิชาจากตารางเรียนเมื่ออยู่ในคาบ', async () => {
    clock = MONDAY_IN_PERIOD_3;
    const classId = makeClass('TEST-AUTO1', 'ห้องอัตโนมัติ 1');
    const social = makeSubject(classId, 'สังคมศึกษา'); // id น้อยกว่า = ตัวที่ fallback "first" จะเลือก
    const math = makeSubject(classId, 'คณิตศาสตร์');

    const admin = await adminClient();
    const saved = await admin.patch(`/api/admin/timetables/${classId}`, { timetable: autoTimetable(math) });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));

    const student = await registerStudent('autoTT', 'TEST-AUTO1');
    const res = await student.get('/api/focus/suggest');
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.source, 'timetable');
    assert.equal(res.data.subjectId, math, 'ต้องมาจากตาราง ไม่ใช่วิชาแรกของห้อง');
    assert.notEqual(res.data.subjectId, social);
    assert.equal(res.data.subjectName, 'คณิตศาสตร์');
    assert.equal(res.data.inClass, true);
    assert.equal(res.data.period.no, 3);
    assert.equal(res.data.period.start, '10:20');
    assert.equal(res.data.period.code, 'ค33202');
    assert.equal(res.data.dailyCapLeft, 8);
    assert.equal(res.data.focusSeconds, 600);
    assert.equal(res.data.reason, null);
  });

  test('ห้องที่ไม่มีตารางเรียน: ถอยไป recent แล้วค่อย first และ inClass = false', async () => {
    clock = MONDAY_IN_PERIOD_3;
    const classId = makeClass('TEST-AUTO2', 'ห้องอัตโนมัติ 2');
    const first = makeSubject(classId, 'ก วิชาแรก');
    const second = makeSubject(classId, 'ข วิชาสอง');
    const student = await registerStudent('autoFall', 'TEST-AUTO2');

    const fresh = await student.get('/api/focus/suggest');
    assert.equal(fresh.status, 200, JSON.stringify(fresh.data));
    assert.equal(fresh.data.source, 'first');
    assert.equal(fresh.data.subjectId, first);
    assert.equal(fresh.data.inClass, false);
    assert.equal(fresh.data.period, null);

    const started = await student.post('/api/focus/start', { subjectId: second });
    assert.equal(started.status, 200, JSON.stringify(started.data));
    await student.post('/api/focus/cancel', { sessionId: started.data.session.id, reason: 'ทดสอบ' });

    const again = await student.get('/api/focus/suggest');
    assert.equal(again.data.source, 'recent');
    assert.equal(again.data.subjectId, second, 'วิชาที่เพิ่งเริ่มล่าสุดต้องถูกเลือกก่อนวิชาแรก');
    assert.equal(again.data.inClass, false);
  });

  test('POST /api/focus/auto เริ่มเซสชันจริง และเรียกซ้ำยกเลิกของเดิมเหมือน /start', async () => {
    clock = MONDAY_IN_PERIOD_3;
    const classId = makeClass('TEST-AUTO3', 'ห้องอัตโนมัติ 3');
    const subjectId = makeSubject(classId, 'ฟิสิกส์');
    const student = await registerStudent('autoRun', 'TEST-AUTO3');
    const userId = app.db.prepare('SELECT id FROM users WHERE username = ?').get('autorun').id;

    const first = await student.post('/api/focus/auto', {});
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.equal(first.data.source, 'first');
    assert.equal(first.data.inClass, false);
    assert.equal(first.data.session.subjectId, subjectId);
    assert.equal(first.data.session.requiredSeconds, 600);
    assert.equal(first.data.dailyCap, 8);
    assert.equal(first.data.bottlesTodayForSubject, 0);

    const running = app.db.prepare(`SELECT * FROM focus_sessions WHERE user_id = ? AND state = 'running'`).all(userId);
    assert.equal(running.length, 1);
    assert.equal(running[0].id, first.data.session.id);
    assert.equal(running[0].subject_id, subjectId);

    clock += 1_000;
    const second = await student.post('/api/focus/auto', { subjectId });
    assert.equal(second.status, 200, JSON.stringify(second.data));
    assert.equal(second.data.source, 'body');
    assert.notEqual(second.data.session.id, first.data.session.id);

    const old = app.db.prepare('SELECT state, fail_reason FROM focus_sessions WHERE id = ?').get(first.data.session.id);
    assert.equal(old.state, 'cancelled');
    assert.equal(old.fail_reason, 'restarted');
    assert.equal(
      app.db.prepare(`SELECT COUNT(*) AS n FROM focus_sessions WHERE user_id = ? AND state = 'running'`).get(userId).n,
      1,
      'ต้องเหลือเซสชันที่กำลังวิ่งแค่หนึ่งอัน',
    );
  });

  test('auto คืน 429 daily_cap_reached เมื่อโควตาของวันนี้หมด', async () => {
    clock = MONDAY_IN_PERIOD_3;
    const classId = makeClass('TEST-AUTO4', 'ห้องอัตโนมัติ 4');
    makeSubject(classId, 'เคมี', { dailyCap: 2 });
    const student = await registerStudent('autoCap', 'TEST-AUTO4');

    for (let i = 0; i < 2; i++) {
      const start = await student.post('/api/focus/auto', {});
      assert.equal(start.status, 200, JSON.stringify(start.data));
      clock += 600_000;
      const done = await student.post('/api/focus/complete', { sessionId: start.data.session.id, hiddenMs: 600_000 });
      assert.equal(done.data.ok, true, JSON.stringify(done.data));
    }

    const blocked = await student.post('/api/focus/auto', {});
    assert.equal(blocked.status, 429, JSON.stringify(blocked.data));
    assert.equal(blocked.data.error.code, 'daily_cap_reached');

    const suggest = await student.get('/api/focus/suggest');
    assert.equal(suggest.data.source, 'none');
    assert.equal(suggest.data.reason, 'daily_cap_reached');
    assert.equal(suggest.data.subjectId, null);
    assert.equal(suggest.data.subjectName, null);
    assert.equal(suggest.data.dailyCapLeft, 0);
  });
});

describe('จับคู่ตารางเรียนกับวิชาในระบบ (แอดมิน)', () => {
  test('ตารางที่ชี้ไปวิชาของห้องอื่นถูกปฏิเสธด้วย subject_not_in_class', async () => {
    clock = MONDAY_IN_PERIOD_3;
    const classId = makeClass('TEST-AUTO5', 'ห้องอัตโนมัติ 5');
    const mine = makeSubject(classId, 'ชีววิทยา');
    const otherClassId = makeClass('TEST-AUTO5B', 'ห้องอัตโนมัติ 5ข');
    const theirs = makeSubject(otherClassId, 'ดาราศาสตร์');

    const admin = await adminClient();
    const rejected = await admin.patch(`/api/admin/timetables/${classId}`, { timetable: autoTimetable(theirs) });
    assert.equal(rejected.status, 400, JSON.stringify(rejected.data));
    assert.equal(rejected.data.error.code, 'subject_not_in_class');

    const ok = await admin.patch(`/api/admin/timetables/${classId}`, { timetable: autoTimetable(mine) });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
  });

  test('map ผูก subjectId ให้ทุกคาบที่รหัสวิชาตรงกัน และรายงานรหัสที่ไม่พบ', async () => {
    clock = MONDAY_IN_PERIOD_3;
    const classId = makeClass('TEST-AUTO6', 'ห้องอัตโนมัติ 6');
    const science = makeSubject(classId, 'วิทยาศาสตร์');
    const math = makeSubject(classId, 'คณิต');
    const admin = await adminClient();
    assert.equal(
      (await admin.patch(`/api/admin/timetables/${classId}`, { timetable: autoTimetable(null) })).status,
      200,
    );

    const before = await admin.get(`/api/admin/timetables/${classId}`);
    assert.equal(before.status, 200, JSON.stringify(before.data));
    assert.equal(before.data.classCode, 'TEST-AUTO6');
    assert.deepEqual(
      before.data.codes.map((c) => [c.code, c.slots, c.subjectId]).sort(),
      [
        ['ค33202', 1, null],
        ['ว30101', 1, null],
      ].sort(),
    );
    assert.deepEqual(before.data.subjects, [
      { id: science, name: 'วิทยาศาสตร์' },
      { id: math, name: 'คณิต' },
    ]);

    const mapped = await admin.post(`/api/admin/timetables/${classId}/map`, {
      map: { 'ค33202': math, 'ว30101': science, 'ไม่มีจริง': science },
    });
    assert.equal(mapped.status, 200, JSON.stringify(mapped.data));
    assert.equal(mapped.data.updated, 2);
    assert.deepEqual(mapped.data.unmatched, ['ไม่มีจริง']);

    const after = await admin.get(`/api/admin/timetables/${classId}`);
    assert.equal(after.data.timetable.days[0].slots['3'].subjectId, math);
    assert.equal(after.data.timetable.days[0].slots['1'].subjectId, science);
    assert.equal(after.data.codes.find((c) => c.code === 'ค33202').subjectId, math);

    const student = await registerStudent('autoMap', 'TEST-AUTO6');
    const suggest = await student.get('/api/focus/suggest');
    assert.equal(suggest.data.source, 'timetable');
    assert.equal(suggest.data.subjectId, math);

    // ส่งค่า null = ล้างการจับคู่ แต่ยังนับว่าอยู่ในคาบเรียน
    const cleared = await admin.post(`/api/admin/timetables/${classId}/map`, { map: { 'ค33202': null } });
    assert.equal(cleared.status, 200, JSON.stringify(cleared.data));
    assert.equal(cleared.data.updated, 1);
    const again = await admin.get(`/api/admin/timetables/${classId}`);
    assert.equal(again.data.timetable.days[0].slots['3'].subjectId, undefined);

    const fallback = await student.get('/api/focus/suggest');
    assert.equal(fallback.data.inClass, true);
    assert.equal(fallback.data.period.no, 3);
    assert.equal(fallback.data.source, 'first');
    assert.equal(fallback.data.subjectId, science);
  });

  test('map ปฏิเสธวิชาของห้องอื่น และ 404 เมื่อห้องยังไม่มีตาราง', async () => {
    clock = MONDAY_IN_PERIOD_3;
    const classId = makeClass('TEST-AUTO7', 'ห้องอัตโนมัติ 7');
    const emptyClassId = makeClass('TEST-AUTO7B', 'ห้องอัตโนมัติ 7ข');
    const foreign = makeSubject(emptyClassId, 'วิชาห้องอื่น');
    const admin = await adminClient();
    assert.equal(
      (await admin.patch(`/api/admin/timetables/${classId}`, { timetable: autoTimetable(null) })).status,
      200,
    );

    const wrong = await admin.post(`/api/admin/timetables/${classId}/map`, { map: { 'ค33202': foreign } });
    assert.equal(wrong.status, 400, JSON.stringify(wrong.data));
    assert.equal(wrong.data.error.code, 'subject_not_in_class');

    const noTimetable = await admin.post(`/api/admin/timetables/${emptyClassId}/map`, { map: { 'ค33202': foreign } });
    assert.equal(noTimetable.status, 404);

    const ghost = await admin.get('/api/admin/timetables/99999');
    assert.equal(ghost.status, 404);
  });

  test('เส้นทางตารางเรียนใหม่เรียกได้เฉพาะแอดมิน (นักเรียนและครูได้ 403)', async () => {
    clock = MONDAY_IN_PERIOD_3;
    const student = await registerStudent('autoGuard', 'TEST-AUTO1');
    const teacher = client();
    assert.equal((await teacher.post('/api/auth/login', { username: 'teacher1', password: 'teacher1234' })).status, 200);

    for (const c of [student, teacher]) {
      assert.equal((await c.get('/api/admin/timetables/1')).status, 403);
      assert.equal((await c.post('/api/admin/timetables/1/map', { map: { 'ว30101': 1 } })).status, 403);
    }
  });
});

/* ------------------------------------------------- โหมดทดสอบ (TEST_MODE=1) */

/**
 * โหมดทดสอบมีไว้ให้ทดลองบนมือถือได้โดยไม่ต้องรอ 10 นาทีจริง
 * ต้องเปิดด้วย env `TEST_MODE=1` เท่านั้น (ไฟล์นี้ตั้งไว้ด้านบนก่อน import server)
 */
describe('โหมดทดสอบ: ย่อเวลาโฟกัสและล้างข้อมูลทดสอบ', () => {
  test('สวิตช์ TEST_MODE ถูกอ่านจาก env ตอนโหลดโมดูล', () => {
    assert.equal(TEST_MODE, true, 'ไฟล์นี้ตั้ง TEST_MODE=1 ก่อน import จึงต้องเปิดอยู่');
    // ฝั่ง "ปิด" ถูกคุมด้วย test/api.test.js ซึ่งรันแยกโปรเซสและไม่ได้ตั้ง TEST_MODE
    // (ที่นั่นเช็กว่า /api/meta คืน testMode: false และเส้นทางทดสอบคืน 403 test_mode_off)
  });

  test('GET /api/meta บอกว่าเปิดโหมดทดสอบอยู่', async () => {
    const res = await client().get('/api/meta');
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.testMode, true);
    assert.equal(res.data.testMinSeconds, 10);
  });

  test('testSeconds ย่อเวลาเซสชันและติดธง test ตั้งแต่ตอนเริ่ม', async () => {
    clock = MONDAY_IN_PERIOD_3;
    const classId = makeClass('TEST-MODE1', 'ห้องโหมดทดสอบ 1');
    const subjectId = makeSubject(classId, 'พลศึกษา');
    const student = await registerStudent('testShort', 'TEST-MODE1');

    const start = await student.post('/api/focus/start', { subjectId, testSeconds: 30 });
    assert.equal(start.status, 200, JSON.stringify(start.data));
    assert.equal(start.data.session.requiredSeconds, 30, 'ต้องใช้ค่าจาก testSeconds ไม่ใช่ focus_seconds ของวิชา');

    const row = app.db.prepare('SELECT * FROM focus_sessions WHERE id = ?').get(start.data.session.id);
    assert.equal(row.required_seconds, 30);
    assert.ok(JSON.parse(row.flags).includes('test'), 'เซสชันทดสอบต้องติดธง test');

    // /api/focus/auto ก็รับ testSeconds เหมือนกัน (แอป Android ยิงเส้นทางนี้)
    clock += 1_000;
    const auto = await student.post('/api/focus/auto', { subjectId, testSeconds: 10 });
    assert.equal(auto.status, 200, JSON.stringify(auto.data));
    assert.equal(auto.data.session.requiredSeconds, 10);
    const autoRow = app.db.prepare('SELECT flags FROM focus_sessions WHERE id = ?').get(auto.data.session.id);
    assert.ok(JSON.parse(autoRow.flags).includes('test'));
  });

  test('testSeconds นอกช่วง 10–600 วินาที ถูกปฏิเสธ 400', async () => {
    clock = MONDAY_IN_PERIOD_3;
    const classId = makeClass('TEST-MODE2', 'ห้องโหมดทดสอบ 2');
    const subjectId = makeSubject(classId, 'การงาน');
    const student = await registerStudent('testRange', 'TEST-MODE2');

    for (const bogus of [5, 9999]) {
      const res = await student.post('/api/focus/start', { subjectId, testSeconds: bogus });
      assert.equal(res.status, 400, `testSeconds=${bogus} ต้องถูกปฏิเสธ: ${JSON.stringify(res.data)}`);
      const auto = await student.post('/api/focus/auto', { subjectId, testSeconds: bogus });
      assert.equal(auto.status, 400, `auto testSeconds=${bogus} ต้องถูกปฏิเสธ`);
    }
    assert.equal(
      app.db.prepare('SELECT COUNT(*) AS n FROM focus_sessions WHERE subject_id = ?').get(subjectId).n,
      0,
      'คำขอที่ถูกปฏิเสธต้องไม่สร้างเซสชัน',
    );
  });

  test('test/finish จ่ายรางวัลเหมือนโฟกัสครบจริง และเก็บธง test ไว้', async () => {
    clock = MONDAY_IN_PERIOD_3;
    const classId = makeClass('TEST-MODE3', 'ห้องโหมดทดสอบ 3');
    const subjectId = makeSubject(classId, 'ศิลปะ');
    const student = await registerStudent('testFinish', 'TEST-MODE3');
    const userId = app.db.prepare('SELECT id FROM users WHERE username = ?').get('testfinish').id;

    const start = await student.post('/api/focus/start', { subjectId, testSeconds: 30 });
    assert.equal(start.status, 200, JSON.stringify(start.data));

    clock += 2_000; // ไม่ต้องรอครบ 30 วินาทีจริง
    const done = await student.post('/api/focus/test/finish', {});
    assert.equal(done.status, 200, JSON.stringify(done.data));
    assert.equal(done.data.ok, true);
    assert.equal(done.data.reward.bottles, 1);
    assert.equal(done.data.reward.treats, 1);
    assert.equal(done.data.reward.subjectName, 'ศิลปะ');
    assert.equal(done.data.today.subjectSessions, 1);
    assert.equal(done.data.wallet.find((w) => w.subjectId === subjectId).bottles, 1);
    assert.equal(done.data.streak.current, 1);
    assert.ok(done.data.pet, 'ต้องคืนสถานะสัตว์เลี้ยงเหมือน /api/focus/complete');

    const row = app.db.prepare('SELECT * FROM focus_sessions WHERE id = ?').get(start.data.session.id);
    assert.equal(row.state, 'completed');
    assert.equal(row.gap_seconds, 30, 'gap_seconds ต้องเท่ากับ required_seconds');
    assert.equal(row.reward_bottles, 1);
    assert.ok(JSON.parse(row.flags).includes('test'), 'ธง test ต้องไม่ถูกเขียนทับตอนจบเซสชัน');

    const xp = app.db
      .prepare('SELECT COALESCE(SUM(delta), 0) AS n FROM xp_ledger WHERE user_id = ? AND ref = ?')
      .get(userId, row.id).n;
    assert.equal(xp, 1);
    const treats = app.db
      .prepare('SELECT COUNT(*) AS n FROM treat_ledger WHERE user_id = ? AND ref = ?')
      .get(userId, row.id).n;
    assert.equal(treats, 1);
    const audited = app.db
      .prepare("SELECT COUNT(*) AS n FROM audit WHERE actor_id = ? AND action = 'focus.test_finish'")
      .get(userId).n;
    assert.equal(audited, 1);

    const me = await student.get('/api/me');
    assert.equal(me.data.wallets.find((w) => w.subjectId === subjectId).bottles, 1);
  });

  test('test/finish คืน 404 no_active_session เมื่อไม่มีเซสชันกำลังวิ่ง', async () => {
    clock = MONDAY_IN_PERIOD_3;
    const classId = makeClass('TEST-MODE4', 'ห้องโหมดทดสอบ 4');
    makeSubject(classId, 'ประวัติศาสตร์');
    const student = await registerStudent('testIdle', 'TEST-MODE4');

    const res = await student.post('/api/focus/test/finish', {});
    assert.equal(res.status, 404, JSON.stringify(res.data));
    assert.equal(res.data.error.code, 'no_active_session');
  });

  test('test/cleanup ลบเฉพาะข้อมูลทดสอบของตัวเอง ไม่แตะของคนอื่น', async () => {
    clock = MONDAY_IN_PERIOD_3;
    const classId = makeClass('TEST-MODE5', 'ห้องโหมดทดสอบ 5');
    const subjectId = makeSubject(classId, 'ดนตรี');
    const mine = await registerStudent('testClean', 'TEST-MODE5');
    const other = await registerStudent('testKeep', 'TEST-MODE5');
    const myId = app.db.prepare('SELECT id FROM users WHERE username = ?').get('testclean').id;
    const otherId = app.db.prepare('SELECT id FROM users WHERE username = ?').get('testkeep').id;

    // นักเรียนอีกคนเก็บขวด "ของจริง" (ไม่ใช่โหมดทดสอบ) — ข้อมูลชุดนี้ต้องรอด
    const real = await other.post('/api/focus/start', { subjectId });
    assert.equal(real.status, 200, JSON.stringify(real.data));
    clock += 600_000;
    const realDone = await other.post('/api/focus/complete', { sessionId: real.data.session.id, hiddenMs: 600_000 });
    assert.equal(realDone.data.ok, true, JSON.stringify(realDone.data));

    // เจ้าของบัญชีนี้เก็บขวดด้วยโหมดทดสอบ 2 รอบ
    for (let i = 0; i < 2; i++) {
      const started = await mine.post('/api/focus/auto', { subjectId, testSeconds: 15 });
      assert.equal(started.status, 200, JSON.stringify(started.data));
      assert.equal(started.data.session.requiredSeconds, 15);
      clock += 1_000;
      assert.equal((await mine.post('/api/focus/test/finish', {})).status, 200);
    }
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM focus_sessions WHERE user_id = ?').get(myId).n, 2);

    const res = await mine.post('/api/focus/test/cleanup', {});
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.deepEqual(res.data, { ok: true, sessions: 2, bottles: 2 });

    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM focus_sessions WHERE user_id = ?').get(myId).n, 0);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM xp_ledger WHERE user_id = ?').get(myId).n, 0);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM treat_ledger WHERE user_id = ?').get(myId).n, 0);
    const cleanupAudit = app.db
      .prepare("SELECT COUNT(*) AS n FROM audit WHERE actor_id = ? AND action = 'focus.test_cleanup'")
      .get(myId).n;
    assert.equal(cleanupAudit, 1);

    // ข้อมูลของนักเรียนอีกคนต้องอยู่ครบทุกแถว
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM focus_sessions WHERE user_id = ?').get(otherId).n, 1);
    assert.equal(app.db.prepare('SELECT COALESCE(SUM(delta), 0) AS n FROM xp_ledger WHERE user_id = ?').get(otherId).n, 1);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM treat_ledger WHERE user_id = ?').get(otherId).n, 1);
    const otherMe = await other.get('/api/me');
    assert.equal(otherMe.data.wallets.find((w) => w.subjectId === subjectId).bottles, 1);

    // เรียกซ้ำตอนไม่มีข้อมูลทดสอบเหลือ = ไม่พัง และคืนศูนย์
    const again = await mine.post('/api/focus/test/cleanup', {});
    assert.deepEqual(again.data, { ok: true, sessions: 0, bottles: 0 });
  });

  test('ครูและแอดมินเรียกเส้นทางโหมดทดสอบไม่ได้ (403 นักเรียนเท่านั้น)', async () => {
    const teacher = client();
    assert.equal((await teacher.post('/api/auth/login', { username: 'teacher1', password: 'teacher1234' })).status, 200);
    const admin = await adminClient();

    for (const c of [teacher, admin]) {
      for (const path of ['/api/focus/test/finish', '/api/focus/test/cleanup']) {
        const res = await c.post(path, {});
        assert.equal(res.status, 403, `${path}: ${JSON.stringify(res.data)}`);
        assert.equal(res.data.error.code, 'forbidden');
      }
    }
  });
});

/* ------------------------------------ โหมดอัตโนมัติต้องอยู่ในคาบเรียนเท่านั้น */

describe('ตารางเรียนทดสอบเต็มทุกเวลา (FULL_TIMETABLE=1)', () => {
  test('ทุกเวลาเป็นคาบเรียน วิชามาจากตาราง และปิดแล้วกลับเป็นตารางจริง', async () => {
    const classId = makeClass('TEST-FULL', 'ห้องตารางเต็ม');
    const a = makeSubject(classId, 'วิชาเอ');
    const b = makeSubject(classId, 'วิชาบี');
    const student = await registerStudent('fullkid', 'TEST-FULL');

    process.env.FULL_TIMETABLE = '1';
    try {
      for (const [h, m] of [[0, 0], [3, 30], [12, 0], [23, 59]]) {
        clock = Date.UTC(2027, 0, 9, h, m) - 7 * 3600_000; // เวลาไทย h:m วันเสาร์
        const res = await student.get('/api/focus/suggest');
        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.equal(res.data.inClass, true, `${h}:${m} ต้องอยู่ในคาบ`);
        assert.equal(res.data.locked, true);
        assert.equal(res.data.source, 'timetable');
        assert.ok([a, b].includes(res.data.subjectId));
      }
      const tt = await student.get('/api/timetable');
      assert.equal(tt.data.testTimetable, true);
      assert.equal(tt.data.timetable.days.length, 7);
      assert.equal((await student.get('/api/meta')).data.fullTimetable, true);
    } finally {
      delete process.env.FULL_TIMETABLE;
    }

    const off = await student.get('/api/focus/suggest');
    assert.equal(off.data.inClass, false);
    assert.equal(off.data.locked, false);
  });
});

describe('ตารางเรียน: ในคาบต้องเก็บขวดเข้าวิชาของคาบนั้นเท่านั้น', () => {
  test('เลือกวิชาอื่นในคาบไม่ได้ ทั้งกดเอง (/start) และโหมดอัตโนมัติ (/auto)', async () => {
    clock = MONDAY_IN_PERIOD_3;
    const classId = makeClass('TEST-LOCK', 'ห้องล็อกวิชา');
    const other = makeSubject(classId, 'สังคมศึกษา');
    const math = makeSubject(classId, 'คณิตศาสตร์', { dailyCap: 1, focusSeconds: 60 });
    const admin = await adminClient();
    assert.equal((await admin.patch(`/api/admin/timetables/${classId}`, { timetable: autoTimetable(math) })).status, 200);
    const student = await registerStudent('lockkid', 'TEST-LOCK');

    const suggest = await student.get('/api/focus/suggest');
    assert.equal(suggest.data.locked, true);
    assert.equal(suggest.data.subjectId, math);

    const wrong = await student.post('/api/focus/start', { subjectId: other });
    assert.equal(wrong.status, 409);
    assert.equal(wrong.data.error.code, 'timetable_subject');
    assert.equal(wrong.data.error.details.subjectId, math);

    const auto = await student.post('/api/focus/auto', { subjectId: other });
    assert.equal(auto.status, 200, JSON.stringify(auto.data));
    assert.equal(auto.data.session.subjectId, math, 'โหมดอัตโนมัติต้องไม่ใช้วิชาที่ส่งมาถ้าอยู่ในคาบ');
    await student.post('/api/focus/cancel', { sessionId: auto.data.session.id, reason: 'ทดสอบ' });

    // ครบโควตาวิชาของคาบแล้ว → ไม่ไหลไปเก็บวิชาอื่นแทน
    const userId = app.db.prepare("SELECT id FROM users WHERE username = 'lockkid'").get().id;
    app.db
      .prepare(
        `INSERT INTO focus_sessions (id, user_id, subject_id, state, started_at, last_beat_at, required_seconds, ended_at, reward_bottles)
         VALUES ('lock-done', ?, ?, 'completed', ?, ?, 60, ?, 1)`,
      )
      .run(userId, math, clock - 120_000, clock - 120_000, clock - 30_000);
    const capped = await student.get('/api/focus/suggest');
    assert.equal(capped.data.subjectId, null);
    assert.equal(capped.data.reason, 'daily_cap_reached');
    assert.equal(capped.data.lockedSubjectName, 'คณิตศาสตร์');
    const autoCapped = await student.post('/api/focus/auto', {});
    assert.equal(autoCapped.status, 429);

    // นอกคาบ → เลือกวิชาเองได้ตามปกติ
    clock = Date.UTC(2027, 0, 4, 15, 0);
    const free = await student.post('/api/focus/start', { subjectId: other });
    assert.equal(free.status, 200, JSON.stringify(free.data));
    await student.post('/api/focus/cancel', { sessionId: free.data.session.id, reason: 'ทดสอบ' });
  });
});

describe('ตารางเรียน: เลยเวลาคาบไปไม่นานยังนับวิชาตามตาราง', () => {
  test('ช่วงเปลี่ยนคาบ / หลังหมดคาบไม่นาน ยังได้วิชาจากตาราง ส่วนเลยนานแล้วไม่นับ', async () => {
    const classId = makeClass('TEST-GRACE', 'ห้องเลยเวลา');
    makeSubject(classId, 'สังคมศึกษา'); // วิชาแรกของห้อง — ต้องไม่ถูกเลือกแทนวิชาตามตาราง
    const math = makeSubject(classId, 'คณิตศาสตร์');
    const admin = await adminClient();
    const saved = await admin.patch(`/api/admin/timetables/${classId}`, { timetable: autoTimetable(math) });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    const student = await registerStudent('graceTT', 'TEST-GRACE');

    // จันทร์ เวลาไทย 11:15 — คาบ 3 (10:20–11:10) เพิ่งจบไป 5 นาที
    clock = Date.UTC(2027, 0, 4, 4, 15);
    const late = await student.get('/api/focus/suggest');
    assert.equal(late.status, 200, JSON.stringify(late.data));
    assert.equal(late.data.inClass, true);
    assert.equal(late.data.source, 'timetable');
    assert.equal(late.data.subjectId, math);
    assert.equal(late.data.period.no, 3);
    assert.equal(late.data.canAutoStart, true);

    const started = await student.post('/api/focus/auto');
    assert.equal(started.status, 200, JSON.stringify(started.data));
    assert.equal(started.data.session.subjectId, math);
    assert.equal(started.data.source, 'timetable');
    await student.post('/api/focus/cancel', { sessionId: started.data.session.id, reason: 'ทดสอบ' });

    // 10:10 — ก่อนคาบ 3 เริ่ม 10 นาที → นับเป็นคาบ 3 ที่กำลังจะเริ่ม
    clock = Date.UTC(2027, 0, 4, 3, 10);
    const early = await student.get('/api/focus/suggest');
    assert.equal(early.data.inClass, true);
    assert.equal(early.data.subjectId, math);

    // 12:00 — เลยคาบ 3 มา 50 นาที → นอกคาบ ไม่นับตามตาราง
    clock = Date.UTC(2027, 0, 4, 5, 0);
    const out = await student.get('/api/focus/suggest');
    assert.equal(out.data.inClass, false);
    assert.equal(out.data.canAutoStart, false);
    assert.notEqual(out.data.source, 'timetable');
  });
});

describe('โหมดอัตโนมัติ: นอกคาบเรียนต้องไม่เริ่มให้', () => {
  const TIMETABLE = {
    school: 'โรงเรียนทดสอบ',
    klass: 'ห้องคาบเรียน',
    periods: [{ no: 1, start: '08:30', end: '09:20', label: '08.30–09.20' }],
    days: [{ day: 1, name: 'จันทร์', short: 'จ', slots: {} }],
  };

  test('มีตารางเรียนแต่อยู่นอกคาบ → 409 outside_class_hours', async () => {
    const admin = await adminClient();
    const klass = await admin.post('/api/admin/classes', { name: 'ห้องคาบเรียน', code: 'TEST-CLOCK' });
    assert.equal(klass.status, 200, JSON.stringify(klass.data));
    const subject = await admin.post('/api/admin/subjects', { classId: klass.data.id, name: 'ชีววิทยา' });
    assert.equal(subject.status, 200, JSON.stringify(subject.data));
    assert.equal((await admin.patch(`/api/admin/timetables/${klass.data.id}`, { timetable: TIMETABLE })).status, 200);

    const student = await registerStudent('clockkid', 'TEST-CLOCK');

    // จันทร์ 2027-01-04 เวลาไทย 22:00 (นอกคาบ 08:30–09:20)
    clock = Date.UTC(2027, 0, 4, 15, 0);
    const blocked = await student.post('/api/focus/auto');
    assert.equal(blocked.status, 409, JSON.stringify(blocked.data));
    assert.equal(blocked.data.error.code, 'outside_class_hours');
    const studentId = app.db.prepare("SELECT id FROM users WHERE username = 'clockkid'").get().id;
    assert.equal(
      app.db.prepare("SELECT COUNT(*) AS n FROM focus_sessions WHERE user_id = ? AND state = 'running'").get(studentId).n,
      0,
      'ต้องไม่สร้างเซสชันทิ้งไว้',
    );

    const suggest = await student.get('/api/focus/suggest');
    assert.equal(suggest.data.inClass, false);
    assert.equal(suggest.data.canAutoStart, false);

    // กดเริ่มเองยังได้ตามปกติ — กฎนี้คุมเฉพาะโหมดอัตโนมัติ
    const manual = await student.post('/api/focus/start', { subjectId: subject.data.id });
    assert.equal(manual.status, 200, JSON.stringify(manual.data));
    await student.post('/api/focus/cancel', { sessionId: manual.data.session.id, reason: 'ทดสอบ' });
  });

  test('อยู่ในคาบเรียน → เริ่มอัตโนมัติได้', async () => {
    // จันทร์ 2027-01-04 เวลาไทย 08:45 (อยู่ในคาบ 1)
    clock = Date.UTC(2027, 0, 4, 1, 45);
    const student = client();
    await student.post('/api/auth/login', { username: 'clockkid', password: STRONG });
    const suggest = await student.get('/api/focus/suggest');
    assert.equal(suggest.data.inClass, true);
    assert.equal(suggest.data.canAutoStart, true);

    const started = await student.post('/api/focus/auto');
    assert.equal(started.status, 200, JSON.stringify(started.data));
    assert.equal(started.data.inClass, true);
    await student.post('/api/focus/cancel', { sessionId: started.data.session.id, reason: 'ทดสอบ' });
  });

  test('ห้องที่ยังไม่มีตารางเรียนยังใช้โหมดอัตโนมัติได้', async () => {
    const admin = await adminClient();
    const klass = await admin.post('/api/admin/classes', { name: 'ห้องไร้ตาราง', code: 'TEST-NOTT' });
    assert.equal(klass.status, 200, JSON.stringify(klass.data));
    assert.equal((await admin.post('/api/admin/subjects', { classId: klass.data.id, name: 'ดนตรี' })).status, 200);
    const student = await registerStudent('nottable', 'TEST-NOTT');

    clock = Date.UTC(2027, 0, 4, 15, 0); // ดึกเหมือนกัน แต่ห้องนี้ไม่มีตาราง
    const res = await student.post('/api/focus/auto');
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.inClass, false);
    await student.post('/api/focus/cancel', { sessionId: res.data.session.id, reason: 'ทดสอบ' });
  });
});

describe('บั๊กที่เจอจากการทดสอบทั้งระบบ', () => {
  test('ลูบหัว/ให้ขนม ต้องคิดค่าที่ลดลงตามเวลาก่อน ไม่รีเซ็ตกลับเต็ม', async () => {
    const kid = await registerStudent('decaykid');
    const id = app.db.prepare("SELECT id FROM users WHERE username = 'decaykid'").get().id;
    app.db.prepare('UPDATE pets SET fullness = 70, happiness = 70, decays_at = ? WHERE user_id = ?').run(clock - 10 * 3600_000, id);
    clock += 60_000;
    const pat = await kid.post('/api/pet/pat', {});
    assert.equal(pat.status, 200, JSON.stringify(pat.data));
    assert.ok(pat.data.pet.happiness < 40, `happiness ${pat.data.pet.happiness} ต้องยังต่ำหลังทิ้งไว้ 10 ชม.`);
    assert.ok(pat.data.pet.fullness < 40, `fullness ${pat.data.pet.fullness} ต้องไม่เด้งกลับ`);
  });

  test('วันที่ไม่มีในตาราง (เสาร์-อาทิตย์) ไม่ใช่คาบเรียน', async () => {
    const classId = makeClass('TEST-WKND', 'ห้องวันหยุด');
    const subject = makeSubject(classId, 'คณิตศาสตร์');
    const admin = await adminClient();
    assert.equal((await admin.patch(`/api/admin/timetables/${classId}`, { timetable: autoTimetable(subject) })).status, 200);
    const kid = await registerStudent('wkndkid', 'TEST-WKND');
    clock = Date.UTC(2027, 0, 10, 3, 30); // อาทิตย์ 10:30 เวลาไทย (คาบ 3 ถ้าเป็นวันจันทร์)
    const res = await kid.get('/api/focus/suggest');
    assert.equal(res.data.inClass, false);
    assert.equal((await kid.post('/api/focus/auto', {})).status, 409);
  });

  test('ห้องที่สร้างไว้แล้วแต่ยังไม่มีวิชา → สมัครแล้วได้วิชาตั้งต้น', async () => {
    makeClass('M614', 'ม.6/14');
    const c = client();
    const reg = await c.post('/api/auth/register', {
      username: 'emptyroom', password: '123456', displayName: 'ห้อง ว่าง', grade: 6, room: 14,
      petName: 'โมจิ', species: 'cat', consent: true,
    });
    assert.equal(reg.status, 200, JSON.stringify(reg.data));
    const me = await c.get('/api/me');
    assert.ok(me.data.wallets.length >= 5);
  });

  test('แอดมินสร้างบัญชีครูด้วยรหัสอ่อนไม่ได้ และครูต้องเปลี่ยนรหัสตอนเข้าครั้งแรก', async () => {
    const admin = await adminClient();
    const weak = await admin.post('/api/admin/users', { username: 'kru.weak', password: 'password', displayName: 'ครูอ่อน' });
    assert.equal(weak.status, 400);
    const ok = await admin.post('/api/admin/users', { username: 'kru.new', password: 'Teach4Kids', displayName: 'ครูใหม่' });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    const login = await client().post('/api/auth/login', { username: 'kru.new', password: 'Teach4Kids' });
    assert.equal(login.data.mustChangePassword, true);
    const badClass = await admin.post('/api/admin/users', { username: 'kru.bad', password: 'Teach4Kids', displayName: 'ครูห้องผิด', classId: 99999 });
    assert.equal(badClass.status, 404);
  });

  test('URL/คุกกี้เข้ารหัสผิดรูปต้องไม่ทำให้เซิร์ฟเวอร์ล่ม', async () => {
    const res = await fetch(`${base}/api/subjects/%/summary`);
    assert.notEqual(res.status, 500);
    const cookie = await fetch(`${base}/api/meta`, { headers: { cookie: 'fp_sid=%E0%A4' } });
    assert.equal(cookie.status, 200);
  });
});
