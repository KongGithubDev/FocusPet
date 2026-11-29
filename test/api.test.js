import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createApp } from '../server/app.js';
import { hashPassword } from '../server/lib.js';

let app;
let base;
let clock = Date.now();
let ipSeq = 0;

// รหัสผ่านที่ผ่านนโยบายใหม่ (ยาว 8+, มีตัวอักษรและตัวเลข, ไม่อยู่ในรายการรหัสตัวอย่าง)
const STRONG = '7Kangaroo9';
const STRONG2 = 'Mocha4Bottle';

// แต่ละ "เครื่อง" ในเทสต์มี IP ของตัวเอง เพื่อไม่ให้ชน rate limit ของกันและกัน
process.env.TRUST_PROXY = '1';

before(async () => {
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
    `INSERT INTO users (username, password_hash, role, display_name, class_id, created_at) VALUES ('teacher2', ?, 'teacher', 'ครูสอง', NULL, ?)`,
  ).run(hashPassword('teacher1234'), now);
  db.prepare(
    `INSERT INTO users (username, password_hash, role, display_name, class_id, created_at) VALUES ('root', ?, 'admin', 'ผู้ดูแล', NULL, ?)`,
  ).run(hashPassword('admin12345'), now);

  const teacher1 = 1;
  const teacher2 = 2;
  db.prepare(
    `INSERT INTO subjects (class_id, name, teacher_id, points_per_bottle, min_bottles, focus_seconds, daily_cap, active, created_at)
     VALUES (1, 'คณิตศาสตร์', ?, 0.5, 2, 600, 2, 1, ?)`,
  ).run(teacher1, now);
  db.prepare(
    `INSERT INTO subjects (class_id, name, teacher_id, points_per_bottle, min_bottles, focus_seconds, daily_cap, active, created_at)
     VALUES (1, 'วิทยาศาสตร์', ?, 1, 1, 600, 8, 1, ?)`,
  ).run(teacher2, now);
});

after(async () => {
  await app.close();
});

function client() {
  let cookie = '';
  const ip = `10.9.${++ipSeq >> 8}.${ipSeq & 255}`;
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

async function registerStudent(username, classCode = 'TEST-A') {
  const c = client();
  const res = await c.post('/api/auth/register', {
    username,
    password: STRONG,
    displayName: username.toUpperCase(),
    classCode,
    petName: 'โมจิ',
    species: 'bunny',
    consent: true,
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return c;
}

const advance = (seconds) => {
  clock += seconds * 1000;
};

describe('auth', () => {
  test('register creates a pet and a per-subject wallet', async () => {
    const c = await registerStudent('alice');
    const me = await c.get('/api/me');
    assert.equal(me.status, 200);
    assert.equal(me.data.user.role, 'student');
    assert.equal(me.data.pet.name, 'โมจิ');
    assert.equal(me.data.pet.species, 'bunny');
    assert.equal(me.data.wallets.length, 2);
    assert.ok(me.data.wallets.every((w) => w.bottles === 0));
  });

  test('rejects a wrong password; an unknown class is created on register', async () => {
    const c = client();
    const bad = await c.post('/api/auth/login', { username: 'alice', password: 'nope-nope' });
    assert.equal(bad.status, 401);

    const ghost = client();
    const reg = await ghost.post('/api/auth/register', {
      username: 'ghost',
      password: STRONG,
      displayName: 'โกสต์',
      grade: 4,
      room: 7,
      petName: 'ผี',
      species: 'cat',
      consent: true,
    });
    assert.equal(reg.status, 200, JSON.stringify(reg.data));
    const me = await ghost.get('/api/me');
    assert.equal(me.data.user.class.name, 'ม.4/7');
  });

  test('protected routes require login', async () => {
    const res = await client().get('/api/me');
    assert.equal(res.status, 401);
  });
});

describe('focus sessions', () => {
  test('10 minutes of sleep yields exactly one bottle in the chosen subject', async () => {
    const c = await registerStudent('bob');
    const start = await c.post('/api/focus/start', { subjectId: 2 });
    assert.equal(start.status, 200, JSON.stringify(start.data));
    assert.equal(start.data.session.requiredSeconds, 600);

    advance(600);
    const done = await c.post('/api/focus/complete', { sessionId: start.data.session.id, hiddenMs: 600_000 });
    assert.equal(done.status, 200);
    assert.equal(done.data.ok, true);
    assert.equal(done.data.reward.bottles, 1);

    const me = await c.get('/api/me');
    const science = me.data.wallets.find((w) => w.name === 'วิทยาศาสตร์');
    const maths = me.data.wallets.find((w) => w.name === 'คณิตศาสตร์');
    assert.equal(science.bottles, 1);
    assert.equal(maths.bottles, 0, 'ขวดต้องไม่รวมกันข้ามวิชา');
    assert.equal(me.data.pet.minutes, 10);
  });

  test('waking up early breaks the bottle', async () => {
    const c = await registerStudent('carol');
    const start = await c.post('/api/focus/start', { subjectId: 2 });
    advance(180);
    const done = await c.post('/api/focus/complete', { sessionId: start.data.session.id, hiddenMs: 180_000 });
    assert.equal(done.data.ok, false);
    assert.equal(done.data.reason, 'too_early');

    const me = await c.get('/api/me');
    assert.equal(me.data.wallets.find((w) => w.name === 'วิทยาศาสตร์').bottles, 0);
  });

  test('a quick peek then re-lock still counts only the real gap', async () => {
    const c = await registerStudent('dave');
    const start = await c.post('/api/focus/start', { subjectId: 2 });

    advance(120);
    // หน้าจอตื่นตอนนาทีที่ 2 (beacon ที่ยิงทันที)
    const wake = await c.post('/api/focus/wake', { sessionId: start.data.session.id });
    assert.equal(wake.status, 200);
    assert.equal(wake.data.alreadyRecorded, false);

    advance(600); // ล็อกกลับไปอีก 10 นาที
    const done = await c.post('/api/focus/complete', { sessionId: start.data.session.id, hiddenMs: 600_000 });
    assert.equal(done.data.ok, false, 'ต้องไม่ให้ขวด เพราะหน้าจอตื่นตอนนาทีที่ 2');
    assert.equal(done.data.gapSeconds, 120);
  });

  test('daily cap stops extra bottles', async () => {
    const c = await registerStudent('erin');
    // วิทยาศาสตร์ cap = 8, คณิตศาสตร์ cap = 2 (ใช้วิชาคณิตเพื่อทดสอบเร็ว)
    for (let i = 0; i < 2; i++) {
      const start = await c.post('/api/focus/start', { subjectId: 1 });
      assert.equal(start.status, 200, JSON.stringify(start.data));
      advance(600);
      const done = await c.post('/api/focus/complete', { sessionId: start.data.session.id });
      assert.equal(done.data.ok, true);
    }
    const third = await c.post('/api/focus/start', { subjectId: 1 });
    assert.equal(third.status, 429);
    assert.match(third.data.error.message, /ครบ/);
  });

  test('time the phone was awake is never counted, even if heartbeats were missing', async () => {
    const c = await registerStudent('leo');
    const start = await c.post('/api/focus/start', { subjectId: 2 });
    advance(97);
    // หน้าจอปิดจริงแค่ 15 วินาที แต่ server ไม่ได้ยิน heartbeat 97 วินาที
    const done = await c.post('/api/focus/complete', { sessionId: start.data.session.id, hiddenMs: 15_000 });
    assert.equal(done.data.ok, false);
    assert.equal(done.data.reason, 'too_early');
  });

  test('a session cannot be completed by another user', async () => {
    const owner = await registerStudent('frank');
    const thief = await registerStudent('gina');
    const start = await owner.post('/api/focus/start', { subjectId: 2 });
    advance(700);
    const res = await thief.post('/api/focus/complete', { sessionId: start.data.session.id });
    assert.equal(res.status, 403);
    const ok = await owner.post('/api/focus/complete', { sessionId: start.data.session.id });
    assert.equal(ok.data.ok, true);
  });
});

describe('redemption flow', () => {
  test('student requests, teacher approves, bottles are deducted once', async () => {
    const student = await registerStudent('hana');
    for (let i = 0; i < 3; i++) {
      const start = await student.post('/api/focus/start', { subjectId: 2 });
      advance(600);
      await student.post('/api/focus/complete', { sessionId: start.data.session.id });
    }

    const req = await student.post('/api/redemptions', { subjectId: 2, bottles: 2, note: 'ขอแลกนะ' });
    assert.equal(req.status, 200, JSON.stringify(req.data));
    assert.equal(req.data.points, 2);

    let me = await student.get('/api/me');
    let science = me.data.wallets.find((w) => w.name === 'วิทยาศาสตร์');
    assert.equal(science.bottles, 3);
    assert.equal(science.held, 2);
    assert.equal(science.available, 1, 'ขวดที่รออนุมัติต้องถูกกันไว้');

    const teacher = client();
    await teacher.post('/api/auth/login', { username: 'teacher2', password: 'teacher1234' });
    const queue = await teacher.get('/api/staff/redemptions?status=pending');
    const item = queue.data.items.find((r) => r.studentName === 'HANA');
    assert.ok(item, 'ครูต้องเห็นคำขอในคิว');

    const other = client();
    await other.post('/api/auth/login', { username: 'teacher1', password: 'teacher1234' });
    const forbidden = await other.post(`/api/staff/redemptions/${item.id}/decide`, { action: 'approve' });
    assert.equal(forbidden.status, 403, 'ครูต่างวิชาอนุมัติไม่ได้');

    const decision = await teacher.post(`/api/staff/redemptions/${item.id}/decide`, { action: 'approve', note: 'ok' });
    assert.equal(decision.status, 200);

    me = await student.get('/api/me');
    science = me.data.wallets.find((w) => w.name === 'วิทยาศาสตร์');
    assert.equal(science.bottles, 1, 'ตัดขวดตามที่แลก');
    assert.equal(science.held, 0);

    const again = await teacher.post(`/api/staff/redemptions/${item.id}/decide`, { action: 'approve' });
    assert.equal(again.status, 409, 'อนุมัติซ้ำต้องไม่ได้');
  });

  test('cannot request more bottles than available', async () => {
    const student = await registerStudent('ivan');
    const start = await student.post('/api/focus/start', { subjectId: 2 });
    advance(600);
    await student.post('/api/focus/complete', { sessionId: start.data.session.id });

    const tooMany = await student.post('/api/redemptions', { subjectId: 2, bottles: 5 });
    assert.equal(tooMany.status, 409);
    assert.equal(tooMany.data.error.code, 'insufficient_bottles');

    const belowMin = await student.post('/api/redemptions', { subjectId: 1, bottles: 1 });
    assert.equal(belowMin.status, 400, 'คณิตศาสตร์ต้องแลกขั้นต่ำ 2 ขวด');
  });

  test('students cannot reach staff endpoints', async () => {
    const student = await registerStudent('jane');
    const res = await student.get('/api/staff/overview');
    assert.equal(res.status, 403);
  });
});

describe('pet', () => {
  test('feeding consumes a treat and raises fullness', async () => {
    const student = await registerStudent('korn');
    let me = await student.get('/api/me');
    assert.equal(me.data.pet.treats, 0);

    const start = await student.post('/api/focus/start', { subjectId: 2 });
    advance(600);
    await student.post('/api/focus/complete', { sessionId: start.data.session.id });

    me = await student.get('/api/me');
    assert.equal(me.data.pet.treats, 1);

    advance(3600 * 8); // ปล่อยไว้นานจนความอิ่มลด
    me = await student.get('/api/me');
    const beforeFeed = me.data.pet.fullness;

    const fed = await student.post('/api/pet/feed');
    assert.equal(fed.status, 200);
    assert.ok(fed.data.pet.fullness > beforeFeed);
    assert.equal(fed.data.pet.treats, 0);

    const empty = await student.post('/api/pet/feed');
    assert.equal(empty.status, 409);
    assert.equal(empty.data.error.code, 'no_treats');
  });
});

describe('android app', () => {
  test('a native login returns a bearer token that works without cookies', async () => {
    await registerStudent('nina');
    const c = client();
    const login = await c.post('/api/auth/login', {
      username: 'nina',
      password: STRONG,
      client: 'android',
    });
    assert.equal(login.status, 200);
    assert.ok(login.data.token, 'ต้องได้ token กลับมา');

    const me = await fetch(`${base}/api/me`, {
      headers: { authorization: `Bearer ${login.data.token}`, origin: 'https://localhost' },
    });
    assert.equal(me.status, 200);
    assert.equal(me.headers.get('access-control-allow-origin'), 'https://localhost');
  });

  test('CORS preflight is answered for the app origin', async () => {
    const res = await fetch(`${base}/api/focus/start`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://localhost',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type',
      },
    });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('access-control-allow-origin'), 'https://localhost');
    assert.match(res.headers.get('access-control-allow-headers') ?? '', /authorization/);
  });

  test('the OS-measured screen-off time is stored and trusted', async () => {
    const c = await registerStudent('otto');
    const start = await c.post('/api/focus/start', { subjectId: 2 });
    advance(600);
    const done = await c.post('/api/focus/complete', {
      sessionId: start.data.session.id,
      hiddenMs: 600_000,
      nativeMs: 601_000,
      platform: 'android',
    });
    assert.equal(done.data.ok, true, JSON.stringify(done.data));
    assert.equal(done.data.reward.bottles, 1);

    const session = app.db.prepare('SELECT native_ms, platform FROM focus_sessions WHERE id = ?').get(start.data.session.id);
    assert.equal(session.platform, 'android');
    assert.equal(session.native_ms, 601_000);
  });

  test('switching apps breaks the bottle immediately', async () => {
    const c = await registerStudent('pim');
    const start = await c.post('/api/focus/start', { subjectId: 2 });
    advance(240);
    const done = await c.post('/api/focus/complete', {
      sessionId: start.data.session.id,
      hiddenMs: 240_000,
      nativeMs: 240_000,
      platform: 'android',
      clientFault: 'app_switch',
    });
    assert.equal(done.data.ok, false);
    assert.equal(done.data.reason, 'app_switch');

    const me = await c.get('/api/me');
    assert.equal(me.data.wallets.find((w) => w.name === 'วิทยาศาสตร์').bottles, 0);
    const row = app.db.prepare('SELECT state, fail_reason FROM focus_sessions WHERE id = ?').get(start.data.session.id);
    assert.equal(row.state, 'failed');
    assert.equal(row.fail_reason, 'app_switch');
  });
});

describe('student id roster', () => {
  test('lookup returns the real name and class for a student id', async () => {
    const res = await client().get('/api/auth/roster?id=47651');
    assert.equal(res.status, 200);
    assert.equal(res.data.found, true);
    assert.equal(res.data.name, 'วัชรพงศ์ นามแสง');
    assert.equal(res.data.className, 'ม.6/13');

    const miss = await client().get('/api/auth/roster?id=99999');
    assert.equal(miss.data.found, false);
  });

  test('registering with a student id takes the name and class from the roster', async () => {
    const c = client();
    const res = await c.post('/api/auth/register', {
      username: '47651',
      password: STRONG,
      petName: 'ขนมปัง',
      species: 'cat',
      consent: true,
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.user.username, '47651');
    assert.equal(res.data.user.displayName, 'วัชรพงศ์ นามแสง');

    const me = await c.get('/api/me');
    assert.equal(me.data.user.class.name, 'ม.6/13');
    assert.equal(me.data.pet.name, 'ขนมปัง');

    const login = await client().post('/api/auth/login', { username: '47651', password: STRONG });
    assert.equal(login.status, 200);
  });

  test('an unknown student id must give a name to register', async () => {
    const res = await client().post('/api/auth/register', {
      username: '99999',
      password: STRONG,
      petName: 'โมจิ',
      species: 'bunny',
      consent: true,
    });
    assert.equal(res.status, 400);
    assert.match(res.data.error.message, /ชื่อ/);
    // 'roster_not_found');
  });
});

/**
 * ไฟล์นี้รันแยกโปรเซสและ "ไม่ได้" ตั้ง env TEST_MODE จึงเป็นการทดสอบฝั่ง "ปิด" จริง
 * (ฝั่ง "เปิด" อยู่ใน test/production.test.js ซึ่งตั้ง TEST_MODE=1 ก่อน import)
 */
describe('โหมดทดสอบปิดอยู่ (ไม่ได้ตั้ง TEST_MODE)', () => {
  test('GET /api/meta รายงาน testMode: false', async () => {
    const res = await client().get('/api/meta');
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.testMode, false);
    assert.equal(res.data.testMinSeconds, 10);
  });

  test('เส้นทางโหมดทดสอบคืน 403 test_mode_off และ testSeconds ถูกมองข้าม', async () => {
    const c = await registerStudent('testoff');

    const finish = await c.post('/api/focus/test/finish', {});
    assert.equal(finish.status, 403, JSON.stringify(finish.data));
    assert.equal(finish.data.error.code, 'test_mode_off');

    const cleanup = await c.post('/api/focus/test/cleanup', {});
    assert.equal(cleanup.status, 403, JSON.stringify(cleanup.data));
    assert.equal(cleanup.data.error.code, 'test_mode_off');

    // ส่ง testSeconds มาตอนโหมดทดสอบปิด = ถูกมองข้ามเงียบ ๆ ไม่ใช่ข้อผิดพลาด
    const start = await c.post('/api/focus/start', { subjectId: 2, testSeconds: 30 });
    assert.equal(start.status, 200, JSON.stringify(start.data));
    assert.equal(start.data.session.requiredSeconds, 600, 'ต้องใช้ focus_seconds ของวิชาตามปกติ');
    const row = app.db.prepare('SELECT flags FROM focus_sessions WHERE id = ?').get(start.data.session.id);
    assert.equal(row.flags, null, 'ต้องไม่ติดธง test');
  });
});

describe('ฝั่งครู: เพิ่มวิชาเอง และรีเซ็ตรหัสนักเรียน', () => {
  const teacher = (name) => {
    const c = client();
    return c.post('/api/auth/login', { username: name, password: 'teacher1234' }).then(() => c);
  };

  test('ครูเพิ่มวิชาให้ห้องใหม่ได้ และรับดูแลวิชาที่ยังไม่มีครู', async () => {
    const t1 = await teacher('teacher1');
    const created = await t1.post('/api/staff/subjects', { grade: 3, room: 2, name: 'ศิลปะ' });
    assert.equal(created.status, 200, JSON.stringify(created.data));
    assert.equal(created.data.created, true);
    assert.equal(created.data.className, 'ม.3/2');
    const overview = await t1.get('/api/staff/overview');
    assert.ok(overview.data.subjects.some((s) => s.id === created.data.id));

    // นักเรียนสมัครเข้าห้องใหม่ → ได้วิชาตั้งต้นที่ยังไม่มีครู
    const kid = client();
    const reg = await kid.post('/api/auth/register', {
      username: 'newroomkid', password: '123456', displayName: 'เด็ก ห้องใหม่',
      grade: 2, room: 9, petName: 'โมจิ', species: 'cat', consent: true,
    });
    assert.equal(reg.status, 200, JSON.stringify(reg.data));
    const subjects = app.db
      .prepare("SELECT s.name, s.teacher_id FROM subjects s JOIN classes c ON c.id = s.class_id WHERE c.code = 'M29'")
      .all();
    assert.ok(subjects.length >= 5);
    assert.ok(subjects.every((s) => s.teacher_id === null));

    const claimed = await t1.post('/api/staff/subjects', { grade: 2, room: 9, name: 'คณิตศาสตร์' });
    assert.equal(claimed.status, 200, JSON.stringify(claimed.data));
    assert.equal(claimed.data.created, false);

    // ครูอีกคนรับวิชาเดียวกันซ้ำไม่ได้
    const t2 = await teacher('teacher2');
    const taken = await t2.post('/api/staff/subjects', { grade: 2, room: 9, name: 'คณิตศาสตร์' });
    assert.equal(taken.status, 409);
    assert.equal(taken.data.error.code, 'subject_owned');
  });

  test('ครูรีเซ็ตรหัสได้เฉพาะห้องที่ผู้ดูแลระบบมอบหมาย (วิชาที่เพิ่ม/รับเองไม่นับ)', async () => {
    // newroomkid อยู่ M29 ซึ่ง teacher1 "รับดูแลเอง" → ห้ามรีเซ็ต (กันครูเพิ่มวิชาเข้าห้องไหนก็ได้แล้วยึดบัญชี)
    const kidId = app.db.prepare("SELECT id FROM users WHERE username = 'newroomkid'").get().id;
    const t1 = await teacher('teacher1');
    const selfJoined = await t1.post(`/api/staff/students/${kidId}/password`, {});
    assert.equal(selfJoined.status, 403);
    const t2 = await teacher('teacher2');
    assert.equal((await t2.post(`/api/staff/students/${kidId}/password`, {})).status, 403);

    // ห้อง TEST-A: teacher1 ได้รับมอบหมายวิชาจากผู้ดูแลระบบ → รีเซ็ตได้
    const kid = client();
    const reg = await kid.post('/api/auth/register', {
      username: 'resetkid', password: '123456', displayName: 'เด็ก รีเซ็ต',
      classCode: 'TEST-A', petName: 'โมจิ', species: 'cat', consent: true,
    });
    assert.equal(reg.status, 200, JSON.stringify(reg.data));
    const resetId = app.db.prepare("SELECT id FROM users WHERE username = 'resetkid'").get().id;
    const ok = await t1.post(`/api/staff/students/${resetId}/password`, {});
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.ok(ok.data.temporaryPassword.length >= 8);
    const login = await client().post('/api/auth/login', { username: 'resetkid', password: ok.data.temporaryPassword });
    assert.equal(login.status, 200);
    assert.equal(login.data.mustChangePassword, true);
  });
});
