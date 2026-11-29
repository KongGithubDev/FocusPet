import { api, ApiError, endpoint, normalizeBase, beacon, DEFAULT_SERVER } from './api.js';
import { isNative, screenState } from './native.js';
import {
  esc,
  mmss,
  humanDuration,
  thaiTime,
  thaiDay,
  relTime,
  pointsText,
  toast,
  openSheet,
  closeSheet,
  mountOverlay,
  clearOverlays,
  celebrate,
  statusBadge,
  meter,
  vibrate,
} from './ui.js';
import { renderPet, moodOf, SPECIES_META, bottleIcon } from './pet.js';
import { privacyHtml } from './privacy.js';

/* ------------------------------------------------------------------- state */

const app = document.getElementById('app');

// ที่อยู่เซิร์ฟเวอร์ + โทเคน (แอป Android จะมีค่าของตัวเองใน localStorage)
endpoint.load({ fallback: isNative ? DEFAULT_SERVER : '' });

const state = {
  me: null,
  authTab: 'login',
  authSpecies: 'cat',
  rankSubject: null,
  bootAt: Date.now(),
  timetable: null,
  timetableLoaded: false,
  timetableFallback: false,
  timetableDay: null,
};

let actions = {};
let renderSeq = 0;

const on = (name, fn) => {
  actions[name] = fn;
};
const go = (path) => {
  if (location.hash === `#${path}`) render();
  else location.hash = `#${path}`;
};
const currentPath = () => {
  const raw = location.hash.replace(/^#/, '');
  return raw.startsWith('/') ? raw : '/home';
};

const pct = (n) => `${Math.min(100, Math.max(0, Math.round(n)))}%`;
const speciesName = (id) => SPECIES_META[id]?.name ?? 'สัตว์เลี้ยง';
const speciesEmoji = (id) => SPECIES_META[id]?.emoji ?? '🐾';

/* -------------------------------------------------------------------- auth */

function renderServerSetup({ cancelable = false } = {}) {
  app.innerHTML = `
    <div class="auth">
      <div class="auth-hero">
        ${renderPet('cat', { mood: 'happy', level: 3 })}
        <h1>FocusPet</h1>
        <p>แอปนี้ต้องต่อกับเซิร์ฟเวอร์ของโรงเรียนก่อนเริ่มเล่น</p>
      </div>
      <div class="card">
        <form id="server-form" autocomplete="off">
          <div class="form-error" data-error></div>
          <div class="field">
            <label for="server">ที่อยู่เซิร์ฟเวอร์</label>
            <input id="server" name="server" inputmode="url" autocapitalize="none" spellcheck="false"
              required placeholder="${esc(DEFAULT_SERVER)}" value="${esc(endpoint.base)}" />
            <p class="muted small">ถามครูผู้ดูแลระบบ · โทรศัพท์ต้องอยู่ใน Wi-Fi เดียวกับเซิร์ฟเวอร์</p>
          </div>
          <button class="btn btn-primary btn-block" type="submit">เชื่อมต่อ</button>
          ${cancelable ? '<button class="btn btn-block" type="button" data-cancel>ย้อนกลับ</button>' : ''}
        </form>
      </div>
    </div>`;

  const form = app.querySelector('#server-form');
  const errBox = form.querySelector('[data-error]');
  const back = form.querySelector('[data-cancel]');
  if (back) {
    back.addEventListener('click', () => {
      state.authMode = 'auth';
      renderAuth();
    });
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errBox.classList.remove('show');
    const raw = form.querySelector('#server').value;
    const base = normalizeBase(raw);
    if (!base) {
      errBox.textContent = 'ที่อยู่ไม่ถูกต้อง ตัวอย่าง: http://192.168.1.10:3000';
      errBox.classList.add('show');
      return;
    }
    const previous = endpoint.base;
    endpoint.setBase(base);
    try {
      await api.meta();
      state.authMode = 'auth';
      vibrate(20);
      renderAuth();
    } catch (err) {
      endpoint.setBase(previous);
      errBox.textContent = err.message;
      errBox.classList.add('show');
    }
  });
}

function renderAuth() {
  if (isNative && !endpoint.base) return renderServerSetup();
  if (state.authMode === 'server') return renderServerSetup({ cancelable: true });

  const tab = state.authTab;
  const speciesButtons = Object.entries(SPECIES_META)
    .map(
      ([id, meta]) => `<button type="button" class="species-option ${state.authSpecies === id ? 'active' : ''}"
        data-action="pick-species" data-species="${id}">
        <span class="emoji">${meta.emoji}</span>${esc(meta.name)}
      </button>`,
    )
    .join('');

  app.innerHTML = `
    <div class="auth">
      <div class="auth-hero">
        ${renderPet(state.authSpecies, { mood: 'happy', level: 3 })}
        <h1>FocusPet</h1>
        <p>วางโทรศัพท์ให้นอนหลับ 10 นาที เก็บขวด XP ไปเลี้ยงสัตว์ แล้วแลกคะแนนกับครู</p>
      </div>

      <div class="card">
        <div class="segmented">
          <button data-action="auth-tab" data-tab="login" class="${tab === 'login' ? 'active' : ''}">เข้าสู่ระบบ</button>
          <button data-action="auth-tab" data-tab="register" class="${tab === 'register' ? 'active' : ''}">สมัครใหม่</button>
        </div>
        <form id="auth-form" autocomplete="on">
          <div class="form-error" data-error></div>
          <div class="field">
            <label for="username">${tab === 'login' ? 'รหัสประจำตัว / ชื่อผู้ใช้' : 'รหัสประจำตัวนักเรียน'}</label>
            <input id="username" name="username" autocomplete="username" inputmode="${tab === 'login' ? 'text' : 'numeric'}" autocapitalize="none" required placeholder="เช่น 47651" />
            <p class="muted small" data-roster-hint>${
              tab === 'login' ? 'นักเรียนใช้รหัสประจำตัว · ครูใช้ชื่อผู้ใช้ที่ได้รับ' : 'พิมพ์รหัส 5 หลักจากบัตรนักเรียน'
            }</p>
          </div>
          <div class="roster-hit" data-roster hidden></div>
          <div class="field">
            <label for="password">รหัสผ่าน</label>
            <input id="password" name="password" type="password" autocomplete="${tab === 'login' ? 'current-password' : 'new-password'}" required placeholder="${tab === 'login' ? '' : 'อย่างน้อย 6 ตัว'}" />
          </div>
          ${
            tab === 'register'
              ? `
            <div data-manual>
              <div class="field">
                <label for="displayName">ชื่อ-นามสกุล</label>
                <input id="displayName" name="displayName" maxlength="40" required placeholder="เช่น วัชรพงศ์ นามแสง" />
              </div>
              <div class="field-row">
                <div class="field">
                  <label for="grade">ชั้น</label>
                  <select id="grade" name="grade" required>
                    <option value="" disabled selected>เลือกชั้น</option>
                    ${[1, 2, 3, 4, 5, 6].map((g) => `<option value="${g}">ม.${g}</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label for="room">ห้องที่</label>
                  <input id="room" name="room" type="number" inputmode="numeric" min="1" max="99" required placeholder="เช่น 13" />
                </div>
              </div>
            </div>
            <div class="field">
              <label for="petName">ชื่อสัตว์เลี้ยง</label>
              <input id="petName" name="petName" maxlength="20" required placeholder="เช่น ขนมปัง" />
            </div>
            <div class="field">
              <label>เลือกสัตว์เลี้ยงของคุณ</label>
              <div class="species-picker">${speciesButtons}</div>
            </div>
            <label class="consent-row">
              <input type="checkbox" id="consent" name="consent" required />
              <span>ฉันและผู้ปกครองได้อ่าน
                <button type="button" class="link-btn" data-action="privacy">ประกาศความเป็นส่วนตัว</button>
                และยินยอมให้โรงเรียนเก็บชื่อ-นามสกุลกับรหัสประจำตัวเพื่อใช้ในระบบนี้</span>
            </label>`
              : ''
          }
          <button class="btn btn-primary btn-block" type="submit">${tab === 'login' ? 'เข้าเล่นเลย' : 'สร้างตัวละคร'}</button>
        </form>
      </div>
      <p class="center muted">ครั้งแรกให้กด “สมัครใหม่” ด้วยรหัสของตัวเอง</p>
      <p class="center"><button class="btn btn-sm btn-ghost" type="button" data-action="privacy">ประกาศความเป็นส่วนตัว</button></p>
      ${
        isNative && endpoint.base
          ? `<p class="center"><button class="btn btn-sm btn-ghost" type="button" data-action="server-setup">เซิร์ฟเวอร์: ${esc(endpoint.base)}</button></p>`
          : ''
      }
    </div>`;

  actions = {};
  on('auth-tab', (el) => {
    state.authTab = el.dataset.tab;
    renderAuth();
  });
  on('pick-species', (el) => {
    // สลับแค่ปุ่มที่เลือก — ห้าม renderAuth() เพราะจะล้างทุกช่องที่กรอกไว้
    state.authSpecies = el.dataset.species;
    app.querySelectorAll('.species-option').forEach((b) => b.classList.toggle('active', b === el));
  });
  on('server-setup', () => {
    state.authMode = 'server';
    renderAuth();
  });
  on('privacy', () => openPrivacy());

  const form = app.querySelector('#auth-form');

  // สมัครใหม่: พอพิมพ์รหัส 5 หลัก ระบบค้นทะเบียนนักเรียนแล้วโชว์ชื่อ-ห้องให้เอง
  if (tab === 'register') {
    const input = form.querySelector('#username');
    const hit = form.querySelector('[data-roster]');
    const manual = form.querySelector('[data-manual]');
    const hint = form.querySelector('[data-roster-hint]');
    const setManual = (on) => {
      manual.hidden = !on;
      // ต้องปิด select ด้วย ไม่งั้นช่อง "ชั้น" ที่ซ่อนอยู่ (required) จะบล็อกการส่งฟอร์ม
      for (const el of manual.querySelectorAll('input, select')) el.disabled = !on;
    };
    let timer;

    const lookup = async () => {
      const id = input.value.trim();
      if (!/^\d{5}$/.test(id)) {
        hit.hidden = true;
        setManual(true);
        hint.textContent = 'พิมพ์รหัส 5 หลักจากบัตรนักเรียน';
        return;
      }
      try {
        const res = await api.rosterLookup(id);
        if (input.value.trim() !== id) return; // ผู้ใช้พิมพ์ต่อระหว่างรอ
        if (res?.found) {
          hit.innerHTML = `<strong>${esc(res.name)}</strong><span>${esc(res.className)} · ชื่อนี้จะใช้ในเกม</span>`;
          hit.hidden = false;
          setManual(false);
          hint.textContent = 'พบรหัสในทะเบียนนักเรียนแล้ว ✓';
        } else {
          hit.hidden = true;
          setManual(true);
          hint.textContent = 'ไม่พบรหัสนี้ในทะเบียน — กรอกชื่อ ชั้น และห้องเองได้เลย';
        }
      } catch {
        /* ออฟไลน์: ให้กรอกเองเหมือนเดิม */
      }
    };

    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(lookup, 350);
    });
    input.addEventListener('blur', () => {
      clearTimeout(timer);
      lookup();
    });
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    const errBox = form.querySelector('[data-error]');
    errBox.classList.remove('show');
    const data = Object.fromEntries(new FormData(form));
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    try {
      if (state.authTab === 'login') {
        const res = await api.login(data.username, data.password, isNative ? 'android' : undefined);
        if (res?.mustChangePassword || res?.user?.mustChangePassword) {
          vibrate(20);
          state.me = null;
          return renderPasswordChange({ forced: true, username: data.username });
        }
      } else {
        await api.register({
          username: data.username,
          password: data.password,
          displayName: data.displayName,
          grade: data.grade,
          room: data.room,
          petName: data.petName,
          species: state.authSpecies,
          consent: form.querySelector('#consent')?.checked === true,
          ...(isNative ? { client: 'android' } : {}),
        });
      }
      state.me = await api.me();
      vibrate(20);
      go(defaultRoute(state.me.user.role));
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.add('show');
      vibrate([10, 40, 10]);
    } finally {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
    }
  });
}

const defaultRoute = (role) => (role === 'student' ? '/home' : '/staff');

/* ------------------------------------------------- เปลี่ยนรหัสผ่าน / PDPA */

/** ประกาศความเป็นส่วนตัว — แสดงในแอปได้โดยไม่ต้องออกไปเปิดเบราว์เซอร์ */
function openPrivacy() {
  openSheet({
    title: 'ประกาศความเป็นส่วนตัว',
    sub: 'ข้อมูลที่ระบบเก็บ ใช้ทำอะไร และขอลบได้อย่างไร',
    body: privacyHtml(),
  });
}

/**
 * จอบังคับตั้งรหัสผ่านใหม่ (ใช้ตอนเข้าด้วยรหัสที่ครูแจก/รหัสที่รีเซ็ตให้)
 * เซิร์ฟเวอร์จะปฏิเสธ API อื่นทั้งหมดด้วย `password_change_required` จนกว่าจะเปลี่ยนเสร็จ
 */
function renderPasswordChange({ forced = false, username = '' } = {}) {
  clearOverlays();
  app.innerHTML = `
    <div class="auth">
      <div class="auth-hero">
        ${renderPet(state.authSpecies, { mood: 'ok', level: 2 })}
        <h1>ตั้งรหัสผ่านใหม่</h1>
        <p>${
          forced
            ? 'ครั้งแรกต้องเปลี่ยนรหัสผ่านชั่วคราว เป็นรหัสที่มีแค่คุณรู้'
            : 'ตั้งรหัสผ่านใหม่สำหรับบัญชีของคุณ'
        }</p>
      </div>
      <div class="card">
        <form id="password-form" autocomplete="off">
          <div class="form-error" data-error></div>
          ${username ? `<p class="muted small">บัญชี: <strong>${esc(username)}</strong></p>` : ''}
          <div class="field">
            <label for="currentPassword">รหัสผ่านเดิม</label>
            <input id="currentPassword" name="currentPassword" type="password" autocomplete="current-password" required />
          </div>
          <div class="field">
            <label for="newPassword">รหัสผ่านใหม่</label>
            <input id="newPassword" name="newPassword" type="password" autocomplete="new-password" required
              minlength="6" placeholder="อย่างน้อย 6 ตัว" />
            <p class="muted small">นักเรียน 6 ตัวขึ้นไป · ครู/แอดมิน 8 ตัวขึ้นไป มีทั้งตัวอักษรและตัวเลข</p>
          </div>
          <div class="field">
            <label for="confirmPassword">พิมพ์รหัสผ่านใหม่อีกครั้ง</label>
            <input id="confirmPassword" name="confirmPassword" type="password" autocomplete="new-password" required minlength="6" />
          </div>
          <button class="btn btn-primary btn-block" type="submit">บันทึกรหัสผ่านใหม่</button>
          <button class="btn btn-block btn-ghost" type="button" data-action="back-to-login">ออกจากระบบ</button>
        </form>
      </div>
      <p class="center muted small">ห้ามใช้รหัสตัวอย่าง เช่น student1234 · ห้ามใส่รหัสประจำตัวของตัวเองไว้ในรหัสผ่าน</p>
    </div>`;

  actions = {};
  on('back-to-login', () => doLogout());

  const form = app.querySelector('#password-form');
  const errBox = form.querySelector('[data-error]');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    errBox.classList.remove('show');
    const current = form.querySelector('#currentPassword').value;
    const next = form.querySelector('#newPassword').value;
    const confirm = form.querySelector('#confirmPassword').value;
    if (next !== confirm) {
      errBox.textContent = 'รหัสผ่านใหม่สองช่องไม่ตรงกัน';
      errBox.classList.add('show');
      return;
    }
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    try {
      await api.changePassword(current, next, isNative ? 'android' : undefined);
      state.me = await api.me();
      vibrate(20);
      toast('เปลี่ยนรหัสผ่านเรียบร้อย', 'ok');
      go(defaultRoute(state.me.user.role));
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.add('show');
      vibrate([10, 40, 10]);
    } finally {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
    }
  });
}

/* ------------------------------------------------------------ เมนูทดสอบ */

const TEST_PRESETS = [
  { seconds: 20, label: '20 วินาที' },
  { seconds: 60, label: '1 นาที' },
  { seconds: 120, label: '2 นาที' },
  { seconds: 0, label: 'ของจริง (ตามวิชา)' },
];

/**
 * เมนูทดสอบ — โผล่เฉพาะเมื่อเซิร์ฟเวอร์เปิด `TEST_MODE=1` เท่านั้น
 * มีไว้ให้ทดสอบทั้งวงจรโดยไม่ต้องรอครบ 10 นาทีจริง
 */
async function openTestSheet() {
  const auto = screenState.autoAvailable() ? await screenState.autoState() : null;
  const chosen = testSeconds();

  const presets = TEST_PRESETS.map(
    (p) => `<button class="btn ${p.seconds === chosen ? 'btn-primary' : ''}" data-preset="${p.seconds}">${p.label}</button>`,
  ).join('');

  const autoLine = !screenState.autoAvailable()
    ? 'เปิดในเบราว์เซอร์ — โหมดอัตโนมัติมีเฉพาะในแอป Android'
    : auto?.armed
      ? `โหมดอัตโนมัติ: เปิดอยู่${auto.serviceRunning === false ? ' (service ไม่ทำงาน!)' : ''}` +
        `${auto.sessionId ? ` · กำลังนับ${auto.counting ? '' : ' (จอติดอยู่)'} ${Math.round((auto.darkAccumMs ?? 0) / 1000)} วิ` : ' · ยังไม่มีรอบ'}` +
        `${auto.testSeconds ? ` · รอบทดสอบ ${auto.testSeconds} วิ` : ''}`
      : 'โหมดอัตโนมัติ: ปิดอยู่';

  openSheet({
    title: '🧪 เมนูทดสอบ',
    sub: 'เซิร์ฟเวอร์เปิด TEST_MODE อยู่ · ห้ามเปิดบนเครื่องที่ใช้งานจริง',
    body: `
      <p class="muted small">${esc(autoLine)}${auto?.lastResult ? ` · ล่าสุด: ${esc(auto.lastResult)}` : ''}</p>
      <div class="field">
        <label>ความยาวรอบสำหรับทดสอบ</label>
        <div class="test-presets">${presets}</div>
        <p class="muted small">ใช้กับโหมดอัตโนมัติ · เซิร์ฟเวอร์จำกัด 10–600 วินาที</p>
      </div>
      <div class="sheet-actions">
        <button class="btn btn-mint btn-block" data-test="finish">⏭️ จบรอบนี้ทันที (ได้ขวดเลย)</button>
        <button class="btn btn-block" data-test="refresh">🔄 รีเฟรชสถานะ</button>
        <button class="btn btn-block" data-test="cleanup">🧹 ล้างข้อมูลทดสอบของฉัน</button>
      </div>`,
    onMount(body, close) {
      for (const button of body.querySelectorAll('[data-preset]')) {
        button.addEventListener('click', async () => {
          const seconds = Number(button.dataset.preset);
          setTestSeconds(seconds);
          // โหมดอัตโนมัติอ่านค่านี้ตอนติดอาวุธ → ต้องส่งค่าใหม่ให้ service
          if (auto?.armed && endpoint.base && storedToken()) {
            await screenState.arm({ baseUrl: endpoint.base, token: storedToken(), testSeconds: seconds });
          }
          toast(seconds ? `ตั้งรอบทดสอบเป็น ${seconds} วินาที` : 'กลับไปใช้เวลาจริงของวิชา', 'ok');
          close();
          render({ silent: true }); // ให้แถบทดสอบบนหน้าแรกแสดงค่าใหม่ทันที
          openTestSheet();
        });
      }

      body.querySelector('[data-test="refresh"]').addEventListener('click', () => {
        close();
        openTestSheet();
      });

      body.querySelector('[data-test="finish"]').addEventListener('click', async () => {
        try {
          const res = await api.testFinish();
          close();
          clearOverlays();
          state.homeState = {};
          state.me = await api.me();
          if (res?.reward) {
            celebrate({
              title: 'จบรอบแบบทดสอบ',
              message: `ได้ ${res.reward.bottles} ขวด วิชา${res.reward.subjectName ?? ''}`,
              pills: [{ text: `+${res.reward.bottles} ขวด` }, { text: `+${res.reward.treats} ขนม` }],
              onClose: () => render(),
            });
          } else {
            render();
          }
        } catch (err) {
          toast(err.message, 'error');
        }
      });

      body.querySelector('[data-test="cleanup"]').addEventListener('click', async () => {
        try {
          const res = await api.testCleanup();
          close();
          toast(`ล้างแล้ว: ${res.sessions} รอบ · ${res.bottles} ขวด`, 'ok');
          state.me = await api.me();
          render();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    },
  });
}

/** เมนูบัญชี (ปุ่ม ↩ บนแถบบน) — เปลี่ยนรหัสผ่าน / ออกจากระบบ / ออกจากทุกเครื่อง */
function openAccountSheet() {
  const user = state.me?.user;
  openSheet({
    title: 'บัญชีของฉัน',
    sub: [user?.displayName, user?.class?.name].filter(Boolean).join(' · '),
    body: `
      <div class="sheet-actions">
        <button class="btn btn-block" data-sheet="password">🔑 เปลี่ยนรหัสผ่าน</button>
        <button class="btn btn-block" data-sheet="privacy">🛡️ ประกาศความเป็นส่วนตัว</button>
        ${state.meta?.testMode ? '<button class="btn btn-block" data-sheet="test">🧪 เมนูทดสอบ</button>' : ''}
        <button class="btn btn-block" data-sheet="logout-all">📵 ออกจากระบบทุกเครื่อง</button>
        <button class="btn btn-primary btn-block" data-sheet="logout">↩ ออกจากระบบเครื่องนี้</button>
      </div>`,
    onMount(body, close) {
      body.querySelector('[data-sheet="password"]').addEventListener('click', () => {
        close();
        renderPasswordChange({ username: user?.username ?? '' });
      });
      body.querySelector('[data-sheet="privacy"]').addEventListener('click', () => {
        close();
        openPrivacy();
      });
      body.querySelector('[data-sheet="test"]')?.addEventListener('click', () => {
        close();
        openTestSheet();
      });
      body.querySelector('[data-sheet="logout-all"]').addEventListener('click', async () => {
        close();
        try {
          await api.logoutAll();
        } catch {
          /* ถึงจะพลาดก็ยังออกจากเครื่องนี้ให้ */
        }
        if (screenState.autoAvailable()) await screenState.disarm();
        endpoint.setToken('');
        state.me = null;
        state.homeState = {};
        state.autoTried = false;
        clearOverlays();
        location.hash = '';
        toast('ออกจากระบบทุกเครื่องแล้ว', 'ok');
        renderAuth();
      });
      body.querySelector('[data-sheet="logout"]').addEventListener('click', () => {
        close();
        doLogout();
      });
    },
  });
}

/* ------------------------------------------------------------------- shell */

function shell(content, activeTab) {
  const role = state.me?.user?.role ?? 'student';
  const tabs =
    role === 'student'
      ? [
          ['/home', '🐾', 'สัตว์เลี้ยง'],
          ['/bottles', '🍼', 'ขวด XP'],
          ['/timetable', '📅', 'ตารางเรียน'],
          ['/rank', '🏆', 'อันดับ'],
        ]
      : [
          ['/staff', '📚', 'ภาพรวม'],
          ['/queue', '📥', 'คิวอนุมัติ'],
          ...(role === 'admin' ? [['/admin', '⚙️', 'ระบบ']] : []),
        ];

  const pending = state.pendingBadge ?? 0;
  const klass = state.me?.user?.class?.name;
  const who = state.me?.user?.displayName ?? '';
  const subtitle = role === 'student' ? [who, klass].filter(Boolean).join(' · ') : who;

  return `
    <header class="topbar">
      <div class="brand">
        <span class="brand-mark">🍼</span>
        <div>FocusPet<small>${esc(subtitle || 'ยังไม่เข้าห้อง')}</small></div>
      </div>
      <div style="display:flex;gap:8px">
        ${role === 'student' ? `<button class="icon-btn" data-action="rename-pet" title="เปลี่ยนชื่อสัตว์เลี้ยง">✏️</button>` : ''}
        <button class="icon-btn" data-action="logout" title="ออกจากระบบ">↩</button>
      </div>
    </header>
    ${content}
    <nav class="tabbar">
      ${tabs
        .map(
          ([path, icon, label]) => `
        <button class="tab ${path === activeTab ? 'active' : ''}" data-action="nav" data-path="${path}">
          <span class="tab-icon">${icon}</span>${esc(label)}
          ${path === '/queue' && pending > 0 ? '<span class="dot"></span>' : ''}
        </button>`,
        )
        .join('')}
    </nav>`;
}

/* --------------------------------------------------- โหมดอัตโนมัติ (Android) */

// โทเคนถูกเก็บโดย public/js/api.js (endpoint.setToken) — service ฝั่ง Android ต้องใช้ค่าเดียวกัน
const TOKEN_KEY = 'focuspet.token';
const TEST_SECONDS_KEY = 'focuspet.testSeconds';

/** ความยาวรอบที่เลือกไว้ในเมนูทดสอบ (0 = ใช้ค่าจริงของวิชา) — ใช้ได้เฉพาะเมื่อเซิร์ฟเวอร์เปิดโหมดทดสอบ */
function testSeconds() {
  if (!state.meta?.testMode) return 0;
  try {
    const n = Number(localStorage.getItem(TEST_SECONDS_KEY) ?? 0);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

function setTestSeconds(n) {
  try {
    if (n > 0) localStorage.setItem(TEST_SECONDS_KEY, String(n));
    else localStorage.removeItem(TEST_SECONDS_KEY);
  } catch {
    /* โหมดส่วนตัว — ใช้ค่าตั้งต้น */
  }
}

function storedToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

/**
 * การ์ด "โหมดอัตโนมัติ" บนหน้าแรก — แสดงเฉพาะในแอป Android ที่มี service นี้
 * เปิดแล้วระบบจะเริ่มนับเองทุกครั้งที่ปิดจอ ไม่ต้องกดเริ่ม และนับต่อแม้ปิดแอป
 */
function autoCard(auto, me) {
  if (!screenState.autoAvailable()) return '';
  const armed = Boolean(auto?.armed);
  const minutes = Math.round((me.rules.focusSeconds ?? 600) / 60);

  if (!armed) {
    return `<div class="card auto-card">
      <div class="card-title"><h2>โหมดอัตโนมัติ</h2><span class="sub">ยังไม่ทำงาน</span></div>
      <p class="muted">ต้องเปิดโหมดนี้ถึงจะเก็บขวดได้ — แค่ปิดหน้าจอระหว่างคาบเรียน ระบบนับ ${minutes} นาทีให้เอง
        และขวดจะเข้าวิชาตามตารางเรียนของคาบนั้น</p>
      ${auto?.lastResult ? `<p class="muted small">ล่าสุด: ${esc(auto.lastResult)}</p>` : ''}
      <button class="btn btn-primary btn-block" data-action="auto-on">⚡ เปิดโหมดอัตโนมัติ</button>
    </div>`;
  }

  const counting = Boolean(auto?.counting);
  const required = Number(auto?.requiredMs ?? 0);
  const dark = Number(auto?.darkAccumMs ?? 0);
  const leftMinutes = required > 0 ? Math.max(0, Math.ceil((required - dark) / 60_000)) : minutes;

  return `<div class="card auto-card armed">
    <div class="card-title"><h2>โหมดอัตโนมัติ</h2><span class="sub">กำลังทำงาน</span></div>
    <p class="muted">${
      auto?.sessionId
        ? counting
          ? `กำลังนับอยู่${auto.subjectName ? ` · วิชา${esc(auto.subjectName)}` : ''} — ปิดจอต่ออีกประมาณ ${leftMinutes} นาที`
          : `มีรอบค้างอยู่${auto.subjectName ? ` · วิชา${esc(auto.subjectName)}` : ''} — ปิดจอเพื่อนับต่อ`
        : `ปิดหน้าจอได้เลย ระบบจะเริ่มนับให้เอง (${minutes} นาที = 1 ขวด · เข้าวิชาตามตารางเรียน)`
    }</p>
    ${auto?.lastResult ? `<p class="muted small">ล่าสุด: ${esc(auto.lastResult)}</p>` : ''}
    ${
      auto?.notificationsAllowed === false
        ? `<p class="muted small">ยังไม่ได้อนุญาตการแจ้งเตือน จะไม่เห็นข้อความตอนได้ขวด
            <button class="link-btn" data-action="auto-notify">อนุญาต</button></p>`
        : ''
    }
    <div class="pet-actions">
      <button class="btn btn-ghost" data-action="auto-battery">🔋 ตั้งค่าแบตเตอรี่</button>
    </div>
  </div>`;
}

const AUTO_TIPS_KEY = 'focuspet.autoTipsSeen';

/**
 * เปิดโหมดอัตโนมัติ — แอป Android ใช้โหมดนี้เป็นทางเดียวในการเก็บขวด
 * หน้าแรกเรียกให้เองทุกครั้งที่ยังไม่เปิด (เช่น ล็อกอินครั้งแรก หรือระบบปิด service ไป)
 * `silent` = ไม่โชว์ toast/คำแนะนำซ้ำ ถ้าเคยเห็นแล้ว
 */
async function enableAutoMode({ silent = false } = {}) {
  const token = storedToken();
  if (!endpoint.base || !token) {
    if (!silent) toast('ต้องต่อเซิร์ฟเวอร์และเข้าสู่ระบบก่อน', 'error');
    return;
  }
  await screenState.requestNotificationPermission();
  const res = await screenState.arm({ baseUrl: endpoint.base, token, testSeconds: testSeconds() });
  if (!res?.armed) {
    toast('เปิดโหมดอัตโนมัติไม่สำเร็จ ลองเปิดแอปใหม่อีกครั้ง', 'error');
    return;
  }
  state.auto = res;
  let tipsSeen = false;
  try {
    tipsSeen = localStorage.getItem(AUTO_TIPS_KEY) === '1';
    localStorage.setItem(AUTO_TIPS_KEY, '1');
  } catch {
    /* ignore */
  }
  if (silent && tipsSeen) {
    render({ silent: true });
    return;
  }
  vibrate(20);
  toast('เปิดโหมดอัตโนมัติแล้ว ปิดจอได้เลย', 'ok');
  openSheet({
    title: 'เปิดโหมดอัตโนมัติแล้ว',
    sub: 'อ่านสองข้อนี้ก่อนใช้ในคาบเรียน',
    body: `<ol class="auto-tips">
        <li>ระบบนับจาก <strong>สถานะจอจริง</strong> — ปิดจอแล้ววางไว้ ครบเวลาจะได้ขวดทันทีโดยไม่ต้องเปิดจอ</li>
        <li>เปิดจอหรือสลับแอปก่อนครบเวลา = ขวดแตกเหมือนเดิม</li>
        <li>เครื่อง Xiaomi/Oppo/Vivo ต้องตั้ง "ไม่ประหยัดแบตกับแอปนี้" ไม่งั้นระบบอาจปิด service กลางคัน</li>
      </ol>
      <button class="btn btn-block" data-tips-battery>🔋 ไปตั้งค่าแบตเตอรี่</button>
      <button class="btn btn-primary btn-block" data-tips-close>เข้าใจแล้ว</button>`,
    onMount(body, close) {
      body.querySelector('[data-tips-battery]').addEventListener('click', () => screenState.openBatterySettings());
      body.querySelector('[data-tips-close]').addEventListener('click', close);
    },
  });
  render({ silent: true });
}

/** "ครูสมศรี" — ไม่เติม "ครู" ซ้ำถ้าชื่อขึ้นต้นด้วยครูอยู่แล้ว */
const teacherLabel = (name) => (!name ? 'ยังไม่มีครูดูแล' : /^(ครู|อ\.|อาจารย์)/.test(name) ? name : `ครู${name}`);

/* -------------------------------------------------------------------- home */

async function viewHome() {
  const [me, auto] = await Promise.all([api.me(), screenState.autoState()]);
  state.me = me;
  state.auto = auto;
  if (me.user.role !== 'student') return go('/staff');

  const { pet, wallets, streak, today, recent } = me;
  const hs = state.homeState ?? {};
  const mood = moodOf(pet);
  const autoArmed = Boolean(auto?.armed);

  // เปิดหน้าแรกเมื่อไร ให้ส่งที่อยู่เซิร์ฟเวอร์ + โทเคนปัจจุบันให้ service อีกครั้งเสมอ
  // ครอบคลุมทั้ง service ถูกระบบฆ่า, ย้ายเซิร์ฟเวอร์, เปลี่ยนรหัสผ่าน และล็อกอินบัญชีใหม่
  // (arm ซ้ำปลอดภัย — service แค่รับค่าใหม่ ไม่รีเซ็ตรอบที่กำลังนับอยู่)
  if (autoArmed && endpoint.base && storedToken()) {
    // ส่งค่าใหม่ให้ service เฉพาะเมื่อจำเป็น (service ตาย / ย้ายเซิร์ฟเวอร์ / เปลี่ยนค่าทดสอบ)
    // หน้าแรกรีเฟรชทุก 20 วิ ไม่ต้องสั่ง service ทุกครั้ง
    if (auto.serviceRunning === false || auto.baseUrl !== endpoint.base || Number(auto.testSeconds ?? 0) !== testSeconds() || state.autoToken !== storedToken()) {
      state.autoToken = storedToken();
      screenState.arm({ baseUrl: endpoint.base, token: storedToken(), testSeconds: testSeconds() });
    }
  } else if (screenState.autoAvailable() && !state.autoTried && endpoint.base && storedToken()) {
    // โหมดอัตโนมัติเป็นทางเดียวในการเก็บขวด → เปิดให้เองเลย (ลองครั้งเดียวต่อการเปิดแอป กันวนซ้ำ)
    state.autoTried = true;
    setTimeout(() => enableAutoMode({ silent: true }), 0);
  }

  const active = hs.session
    ? `<div class="focus-cta"><h3>มีเซสชันค้างอยู่ 🌙</h3>
        <p>กดเพื่อกลับไปหน้าโหมดหลับของวิชา ${esc(hs.session.subjectName ?? '')}</p>
        <button class="btn btn-primary" data-action="resume-focus">ไปต่อ</button></div>`
    : '';

  const html = `
    <div class="card pet-card">
      <div class="pet-stage">
        <div class="streak-badge">🔥 ${streak.current ? `${streak.current} วันติด` : 'เริ่มวันแรก!'}${
          streak.current >= 3 ? ' · โบนัสขนม!' : ''
        }</div>
        <div class="pet-floating">
          <span class="chip-level">Lv.${pet.level}</span>
          <span class="chip-title">${esc(pet.title)}</span>
        </div>
        <div class="pet-ground"></div>
        ${renderPet(pet.species, { mood, level: pet.level })}
      </div>
      <div class="pet-body">
        <div class="pet-headline">
          <h2>${esc(pet.name)}</h2>
          <span class="pet-species">${speciesEmoji(pet.species)} ${esc(speciesName(pet.species))}</span>
        </div>
        ${meter('ความสุข', pet.happiness, 100, 'happiness')}
        ${meter('ความอิ่ม', pet.fullness, 100, 'fullness')}
        <div class="meter">
          <div class="meter-label">
            <span>เลเวล ${pet.level} → ${pet.level + 1}</span>
            <span>${pet.minutes} / ${pet.nextLevelMinutes} น.</span>
          </div>
          <div class="meter-track"><div class="meter-fill level" style="width:${pct(pet.progress * 100)}"></div></div>
        </div>
        <div class="pet-actions">
          <button class="btn btn-mint" data-action="feed">🍪 ให้ขนม (${pet.treats})</button>
          <button class="btn btn-ghost" data-action="pat">🤍 ลูบหัว</button>
        </div>
      </div>
    </div>

    <div class="stat-strip">
      <div class="stat"><div class="stat-icon">🍼</div><div class="stat-value">${today.bottles}</div><div class="stat-label">ขวดวันนี้</div></div>
      <div class="stat"><div class="stat-icon">🌙</div><div class="stat-value">${today.sessions}</div><div class="stat-label">รอบที่สำเร็จ</div></div>
      <div class="stat"><div class="stat-icon">🔥</div><div class="stat-value">${streak.best}</div><div class="stat-label">สถิติวันติด</div></div>
    </div>

    ${
      state.meta?.fullTimetable
        ? '<div class="test-banner">🧪 ตารางเรียนทดสอบ: นับเป็นคาบเรียนทุกเวลา วิชาวนตามคาบ</div>'
        : ''
    }
    ${
      state.meta?.testMode
        ? `<div class="test-banner">🧪 โหมดทดสอบเปิดอยู่${
            testSeconds() ? ` · รอบละ ${testSeconds()} วินาที` : ' · ใช้เวลาจริงของวิชา'
          } <button class="link-btn" data-action="test-menu">เปิดเมนูทดสอบ</button></div>`
        : ''
    }
    ${active}
    ${autoCard(auto, me)}
    ${
      screenState.autoAvailable()
        ? ''
        : `<div class="card"><div class="empty-state"><span class="emoji">📱</span>
            เก็บขวด XP ได้ผ่าน <strong>แอป FocusPet บน Android</strong> เท่านั้น<br/>
            เปิดแอปครั้งเดียว แล้วปิดหน้าจอระหว่างคาบเรียน ระบบนับให้เอง</div></div>`
    }

    <div class="section-head">
      <h2>ขวด XP แยกตามวิชา</h2>
      <span>${wallets.length} วิชา</span>
    </div>
    <div class="wallet-list">
      ${
        wallets.length
          ? wallets.map(walletCard).join('')
          : `<div class="card"><div class="empty-state"><span class="emoji">📚</span>ยังไม่มีวิชาในห้องนี้<br/>บอกครูให้เพิ่มวิชาก่อนนะ</div></div>`
      }
    </div>

    <div class="section-head"><h2>กิจกรรมล่าสุด</h2></div>
    <div class="card">
      ${
        recent.length
          ? recent.map(recentRow).join('')
          : `<div class="empty-state"><span class="emoji">🌙</span>ยังไม่เคยเก็บขวดเลย<br/>ปิดหน้าจอระหว่างคาบเรียน ระบบนับให้เอง</div>`
      }
    </div>`;

  actions = {};
  on('feed', () => feedPet());
  on('pat', () => patPet());
  on('test-menu', () => openTestSheet());
  on('auto-on', () => enableAutoMode());
  on('auto-battery', () => screenState.openBatterySettings());
  on('auto-notify', async () => {
    await screenState.requestNotificationPermission();
    render({ silent: true });
  });
  on('resume-focus', () => runWakeCheck());
  on('exchange', (el) => openExchange(wallets.find((w) => String(w.subjectId) === el.dataset.id)));
  on('rank', (el) => openRank(Number(el.dataset.id)));
  on('rename-pet', () => openRename(pet.name));
  on('logout', () => logout());
  on('nav', (el) => go(el.dataset.path));

  return { html, activeTab: '/home' };
}

function walletCard(w) {
  return `<div class="wallet">
    <div class="wallet-top">
      <div class="wallet-name">
        <h3>${esc(w.name)}</h3>
        <div class="teacher">${esc(teacherLabel(w.teacherName))}</div>
      </div>
      <div class="wallet-bottles">${bottleIcon(16)} ${w.bottles}<small>ขวด</small></div>
    </div>
    <div class="wallet-meta">
      <span>แลกได้ ${pointsText(w.pointsValue)} คะแนน</span>
      <span>${w.held ? `รอตรวจ ${w.held} ขวด` : `ขวดที่ใช้ได้ ${w.available}`}</span>
    </div>
    <div class="wallet-actions">
      <button class="btn btn-sm btn-mint" data-action="exchange" data-id="${w.subjectId}" ${w.available < w.minBottles ? 'disabled' : ''}>แลกเป็นคะแนน</button>
      <button class="btn btn-sm btn-ghost" data-action="rank" data-id="${w.subjectId}">ดูอันดับ</button>
    </div>
  </div>`;
}

function recentRow(r) {
  const map = {
    completed: ['+1 🍼', 'สำเร็จ'],
    failed: ['💥 ขวดแตก', 'หน้าจอตื่นก่อนเวลา'],
    cancelled: ['—', 'ยกเลิก'],
    expired: ['—', 'หมดอายุ'],
    running: ['⏳', 'กำลังนับ'],
  };
  const [right, label] = map[r.state] ?? ['—', r.state];
  return `<div class="row-item">
    <div class="row-main">
      <strong>${esc(r.subjectName)}</strong>
      <span class="muted">${relTime(r.startedAt)} · ${r.state === 'completed' ? humanDuration(r.minutes * 60) : esc(label)}${r.flagged ? ' · ⚠️' : ''}</span>
    </div>
    <div class="row-side">${right}</div>
  </div>`;
}

/* ----------------------------------------------------------------- bottles */

async function viewBottles() {
  const [me, redemptions] = await Promise.all([api.me(), api.myRedemptions()]);
  state.me = me;
  if (me.user.role !== 'student') return go('/staff');

  const html = `
    <div class="card">
      <div class="card-title"><h2>🍼 กระเป๋าขวด XP</h2><span class="sub">แยกตามวิชา</span></div>
      <p class="muted">ขวดของแต่ละวิชา<strong>ใช้แยกกัน</strong> — แลกคะแนนได้กับครูประจำวิชานั้นเท่านั้น
      ขวดจะถูกตัดเมื่อครูอนุมัติแล้ว</p>
    </div>
    <div class="wallet-list">${me.wallets.map(walletCard).join('') || '<div class="card"><div class="empty-state">ยังไม่มีวิชา</div></div>'}</div>

    <div class="section-head"><h2>คำขอแลกคะแนน</h2><span>${redemptions.items.filter((r) => r.status === 'pending').length} รอตรวจ</span></div>
    <div class="card">
      ${
        redemptions.items.length
          ? redemptions.items.map(redemptionRow).join('')
          : `<div class="empty-state"><span class="emoji">🧾</span>ยังไม่มีคำขอแลกคะแนน<br/>สะสมขวดให้ครบก่อนนะ</div>`
      }
    </div>`;

  actions = {};
  on('exchange', (el) => openExchange(me.wallets.find((w) => String(w.subjectId) === el.dataset.id)));
  on('rank', (el) => openRank(Number(el.dataset.id)));
  on('cancel-redeem', async (el) => {
    try {
      await api.cancelRedeem(el.dataset.id);
      toast('ยกเลิกคำขอแล้ว', 'ok');
      render();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  on('rename-pet', () => openRename(me.pet.name));
  on('logout', () => logout());
  on('nav', (el) => go(el.dataset.path));

  return { html, activeTab: '/bottles' };
}

function redemptionRow(r) {
  return `<div class="row-item">
    <div class="row-main">
      <strong>${esc(r.subjectName)} · ${r.bottles} ขวด</strong>
      <span class="muted">${thaiDay(r.createdAt)} ${thaiTime(r.createdAt)} · ${pointsText(r.points)} คะแนน${
        r.teacherNote ? ` · “${esc(r.teacherNote)}”` : ''
      }</span>
    </div>
    <div class="row-side">
      ${statusBadge(r.status)}
      ${r.status === 'pending' ? `<button class="btn btn-sm btn-ghost" style="margin-top:6px" data-action="cancel-redeem" data-id="${r.id}">ยกเลิก</button>` : ''}
    </div>
  </div>`;
}

/* --------------------------------------------------------------- timetable */

const TH_DAYS = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];
const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
};

/** เวลากลางวันนี้ตามเวลาไทย (ไม่ใช้เวลาเครื่อง เผื่อเครื่องตั้งโซนอื่น) */
function thaiNow() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Bangkok',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const get = (type) => parts.find((p) => p.type === type)?.value ?? '';
  const map = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const hour = Number(get('hour')) % 24;
  return { day: map[get('weekday')] ?? 0, minutes: hour * 60 + Number(get('minute')) };
}

/**
 * ตารางเรียนมาจากฐานข้อมูลตามห้องของผู้ใช้ (`GET /api/timetable`)
 * ถ้าเซิร์ฟเวอร์ตอบไม่ได้ (ออฟไลน์) จึงใช้ไฟล์ที่ติดมากับแอปเป็นตัวสำรอง
 * คืน null เมื่อห้องนี้ยังไม่มีตารางเรียน — หน้าจอจะขึ้นสถานะว่างให้
 */
async function loadTimetable() {
  if (state.timetableLoaded) return state.timetable;
  try {
    const res = await api.timetable();
    state.timetable = res?.timetable ?? null;
    state.timetableFallback = false;
    state.timetableLoaded = true;
    return state.timetable;
  } catch (err) {
    if (err instanceof ApiError && err.status && err.status !== 0) throw err;
  }
  const res = await fetch('/data/timetable.json').catch(() => null);
  if (!res?.ok) throw new Error('โหลดตารางเรียนไม่สำเร็จ · ตรวจการเชื่อมต่อเซิร์ฟเวอร์');
  state.timetable = await res.json();
  state.timetableFallback = true;
  state.timetableLoaded = true;
  return state.timetable;
}

async function viewTimetable() {
  const me = state.me ?? (await api.me());
  state.me = me;
  if (me.user.role !== 'student') return go('/staff');

  const tt = await loadTimetable();
  if (!tt) {
    const html = `<div class="card">
      <div class="empty-state">
        <span class="emoji">📅</span>
        ยังไม่มีตารางเรียนของห้อง ${esc(me.user.class?.name ?? 'นี้')}<br/>
        <span class="muted small">บอกครูหรือผู้ดูแลระบบให้ใส่ตารางเรียนของห้องนะ</span>
      </div>
    </div>`;
    actions = {};
    on('rename-pet', () => openRename(me.pet.name));
    on('logout', () => logout());
    on('nav', (el) => go(el.dataset.path));
    return { html, activeTab: '/timetable' };
  }
  const now = thaiNow();
  // วันนี้มีในตารางไหม (ตารางทดสอบมีครบ 7 วัน) — ไม่มีค่อยเปิดวันแรกของตาราง
  const hasToday = tt.days.some((d) => d.day === now.day);
  const day = state.timetableDay ?? (hasToday ? now.day : tt.days[0]?.day ?? 1);
  state.timetableDay = day;

  const today = tt.days.find((d) => d.day === day) ?? tt.days[0];
  const periodOf = (no) => tt.periods.find((p) => p.no === no);

  const currentNo = (() => {
    if (day !== now.day) return null;
    const hit = tt.periods.find((p) => now.minutes >= toMinutes(p.start) && now.minutes < toMinutes(p.end));
    return hit?.no ?? null;
  })();

  const rows = tt.periods
    .map((p) => {
      const slot = today.slots[String(p.no)];
      if (!slot && !p.break) return '';
      const isNow = p.no === currentNo;
      const detail = [slot?.detail, slot?.room ? `ห้อง ${slot.room}` : ''].filter(Boolean).join(' · ');
      return `<div class="tt-row${isNow ? ' now' : ''}${!slot ? ' tt-break' : ''}">
        <div class="tt-when">
          <span class="tt-no">${isNow ? 'ตอนนี้' : `คาบ ${p.no}`}</span>
          <span class="tt-time">${esc(p.label)}</span>
        </div>
        <div class="tt-what">
          <strong>${esc(slot ? slot.code : 'พักกลางวัน')}</strong>
          ${detail ? `<span>${esc(detail)}</span>` : ''}
        </div>
      </div>`;
    })
    .join('');

  const next = tt.periods.find((p) => today.slots[String(p.no)] && toMinutes(p.start) > now.minutes);

  const html = `
    <div class="card tt-head">
      <h2>${esc(tt.klass || me.user.class?.name || 'ตารางเรียน')}</h2>
      <p class="muted">${esc(tt.school ?? '')}${
        [tt.room, tt.term].filter(Boolean).length ? `<br/>${[tt.room, tt.term].filter(Boolean).map(esc).join(' · ')}` : ''
      }</p>
      <p class="muted small">${
        day === now.day && currentNo
          ? `กำลังเรียน ${TH_DAYS[day]} คาบ ${currentNo} — ${esc(periodOf(currentNo).label)}`
          : day === now.day && next
            ? `คาบถัดไป ${esc(next.label)} · ${esc(today.slots[String(next.no)].code)}`
            : `ตารางวัน${esc(today.name)}`
      }</p>
    </div>

    <div class="seg-tabs">
      ${tt.days
        .map(
          (d) => `<button data-action="tt-day" data-day="${d.day}" class="${d.day === day ? 'active' : ''}">${
            d.day === now.day ? 'วันนี้' : esc(d.short)
          }</button>`,
        )
        .join('')}
    </div>

    <div class="card tt-list">
      ${rows || `<div class="empty-state"><span class="emoji">🎈</span>วันนี้ไม่มีคาบเรียน</div>`}
      ${(() => {
        const lunch = tt.periods.find((p) => p.break) ?? tt.periods.find((p) => p.no === tt.breakPeriod);
        const note = lunch
          ? `คาบ ${lunch.no} (${esc(lunch.label)}) พักกลางวัน — ปิดจอช่วงนี้ยังเก็บขวดได้ตามปกติ`
          : 'ปิดจอในคาบเรียน ขวดจะเข้าวิชาของคาบนั้นให้เอง';
        return `<p class="tt-foot">${note}${state.timetableFallback ? ' · (ตารางสำรองในเครื่อง — ต่อเซิร์ฟเวอร์เพื่อดูตารางห้องตัวเอง)' : ''}</p>`;
      })()}
    </div>`;

  actions = {};
  on('tt-day', (el) => {
    state.timetableDay = Number(el.dataset.day);
    render();
  });
  on('rename-pet', () => openRename(me.pet.name));
  on('logout', () => logout());
  on('nav', (el) => go(el.dataset.path));

  return { html, activeTab: '/timetable' };
}

/* -------------------------------------------------------------------- rank */

async function viewRank() {
  const me = await api.me();
  state.me = me;
  if (me.user.role !== 'student') return go('/staff');
  if (!me.wallets.length) {
    return {
      html: `<div class="card"><div class="empty-state"><span class="emoji">🏆</span>ยังไม่มีวิชาให้จัดอันดับ</div></div>`,
      activeTab: '/rank',
    };
  }
  const subjectId =
    me.wallets.find((w) => w.subjectId === state.rankSubject)?.subjectId ?? me.wallets[0].subjectId;
  state.rankSubject = subjectId;
  const board = await api.leaderboard(subjectId);
  const selected = me.wallets.find((w) => w.subjectId === subjectId);

  const html = `
    <div class="seg-tabs">
      ${me.wallets
        .map(
          (w) => `<button data-action="rank-tab" data-id="${w.subjectId}" class="${w.subjectId === subjectId ? 'active' : ''}">${esc(w.name)}</button>`,
        )
        .join('')}
    </div>
    <div class="card">
      <div class="card-title">
        <h2>🏆 อันดับ ${esc(board.subject.name)}</h2>
        <span class="sub">นับจากขวดที่เก็บได้ทั้งหมด</span>
      </div>
      ${
        board.rows.length
          ? board.rows
              .map(
                (r) => `<div class="row-item">
                  <div style="width:26px;text-align:center;font-family:var(--font-display);font-weight:700;font-size:${
                    r.rank <= 3 ? 18 : 13
                  }px">${r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : r.rank}</div>
                  <div class="row-main"><strong>${esc(r.displayName)}${r.userId === me.user.id ? ' (ฉัน)' : ''}</strong>
                    <span class="muted">${speciesEmoji(r.species)} Lv.${r.level}${r.petName ? ` · ${esc(r.petName)}` : ''}</span></div>
                  <div class="row-side">${bottleIcon(13)} ${r.bottles}</div>
                </div>`,
              )
              .join('')
          : `<div class="empty-state"><span class="emoji">🌱</span>ยังไม่มีใครเก็บขวดในวิชานี้<br/>เป็นคนแรกเลย!</div>`
      }
    </div>
    <div class="card" style="margin-top:14px">
      <div class="kv"><span>อันดับของฉัน</span><span>${board.me ? `#${board.me}` : '—'}</span></div>
      <div class="kv"><span>ขวดที่ฉันมี</span><span>${selected?.bottles ?? 0} ขวด</span></div>
      <div class="kv"><span>แลกคะแนนได้</span><span>${pointsText(selected?.pointsValue ?? 0)} คะแนน</span></div>
    </div>`;

  actions = {};
  on('rank-tab', (el) => {
    state.rankSubject = Number(el.dataset.id);
    render();
  });
  on('rename-pet', () => openRename(me.pet.name));
  on('logout', () => logout());
  on('nav', (el) => go(el.dataset.path));

  return { html, activeTab: '/rank' };
}

/* -------------------------------------------------------------- focus flow */

function showSleepScreen(session, { resume = false } = {}) {
  const requiredMs = session.requiredSeconds * 1000;
  const pet = state.me?.pet ?? { species: 'cat', level: 1 };
  // แอป Android: ให้ระบบเป็นคนนับ "จอดับ" และบอกว่าโดนสลับแอปหรือไม่
  const nativeMode = screenState.available();
  let nativeInfo = null;
  let beatTimer = null;
  // เวลาที่ "หน้าจอยังตื่นอยู่" ครั้งล่าสุด (ฝั่งเครื่อง) — ใช้เป็นจุดเริ่มนับการหลับ
  // จะไม่เพี้ยนแม้เบราว์เซอร์จะส่ง event ตอนจอดับช้า/ไม่ส่งเลย
  let lastAwakeAt = Date.now();
  let finishing = false;
  let closed = false;

  const el = mountOverlay(
    `<div class="sleep-screen">
      <div class="sleep-stars"></div>
      <div class="sleep-moon"></div>
      <div class="sleep-body">
        <span class="sleep-eyebrow">โหมดหลับ</span>
        <span class="sleep-subject">${esc(session.subjectName)}</span>
        <div class="sleep-timer" data-timer>${mmss(session.requiredSeconds)}</div>
        <div class="sleep-state" data-state>กดปุ่มปิดหน้าจอ แล้ววางโทรศัพท์ไว้ ${Math.round(
          session.requiredSeconds / 60,
        )} นาที</div>
        <span class="sleep-awake" data-awake>📱 หน้าจอยังตื่น — ยังไม่เริ่มนับ</span>
        ${renderPet(pet.species, { mood: 'ok', level: pet.level, className: 'pet-svg sleep-pet' })}
      </div>
      <div class="sleep-actions">
        <button class="btn btn-primary" data-action="lock-hint">ปิดหน้าจอเลย</button>
        ${state.meta?.testMode ? '<button class="btn btn-mint" data-action="test-finish">🧪 จบรอบนี้ทันที</button>' : ''}
        <button class="btn" data-action="cancel-sleep">ยกเลิกและเริ่มใหม่</button>
      </div>
      <p class="sleep-hint">${nativeMode
        ? 'ห้ามสลับไปแอปอื่นหรือปลดล็อกก่อนครบเวลา · ระบบจะตรวจจากสถานะจอจริง'
        : 'อย่าลืมปิดเสียงแจ้งเตือน · ถ้าเปิดจอขึ้นมาก่อนครบเวลา ขวดจะแตก'}</p>
    </div>`,
    'sleep-root',
  );

  const timers = [];

  const cleanup = () => {
    closed = true;
    timers.forEach(clearInterval);
    document.removeEventListener('visibilitychange', onVisibility);
    el.remove();
    state.homeState = { ...(state.homeState ?? {}), session: null };
    if (nativeMode) screenState.stop();
  };

  const beat = async () => {
    if (document.visibilityState !== 'visible' || finishing) return;
    try {
      await api.beat({ sessionId: session.id, phase: 'visible' });
      lastAwakeAt = Date.now();
    } catch {
      /* ปล่อยผ่าน — รอบถัดไปลองใหม่ */
    }
  };

  const onVisibility = () => {
    if (closed) return;
    if (document.visibilityState === 'hidden') {
      if (beatTimer) clearInterval(beatTimer);
      beatTimer = null;
      beacon('/api/focus/beat', { sessionId: session.id, phase: 'hidden' });
    } else {
      finish();
    }
  };

  const finish = async () => {
    if (finishing || closed) return;
    finishing = true;

    // ตัวเลขจากระบบคือค่าที่ตรงที่สุด: นับตั้งแต่ ACTION_SCREEN_OFF ถึงตอนจอตื่น
    if (nativeMode) nativeInfo = (await screenState.get()) ?? nativeInfo;
    const nativeMs = Number.isFinite(nativeInfo?.darkMs) ? Math.round(nativeInfo.darkMs) : null;
    const clientFault = nativeInfo?.interrupted ? nativeInfo.reason ?? 'app_switch' : null;

    const clientHiddenAt = lastAwakeAt;
    const hiddenMs = nativeMs ?? Math.max(0, Date.now() - lastAwakeAt);
    const stateEl = el.querySelector('[data-state]');
    const awakeEl = el.querySelector('[data-awake]');
    if (stateEl) stateEl.textContent = 'กำลังตรวจสอบผล…';
    if (awakeEl) {
      awakeEl.textContent = '☀️ หน้าจอกลับมาแล้ว';
      awakeEl.classList.remove('asleep');
    }

    // สำคัญ: บอกเซิร์ฟเวอร์ว่า "หน้าจอตื่นตอนนี้" ก่อนตัดสินผล เพื่อไม่ให้เวลาที่แอบเปิดจอถูกนับ
    // (beacon ไว้กันกรณีถูกล็อกจอกลับทันที + fetch เพื่อให้รู้ว่าเซิร์ฟเวอร์ได้รับจริง)
    beacon('/api/focus/wake', { sessionId: session.id });
    try {
      await api.wake(session.id);
    } catch (err) {
      if (!(err instanceof ApiError) || err.status === 0 || err.status >= 500) {
        finishing = false;
        if (stateEl) stateEl.textContent = 'เชื่อมต่อไม่สำเร็จ ยังไม่ตัดสินผลนะ';
        addRetry();
        return;
      }
    }

    try {
      const res = await api.completeFocus({
        sessionId: session.id,
        hiddenMs,
        clientHiddenAt,
        ...(nativeMs != null ? { nativeMs } : {}),
        ...(nativeMode ? { platform: 'android' } : {}),
        ...(clientFault ? { clientFault } : {}),
      });
      if (closed) return;
      cleanup();
      if (res.ok) {
        vibrate([20, 60, 20, 60, 40]);
        await showReward(res, session);
      } else {
        showBrokenBottle(res, session);
      }
    } catch (err) {
      finishing = false;
      if (stateEl) stateEl.textContent = err.message;
      addRetry();
    }
  };

  const addRetry = () => {
    const awakeEl = el.querySelector('[data-awake]');
    if (awakeEl && !awakeEl.classList.contains('asleep')) {
      awakeEl.textContent = 'แตะ "ตรวจสอบอีกครั้ง"';
      awakeEl.classList.add('asleep');
    }
    const actionsEl = el.querySelector('.sleep-actions');
    if (actionsEl && !actionsEl.querySelector('[data-retry]')) {
      const retry = document.createElement('button');
      retry.className = 'btn';
      retry.dataset.retry = '1';
      retry.textContent = 'ตรวจสอบอีกครั้ง';
      retry.addEventListener('click', () => {
        retry.remove();
        finish();
      });
      actionsEl.prepend(retry);
    }
  };

  document.addEventListener('visibilitychange', onVisibility);
  timers.push(setInterval(beat, 8_000));
  beat();

  if (nativeMode) {
    screenState.start({ sessionId: session.id, requiredSeconds: session.requiredSeconds }).then((s) => {
      if (s) nativeInfo = s;
    });
    // WebView อาจไม่ยิง visibilitychange ตอนจอดับ → ถามสถานะจริงเป็นระยะ
    timers.push(
      setInterval(async () => {
        if (finishing || closed) return;
        const s = await screenState.get();
        if (!s) return;
        nativeInfo = s;
        if (s.interrupted || (!s.screenOff && s.darkMs > 0)) finish();
      }, 2_000),
    );
    if (resume) setTimeout(finish, 150);
  }
  timers.push(
    setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      const awake = el.querySelector('[data-awake]');
      if (awake && !awake.classList.contains('asleep')) {
        const t = el.querySelector('[data-timer]');
        if (t) t.textContent = mmss(session.requiredSeconds);
      }
    }, 1000),
  );

  el.querySelector('[data-action="lock-hint"]').addEventListener('click', () => {
    toast('กดปุ่มเพาเวอร์ 1 ครั้งเพื่อปิดจอ แล้ววางโทรศัพท์ลง', 'info', 4200);
    vibrate(25);
  });
  // โหมดทดสอบ: จบรอบทันทีโดยไม่ต้องรอครบเวลา (ปุ่มนี้มีเฉพาะเมื่อเซิร์ฟเวอร์เปิด TEST_MODE)
  el.querySelector('[data-action="test-finish"]')?.addEventListener('click', async () => {
    if (finishing) return;
    finishing = true;
    try {
      const res = await api.testFinish();
      cleanup();
      await showReward(res, session);
    } catch (err) {
      finishing = false;
      toast(err.message, 'error');
    }
  });
  el.querySelector('[data-action="cancel-sleep"]').addEventListener('click', async () => {
    cleanup();
    try {
      await api.cancelFocus(session.id, 'manual');
    } catch {
      /* ignore */
    }
    toast('ยกเลิกเซสชันแล้ว เริ่มใหม่ได้เลย', 'info');
    render();
  });
}

async function showReward(res, session) {
  const { reward, pet, streak, today } = res;
  const subj = session.subjectName;
  celebrate({
    title: 'ได้ขวด XP แล้ว!',
    message: `ปิดจอได้ ${humanDuration(reward.minutesFocused * 60)} เต็ม ๆ ${subj}ได้รับ ${reward.bottles} ขวด`,
    pills: [
      { text: `+${reward.bottles} ขวด ${subj}`, tone: 'lemon' },
      { text: `+${reward.treats} ขนม`, tone: 'mint' },
      streak?.current ? { text: `🔥 ${streak.current} วันติด`, tone: 'coral' } : null,
      { text: `${pet?.name ?? 'สัตว์เลี้ยง'} Lv.${pet?.level ?? 1}`, tone: 'lilac' },
    ].filter(Boolean),
    onClose: () => {
      state.me = { ...(state.me ?? {}), pet, streak };
      state.homeState = { ...(state.homeState ?? {}), session: null };
      render();
    },
  });
  void today;
}

function showBrokenBottle(res, session) {
  const required = res.requiredSeconds ?? session.requiredSeconds;
  const remaining = res.remainingSeconds ?? Math.max(0, required - (res.gapSeconds ?? 0));
  mountOverlay(
    `<div class="celebrate">
      <div class="celebrate-inner">
        <div class="bottle-big">💥</div>
        <h2>ขวดแตก!</h2>
        <p>${esc(res.message ?? 'หน้าจอตื่นก่อนครบเวลา')}</p>
        <div class="reward-pills">
          <span class="pill coral">นับได้ ${humanDuration(res.gapSeconds ?? 0)}</span>
          <span class="pill">ต้องครบ ${humanDuration(required)}</span>
          <span class="pill lemon">ขาดอีก ${mmss(remaining)}</span>
        </div>
        <div class="spacer"></div>
        <button class="btn btn-primary btn-block" data-close>ลองอีกครั้ง</button>
      </div>
    </div>`,
    'celebrate-root',
  );
  const root = document.querySelector('.celebrate-root');
  root.querySelector('[data-close]').addEventListener('click', () => {
    root.remove();
    render();
  });
  vibrate([40, 80, 40]);
}

async function runWakeCheck() {
  try {
    const active = await api.activeFocus();
    if (!active.session) {
      state.homeState = { ...(state.homeState ?? {}), session: null };
      toast('ไม่มีเซสชันค้างแล้ว', 'info');
      render();
      return;
    }
    const wallet = state.me?.wallets?.find((w) => w.subjectId === active.session.subjectId);
    showSleepScreen({ ...active.session, subjectName: wallet?.name ?? 'วิชา' });
  } catch (err) {
    toast(err.message, 'error');
  }
}

/* --------------------------------------------------------------- pet actions */

async function feedPet() {
  try {
    const res = await api.feed();
    state.me = { ...(state.me ?? {}), pet: res.pet };
    toast(`${res.pet.name} อิ่มแล้ว! 🍪`, 'ok');
    vibrate(15);
    render({ silent: true });
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function patPet() {
  try {
    const res = await api.pat();
    state.me = { ...(state.me ?? {}), pet: res.pet };
    toast(`${res.pet.name} มีความสุขขึ้น 🥰`, 'ok', 1800);
    vibrate([8, 30]);
    render({ silent: true });
  } catch (err) {
    toast(err.message, 'error');
  }
}

function openRename(current) {
  openSheet({
    title: 'เปลี่ยนชื่อสัตว์เลี้ยง',
    sub: 'ตั้งชื่อน่ารัก ๆ ให้เขาได้เลย',
    body: `
      <div class="field"><label>ชื่อใหม่</label>
        <input data-name maxlength="20" value="${esc(current)}" /></div>
      <button class="btn btn-primary btn-block" data-action="save-name">บันทึก</button>`,
    onMount(bodyEl, close) {
      bodyEl.querySelector('[data-action="save-name"]').addEventListener('click', async () => {
        const name = bodyEl.querySelector('[data-name]').value.trim();
        if (!name) return toast('ใส่ชื่อก่อนนะ', 'error');
        try {
          await api.renamePet(name);
          close();
          toast('เปลี่ยนชื่อแล้ว', 'ok');
          render();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    },
  });
}

/* ----------------------------------------------------------------- exchange */

function openExchange(w) {
  if (!w) return;
  const max = Math.min(w.available, 99);
  if (max < w.minBottles) {
    return toast(`วิชานี้ต้องมีอย่างน้อย ${w.minBottles} ขวดขึ้นไป`, 'error');
  }
  const start = Math.max(w.minBottles, Math.min(max, Math.floor(max / 2) || max));
  openSheet({
    title: `แลกคะแนน · ${w.name}`,
    sub: `มี ${w.available} ขวดที่ใช้ได้ · 1 ขวด = ${pointsText(w.pointsPerBottle)} คะแนน`,
    body: `
      <div class="range-row">
        <input type="range" min="${w.minBottles}" max="${max}" step="1" value="${start}" data-range="bottles" />
        <div style="text-align:right;min-width:76px">
          <div class="big-number" data-bottles>${start}</div>
          <div class="muted">ขวด</div>
        </div>
      </div>
      <div class="divider"></div>
      <div class="kv"><span>คะแนนที่จะได้</span><span data-points>${pointsText(start * w.pointsPerBottle)}</span></div>
      <div class="kv"><span>คงเหลือหลังแลก</span><span data-left>${w.available - start} ขวด</span></div>
      <div class="field" style="margin-top:12px">
        <label>หมายเหตุถึงครู (ไม่บังคับ)</label>
        <input data-note maxlength="200" placeholder="เช่น ขอแลกเก็บไว้ก่อนนะคะ" />
      </div>
      <button class="btn btn-primary btn-block" data-action="confirm-exchange">ส่งคำขอให้ครูตรวจ</button>
      <p class="muted center" style="margin-top:8px">ครูจะต้องอนุมัติก่อน คะแนนจึงจะถูกบันทึก</p>`,
    onMount(bodyEl, close) {
      const range = bodyEl.querySelector('[data-range="bottles"]');
      const outBottles = bodyEl.querySelector('[data-bottles]');
      const outPoints = bodyEl.querySelector('[data-points]');
      const outLeft = bodyEl.querySelector('[data-left]');
      const sync = () => {
        const n = Number(range.value);
        outBottles.textContent = n;
        outPoints.textContent = pointsText(n * w.pointsPerBottle);
        outLeft.textContent = `${w.available - n} ขวด`;
      };
      range.addEventListener('input', sync);
      sync();
      bodyEl.querySelector('[data-action="confirm-exchange"]').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          const res = await api.requestRedeem({
            subjectId: w.subjectId,
            bottles: Number(range.value),
            note: bodyEl.querySelector('[data-note]').value.trim() || undefined,
          });
          close();
          toast(`ส่งคำขอแลก ${res.bottles} ขวด (${pointsText(res.points)} คะแนน) แล้ว`, 'ok');
          render();
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
        }
      });
    },
  });
}

function openRank(subjectId) {
  closeSheet();
  state.rankSubject = subjectId;
  go('/rank');
}

/* ------------------------------------------------------------------- staff */

async function viewStaff() {
  const [me, overview] = await Promise.all([api.me(), api.staffOverview()]);
  state.me = me;
  state.pendingBadge = overview.pendingTotal;

  const html = `
    <div class="card">
      <div class="card-title"><h2>ภาพรวมห้องเรียน</h2><span class="sub">${overview.subjects.length} วิชา</span></div>
      <div class="stat-strip" style="margin-top:4px">
        <div class="stat"><div class="stat-icon">📥</div><div class="stat-value">${overview.pendingTotal}</div><div class="stat-label">รออนุมัติ</div></div>
        <div class="stat"><div class="stat-icon">🍼</div><div class="stat-value">${overview.subjects.reduce((a, s) => a + s.bottlesOut, 0)}</div><div class="stat-label">ขวดที่แจก</div></div>
        <div class="stat"><div class="stat-icon">👥</div><div class="stat-value">${overview.subjects.reduce((a, s) => Math.max(a, s.students), 0)}</div><div class="stat-label">นักเรียน/ห้อง</div></div>
      </div>
    </div>
    <div class="section-head"><h2>วิชาที่ดูแล</h2><span>แตะเพื่อดูรายละเอียด</span></div>
    <button class="btn btn-lilac btn-block" data-action="add-subject" style="margin-bottom:12px">＋ เพิ่มวิชาที่ฉันสอน</button>
    <div class="stack">
      ${overview.subjects
        .map(
          (s) => `<button class="pick" data-action="open-subject" data-id="${s.id}">
            <span class="pick-emoji">📘</span>
            <span class="pick-main"><strong>${esc(s.name)}</strong>
              <span>${esc(s.className)} · ${esc(teacherLabel(s.teacherName))} · ${s.students} คน</span></span>
            <span class="pick-side">${s.pending ? `<span class="badge pending">${s.pending} รอ</span>` : `${s.bottlesOut} 🍼`}</span>
          </button>`,
        )
        .join('') || '<div class="card"><div class="empty-state">ยังไม่มีวิชาที่คุณดูแล<br/>กด “เพิ่มวิชาที่ฉันสอน” แล้วเลือกชั้น ห้อง และวิชา</div></div>'}
    </div>`;

  actions = {};
  on('open-subject', (el) => openSubjectSheet(Number(el.dataset.id)));
  on('add-subject', () => openAddSubjectSheet());
  on('logout', () => logout());
  on('nav', (el) => go(el.dataset.path));

  return { html, activeTab: '/staff' };
}

async function viewQueue() {
  const [me, overview, queue] = await Promise.all([api.me(), api.staffOverview(), api.staffRedemptions('pending')]);
  state.me = me;
  state.pendingBadge = overview.pendingTotal;

  const html = `
    <div class="section-head"><h2>คิวรออนุมัติ</h2><span>${queue.items.length} รายการ</span></div>
    <div class="card">
      ${
        queue.items.length
          ? queue.items
              .map(
                (r) => `<div class="row-item" style="align-items:flex-start">
                  <div class="row-main">
                    <strong>${esc(r.studentName)} · ${esc(r.subjectName)}</strong>
                    <span class="muted">${r.bottles} ขวด → ${pointsText(r.points)} คะแนน · ${relTime(r.createdAt)}</span>
                    ${r.studentNote ? `<div class="muted" style="margin-top:4px">“${esc(r.studentNote)}”</div>` : ''}
                    <div class="inline-actions" style="margin-top:8px">
                      <button class="btn btn-sm btn-mint" data-action="approve" data-id="${r.id}">อนุมัติ</button>
                      <button class="btn btn-sm btn-danger" data-action="reject" data-id="${r.id}">ไม่อนุมัติ</button>
                    </div>
                  </div>
                </div>`,
              )
              .join('')
          : `<div class="empty-state"><span class="emoji">☕</span>ไม่มีคำขอค้างอยู่<br/>ว่างแล้ว พักได้!</div>`
      }
    </div>`;

  actions = {};
  on('approve', (el) => decideRedemption(el.dataset.id, 'approve'));
  on('reject', (el) => decideRedemption(el.dataset.id, 'reject'));
  on('logout', () => logout());
  on('nav', (el) => go(el.dataset.path));

  return { html, activeTab: '/queue' };
}

async function decideRedemption(id, action) {
  openSheet({
    title: action === 'approve' ? 'อนุมัติการแลกคะแนน' : 'ไม่อนุมัติคำขอนี้',
    sub: action === 'approve' ? 'คะแนนจะถูกบันทึกให้ทันที' : 'ขวดจะถูกคืนให้นักเรียน',
    body: `
      <div class="field"><label>หมายเหตุ (ไม่บังคับ)</label>
        <input data-note maxlength="200" placeholder="${
          action === 'approve' ? 'เช่น บันทึกในสมุดแล้ว' : 'เช่น ยังไม่ครบตามที่ตกลง'
        }" /></div>
      <div class="inline-actions">
        <button class="btn ${action === 'approve' ? 'btn-mint' : 'btn-danger'}" data-action="confirm" style="flex:1">
          ${action === 'approve' ? 'ยืนยันอนุมัติ' : 'ยืนยันไม่อนุมัติ'}
        </button>
      </div>`,
    onMount(bodyEl, close) {
      bodyEl.querySelector('[data-action="confirm"]').addEventListener('click', async (e) => {
        // เก็บปุ่มไว้ก่อน await — หลัง await แล้ว e.currentTarget เป็น null
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          await api.decide(id, action, bodyEl.querySelector('[data-note]').value.trim() || undefined);
          close();
          toast(action === 'approve' ? 'อนุมัติแล้ว ✅' : 'ปฏิเสธคำขอแล้ว', 'ok');
          render();
        } catch (err) {
          toast(err.message, 'error');
          // คำขออาจถูกยกเลิก/ตัดสินไปแล้ว — ปิดหน้าต่างแล้วโหลดคิวใหม่
          close();
          render();
        }
      });
    },
  });
}

/** ครูเพิ่มวิชาที่ตัวเองสอน: ชั้น + ห้อง + ชื่อวิชา (ห้องที่ยังไม่มีจะถูกสร้างให้) */
function openAddSubjectSheet() {
  const suggestions = ['ภาษาไทย', 'คณิตศาสตร์', 'วิทยาศาสตร์', 'ภาษาอังกฤษ', 'สังคมศึกษา', 'สุขศึกษาและพลศึกษา', 'ศิลปะ', 'การงานอาชีพ'];
  openSheet({
    title: 'เพิ่มวิชาที่ฉันสอน',
    sub: 'ถ้าห้องนี้มีวิชาชื่อเดียวกันที่ยังไม่มีครูดูแล ระบบจะโอนมาให้คุณ',
    body: `
      <form id="add-subject-form" class="stack">
        <div class="field-row">
          <div class="field">
            <label for="as-grade">ชั้น</label>
            <select id="as-grade" required>
              <option value="" disabled selected>เลือกชั้น</option>
              ${[1, 2, 3, 4, 5, 6].map((g) => `<option value="${g}">ม.${g}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="as-room">ห้องที่</label>
            <input id="as-room" type="number" inputmode="numeric" min="1" max="99" required placeholder="เช่น 13" />
          </div>
        </div>
        <div class="field">
          <label for="as-name">ชื่อวิชา</label>
          <input id="as-name" list="as-names" maxlength="60" required placeholder="เช่น คณิตศาสตร์" />
          <datalist id="as-names">${suggestions.map((n) => `<option value="${esc(n)}"></option>`).join('')}</datalist>
        </div>
        <button class="btn btn-primary btn-block" type="submit">เพิ่มวิชา</button>
      </form>`,
    onMount: (body, close) => {
      const form = body.querySelector('#add-subject-form');
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = form.querySelector('button[type=submit]');
        btn.disabled = true;
        try {
          const res = await api.staffAddSubject({
            grade: Number(form.querySelector('#as-grade').value),
            room: Number(form.querySelector('#as-room').value),
            name: form.querySelector('#as-name').value.trim(),
          });
          close();
          toast(res.created ? `เพิ่มวิชาให้ ${res.className} แล้ว` : `รับดูแลวิชานี้ของ ${res.className} แล้ว`, 'ok');
          render();
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
        }
      });
    },
  });
}

/** ครูรีเซ็ตรหัสผ่านให้นักเรียน แล้วโชว์รหัสชั่วคราวให้บอกเจ้าตัว */
async function resetStudentPassword(studentId, name) {
  if (!window.confirm(`รีเซ็ตรหัสผ่านของ ${name}?\nรหัสเดิมจะใช้ไม่ได้ทันที`)) return;
  try {
    const res = await api.staffResetPassword(studentId);
    openSheet({
      title: 'รหัสผ่านชั่วคราว',
      sub: `${res.displayName} (${res.username})`,
      body: `<p>บอกรหัสนี้กับนักเรียนโดยตรง ระบบจะให้ตั้งรหัสใหม่ทันทีที่เข้าสู่ระบบ</p>
        <p class="temp-password"><code>${esc(res.temporaryPassword)}</code></p>
        <p class="muted small">เครื่องที่เคยล็อกอินไว้ถูกออกจากระบบหมดแล้ว</p>`,
    });
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function openSubjectSheet(subjectId) {
  const overview = await api.staffOverview().catch(() => null);
  const subject = overview?.subjects.find((s) => s.id === subjectId);
  if (!subject) return toast('ไม่พบวิชานี้', 'error');

  let tab = 'students';
  const sheet = openSheet({
    title: subject.name,
    sub: `${subject.className} · ${teacherLabel(subject.teacherName)} · 1 ขวด = ${pointsText(subject.pointsPerBottle)} คะแนน`,
    body: '<div class="empty-state">กำลังโหลด…</div>',
  });

  const renderTab = async () => {
    const body = document.querySelector('.sheet-body');
    if (!body) return;
    body.innerHTML = `
      <div class="seg-tabs">
        <button data-tab="students" class="${tab === 'students' ? 'active' : ''}">นักเรียน</button>
        <button data-tab="queue" class="${tab === 'queue' ? 'active' : ''}">รออนุมัติ ${subject.pending || ''}</button>
        <button data-tab="sessions" class="${tab === 'sessions' ? 'active' : ''}">ประวัติ</button>
        <button data-tab="settings" class="${tab === 'settings' ? 'active' : ''}">ตั้งค่า</button>
      </div>
      <div data-panel class="stack"><div class="empty-state">กำลังโหลด…</div></div>`;
    body.querySelectorAll('[data-tab]').forEach((b) =>
      b.addEventListener('click', () => {
        tab = b.dataset.tab;
        renderTab();
      }),
    );
    const panel = body.querySelector('[data-panel]');

    try {
      if (tab === 'students') {
        const data = await api.staffStudents(subjectId);
        panel.innerHTML = `
          <div class="stat-strip">
            <div class="stat"><div class="stat-value">${data.totals.students}</div><div class="stat-label">นักเรียน</div></div>
            <div class="stat"><div class="stat-value">${data.totals.bottles}</div><div class="stat-label">ขวดรวม</div></div>
            <div class="stat"><div class="stat-value">${data.totals.focusMinutes}</div><div class="stat-label">นาทีโฟกัส</div></div>
          </div>
          <div class="mini-chart-wrap">
            <div class="mini-chart">
              ${data.weekly
                .map((d) => {
                  const max = Math.max(1, ...data.weekly.map((x) => x.bottles));
                  return `<div class="bar" style="height:${Math.max(4, (d.bottles / max) * 100)}%"><span>${d.day.slice(5)}</span></div>`;
                })
                .join('')}
            </div>
          </div>
          ${data.students
            .map(
              (s) => `<div class="row-item">
                <div class="row-main"><strong>${esc(s.displayName)}</strong>
                  <span class="muted">${speciesEmoji(s.species)} ${esc(s.petName ?? '')} · Lv.${s.level} · ${s.focusMinutes} นาที · ${s.sessions} รอบ${
                    s.flagged ? ' · ⚠️ ต้องตรวจ' : ''
                  }</span></div>
                <div class="row-side">${s.bottles} 🍼<br/><span class="muted">${pointsText(s.pointsGranted)} คะแนน</span>
                  <br/><button class="link-btn small" data-reset="${s.id}" data-name="${esc(s.displayName)}">รีเซ็ตรหัส</button></div>
              </div>`,
            )
            .join('') || '<div class="empty-state">ยังไม่มีนักเรียนในห้องนี้</div>'}`;
        panel.querySelectorAll('[data-reset]').forEach((b) =>
          b.addEventListener('click', () => resetStudentPassword(Number(b.dataset.reset), b.dataset.name)),
        );
      } else if (tab === 'queue') {
        const data = await api.staffRedemptions('pending');
        const rows = data.items.filter((r) => r.subjectId === subjectId);
        panel.innerHTML =
          rows
            .map(
              (r) => `<div class="row-item" style="align-items:flex-start">
                <div class="row-main"><strong>${esc(r.studentName)}</strong>
                  <span class="muted">${r.bottles} ขวด → ${pointsText(r.points)} คะแนน · ${relTime(r.createdAt)}</span>
                  ${r.studentNote ? `<div class="muted">“${esc(r.studentNote)}”</div>` : ''}
                  <div class="inline-actions" style="margin-top:8px">
                    <button class="btn btn-sm btn-mint" data-action="approve" data-id="${r.id}">อนุมัติ</button>
                    <button class="btn btn-sm btn-danger" data-action="reject" data-id="${r.id}">ไม่อนุมัติ</button>
                  </div></div>
              </div>`,
            )
            .join('') || '<div class="empty-state">ไม่มีคำขอค้างในวิชานี้</div>';
        panel.querySelectorAll('[data-action]').forEach((b) =>
          b.addEventListener('click', async () => {
            b.disabled = true;
            try {
              await api.decide(b.dataset.id, b.dataset.action === 'approve' ? 'approve' : 'reject');
              toast('บันทึกแล้ว', 'ok');
              renderTab();
              render();
            } catch (err) {
              toast(err.message, 'error');
              b.disabled = false;
            }
          }),
        );
      } else if (tab === 'sessions') {
        const data = await api.staffSessions(subjectId, false);
        panel.innerHTML =
          data.items
            .map(
              (s) => `<div class="row-item">
                <div class="row-main"><strong>${esc(s.studentName)}</strong>
                  <span class="muted">${thaiDay(s.startedAt)} ${thaiTime(s.startedAt)} · ${humanDuration(s.seconds)}${
                    s.flags.length ? ` · ⚠️ ${esc(s.flags.join(', '))}` : ''
                  }</span></div>
                <div class="row-side">${s.state === 'completed' ? '✅' : s.state === 'failed' ? '💥' : esc(s.state)}</div>
              </div>`,
            )
            .join('') || '<div class="empty-state">ยังไม่มีประวัติ</div>';
      } else {
        panel.innerHTML = `
          <div class="kv"><span>จุดโฟกัส</span><span>${Math.round(subject.focusSeconds / 60)} นาที / ขวด</span></div>
          <div class="kv"><span>ขวดสูงสุดต่อวัน</span><span>${subject.dailyCap}</span></div>
          <div class="kv"><span>ขั้นต่ำในการแลก</span><span>${subject.minBottles} ขวด</span></div>
          <div class="kv"><span>คะแนนต่อขวด</span><span>${pointsText(subject.pointsPerBottle)}</span></div>
          <div class="divider"></div>
          <div class="field"><label>จุดโฟกัส (นาที)</label><input type="number" min="1" max="60" data-f="focusMinutes" value="${Math.round(
            subject.focusSeconds / 60,
          )}" /></div>
          <div class="field"><label>ขวดสูงสุดต่อวัน</label><input type="number" min="1" max="48" data-f="dailyCap" value="${subject.dailyCap}" /></div>
          <div class="field"><label>ขั้นต่ำในการแลก (ขวด)</label><input type="number" min="1" max="99" data-f="minBottles" value="${subject.minBottles}" /></div>
          <button class="btn btn-lilac btn-block" data-action="save-subject">บันทึกการตั้งค่า</button>
          ${
            state.me?.user?.role === 'admin'
              ? `<div class="divider"></div>
                <p class="muted small">ส่วนของผู้ดูแลระบบ</p>
                <div class="field"><label>คะแนนต่อขวด</label><input type="number" min="0" max="1000" step="0.25" data-f="points" value="${subject.pointsPerBottle}" /></div>
                <div class="field"><label>ครูผู้สอน</label><select data-f="teacher"><option value="">กำลังโหลด…</option></select></div>
                <button class="btn btn-block" data-action="save-admin-subject">บันทึกคะแนน/ครูผู้สอน</button>`
              : '<p class="muted center">แก้คะแนนต่อขวดและครูผู้สอนได้ที่ผู้ดูแลระบบ</p>'
          }`;
        const adminSave = panel.querySelector('[data-action="save-admin-subject"]');
        if (adminSave) {
          const sel = panel.querySelector('[data-f="teacher"]');
          api
            .adminUsers()
            .then((res) => {
              const staff = res.items.filter((u) => u.role !== 'student' && !u.disabled);
              sel.innerHTML =
                `<option value="">— ยังไม่มีครูดูแล —</option>` +
                staff
                  .map((u) => `<option value="${u.id}" ${u.id === subject.teacherId ? 'selected' : ''}>${esc(u.displayName)} (${esc(u.username)})</option>`)
                  .join('');
            })
            .catch(() => {
              sel.innerHTML = '<option value="">โหลดรายชื่อครูไม่ได้</option>';
            });
          adminSave.addEventListener('click', async (e) => {
            const btn = e.currentTarget;
            const points = Number(panel.querySelector('[data-f="points"]').value);
            if (!Number.isFinite(points) || points < 0 || points > 1000) return toast('คะแนนต่อขวดต้องเป็น 0–1000', 'error');
            btn.disabled = true;
            try {
              await api.updateSubject(subjectId, { pointsPerBottle: points, teacherId: sel.value ? Number(sel.value) : null });
              toast('บันทึกแล้ว', 'ok');
              render();
              closeSheet();
            } catch (err) {
              toast(err.message, 'error');
              btn.disabled = false;
            }
          });
        }
        panel.querySelector('[data-action="save-subject"]').addEventListener('click', async (e) => {
          const btn = e.currentTarget;
          const val = (f) => Number(panel.querySelector(`[data-f="${f}"]`).value);
          const minutes = val('focusMinutes');
          const dailyCap = val('dailyCap');
          const minBottles = val('minBottles');
          // ตรวจในหน่วยที่ครูกรอก (นาที) ก่อนส่ง จะได้ข้อความที่อ่านเข้าใจ
          if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) return toast('เวลาโฟกัสต้องเป็น 1–60 นาที', 'error');
          if (!Number.isInteger(dailyCap) || dailyCap < 1 || dailyCap > 48) return toast('ขวดสูงสุดต่อวันต้องเป็น 1–48', 'error');
          if (!Number.isInteger(minBottles) || minBottles < 1 || minBottles > 99) return toast('ขั้นต่ำในการแลกต้องเป็น 1–99 ขวด', 'error');
          btn.disabled = true;
          try {
            await api.updateSubject(subjectId, { focusSeconds: minutes * 60, dailyCap, minBottles });
            toast('บันทึกแล้ว', 'ok');
            render();
            closeSheet();
          } catch (err) {
            toast(err.message, 'error');
            btn.disabled = false;
          }
        });
      }
    } catch (err) {
      panel.innerHTML = `<div class="empty-state">${esc(err.message)}</div>`;
    }
  };

  void sheet;
  renderTab();
}

/* ------------------------------------------------------------------- admin */

async function viewAdmin() {
  const query = state.adminUserQuery ?? '';
  const [me, data, users] = await Promise.all([api.me(), api.adminOverview(), api.adminUsers(query)]);
  state.me = me;
  if (me.user.role !== 'admin') return go('/staff');

  const userRows = users.items
    .slice(0, 60)
    .map(
      (u) => `<div class="row-item" style="flex-wrap:wrap">
        <div class="row-main" style="min-width:60%">
          <strong>${esc(u.displayName)}${u.disabled ? ' (ปิดใช้งาน)' : ''}</strong>
          <span class="muted">${esc(u.username)} · ${esc({ student: 'นักเรียน', teacher: 'ครู', admin: 'ผู้ดูแลระบบ' }[u.role] ?? u.role)}${u.className ? ` · ${esc(u.className)}` : ''}${
            u.mustChangePassword ? ' · ต้องเปลี่ยนรหัส' : ''
          }${u.role === 'student' && !u.consentAt ? ' · ยังไม่มีบันทึกความยินยอม' : ''}</span>
        </div>
        <div class="row-side" style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">
          <button class="btn btn-sm btn-ghost" data-action="user-edit" data-id="${u.id}" data-class="${u.classId ?? ''}" data-name="${esc(
            u.displayName,
          )}">แก้ชื่อ/ห้อง</button>
          <button class="btn btn-sm btn-ghost" data-action="user-reset" data-id="${u.id}">รีเซ็ตรหัส</button>
          <button class="btn btn-sm btn-ghost" data-action="user-disable" data-id="${u.id}" data-disabled="${
            u.disabled ? '1' : '0'
          }">${u.disabled ? 'เปิดใช้' : 'ปิดบัญชี'}</button>
          ${
            u.role === 'student'
              ? `<button class="btn btn-sm btn-ghost" data-action="user-erase" data-id="${u.id}" data-name="${esc(
                  u.displayName,
                )}">ลบข้อมูล</button>`
              : ''
          }
        </div>
      </div>`,
    )
    .join('');

  const c = data.counts;
  const html = `
    <div class="card">
      <div class="card-title"><h2>ระบบ</h2><span class="sub">ผู้ดูแล</span></div>
      <div class="stat-strip" style="margin-top:2px">
        <div class="stat"><div class="stat-value">${c.students}</div><div class="stat-label">นักเรียน</div></div>
        <div class="stat"><div class="stat-value">${c.subjects}</div><div class="stat-label">วิชา</div></div>
        <div class="stat"><div class="stat-value">${c.minutes}</div><div class="stat-label">นาทีโฟกัสรวม</div></div>
      </div>
      <div class="divider"></div>
      <div class="kv"><span>เซสชันที่สำเร็จ</span><span>${c.sessions}</span></div>
      <div class="kv"><span>คำขอรออนุมัติทั้งหมด</span><span>${c.pending}</span></div>
      <div class="kv"><span>ครู / ห้องเรียน</span><span>${c.teachers} / ${c.classes}</span></div>
    </div>

    <div class="section-head"><h2>ห้องเรียน</h2></div>
    <div class="card">
      ${data.classes
        .map(
          (k) => `<div class="row-item"><div class="row-main"><strong>${esc(k.name)}</strong>
            <span class="muted">รหัส ${esc(k.code)} · ${k.students} คน · ${k.subjects} วิชา</span></div>
            <div class="row-side"><code>${esc(k.code)}</code></div></div>`,
        )
        .join('') || '<div class="empty-state">ยังไม่มีห้องเรียน</div>'}
      <div class="divider"></div>
      <div class="field-row">
        <div class="field"><label>ชื่อห้องใหม่</label><input data-new="className" placeholder="ม.3/3" /></div>
        <div class="field"><label>รหัสห้อง</label><input data-new="classCode" placeholder="M33-C" autocapitalize="characters" /></div>
      </div>
      <button class="btn btn-sm btn-ghost btn-block" data-action="create-class">+ เพิ่มห้องเรียน</button>
    </div>

    <div class="section-head"><h2>เพิ่มวิชา</h2></div>
    <div class="card">
      <div class="field-row">
        <div class="field"><label>ห้องเรียน</label>
          <select data-new="subjectClass">${data.classes
            .map((k) => `<option value="${k.id}">${esc(k.name)}</option>`)
            .join('')}</select></div>
        <div class="field"><label>ครูผู้สอน</label>
          <select data-new="subjectTeacher">${data.teachers
            .map((t) => `<option value="${t.id}">${esc(t.name)}</option>`)
            .join('')}</select></div>
      </div>
      <div class="field"><label>ชื่อวิชา</label><input data-new="subjectName" placeholder="ประวัติศาสตร์" /></div>
      <div class="field-row">
        <div class="field"><label>คะแนน / 1 ขวด</label><input type="number" step="0.25" min="0" data-new="pointsPerBottle" value="1" /></div>
        <div class="field"><label>จุดโฟกัส (นาที)</label><input type="number" min="1" max="60" data-new="focusMinutes" value="10" /></div>
      </div>
      <button class="btn btn-sm btn-mint btn-block" data-action="create-subject">+ สร้างวิชา</button>
    </div>

    <div class="section-head"><h2>เพิ่มครู</h2></div>
    <div class="card">
      <div class="field"><label>ชื่อที่แสดง</label><input data-new="teacherName" placeholder="ครูสมชาย" /></div>
      <div class="field-row">
        <div class="field"><label>ชื่อผู้ใช้</label><input data-new="teacherUsername" placeholder="teacher.somchai" autocapitalize="none" /></div>
        <div class="field"><label>รหัสผ่าน</label><input data-new="teacherPassword" type="password" placeholder="อย่างน้อย 8 ตัว" /></div>
      </div>
      <button class="btn btn-sm btn-ghost btn-block" data-action="create-teacher">+ สร้างบัญชีครู</button>
    </div>

    <div class="section-head"><h2>บัญชีผู้ใช้</h2></div>
    <div class="card">
      <div class="field">
        <label for="admin-user-q">ค้นหาชื่อหรือรหัสประจำตัว</label>
        <input id="admin-user-q" value="${esc(query)}" placeholder="เช่น 47651 หรือ วัชรพงศ์" autocapitalize="none" />
      </div>
      <button class="btn btn-sm btn-ghost btn-block" data-action="user-search">ค้นหา</button>
      <div class="divider"></div>
      ${userRows || '<div class="empty-state">ไม่พบบัญชีที่ค้นหา</div>'}
      ${users.items.length > 60 ? `<p class="muted small">แสดง 60 จาก ${users.items.length} บัญชี — ใช้ช่องค้นหาเพื่อจำกัดผล</p>` : ''}
      <p class="muted small">“ลบข้อมูล” = ลบบัญชีนักเรียนและข้อมูลการโฟกัส/ขวด/คำขอทั้งหมดตามคำขอ PDPA (กู้คืนไม่ได้)</p>
    </div>

    <div class="section-head"><h2>บันทึกระบบ</h2></div>
    <div class="card">
      ${data.audit
        .slice(0, 12)
        .map(
          (a) => `<div class="row-item"><div class="row-main"><strong>${esc(a.action)}</strong>
            <span class="muted">${esc(a.actor ?? 'ระบบ')} · ${relTime(a.at)}</span></div></div>`,
        )
        .join('') || '<div class="empty-state">ยังไม่มีบันทึก</div>'}
    </div>`;

  actions = {};
  on('create-class', async (el) => {
    const name = val('className');
    const code = val('classCode');
    if (!name || !code) return toast('ใส่ชื่อห้องและรหัสห้อง', 'error');
    try {
      await api.adminCreateClass({ name, code });
      toast('เพิ่มห้องเรียนแล้ว', 'ok');
      render();
    } catch (err) {
      toast(err.message, 'error');
    }
    function val(k) {
      return document.querySelector(`[data-new="${k}"]`)?.value.trim();
    }
  });
  on('create-subject', async () => {
    const name = document.querySelector('[data-new="subjectName"]').value.trim();
    if (!name) return toast('ใส่ชื่อวิชา', 'error');
    try {
      await api.adminCreateSubject({
        classId: Number(document.querySelector('[data-new="subjectClass"]').value),
        teacherId: Number(document.querySelector('[data-new="subjectTeacher"]').value),
        name,
        pointsPerBottle: Number(document.querySelector('[data-new="pointsPerBottle"]').value),
        focusSeconds: Number(document.querySelector('[data-new="focusMinutes"]').value) * 60,
      });
      toast('สร้างวิชาแล้ว', 'ok');
      render();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  on('create-teacher', async () => {
    const displayName = document.querySelector('[data-new="teacherName"]').value.trim();
    const username = document.querySelector('[data-new="teacherUsername"]').value.trim();
    const password = document.querySelector('[data-new="teacherPassword"]').value;
    if (!displayName || !username || password.length < 8) return toast('กรอกให้ครบ (รหัสผ่าน 8 ตัวขึ้นไป)', 'error');
    try {
      await api.adminCreateUser({ displayName, username, password, role: 'teacher' });
      toast('สร้างบัญชีครูแล้ว', 'ok');
      render();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  on('user-search', () => {
    state.adminUserQuery = document.querySelector('#admin-user-q')?.value.trim() ?? '';
    render();
  });
  on('user-edit', (el) => {
    const id = Number(el.dataset.id);
    const name = el.dataset.name ?? '';
    openSheet({
      title: 'แก้ชื่อ / ย้ายห้อง',
      sub: name,
      body: `<p class="muted small">ใช้เมื่อชื่อในทะเบียนสะกดผิด หรือนักเรียนย้ายห้อง
          (ขวด XP ของวิชาห้องเดิมจะไม่ย้ายตามไปด้วย)</p>
        <div class="field"><label for="edit-name">ชื่อที่แสดง</label>
          <input id="edit-name" maxlength="40" value="${esc(name)}" /></div>
        <div class="field"><label for="edit-class">ห้องเรียน</label>
          <select id="edit-class">
            <option value="" ${el.dataset.class ? '' : 'selected'}>— ไม่ย้ายห้อง —</option>
            ${data.classes
              .map((k) => `<option value="${k.id}" ${String(k.id) === el.dataset.class ? 'selected' : ''}>${esc(k.name)}</option>`)
              .join('')}
          </select></div>
        <button class="btn btn-primary btn-block" data-save>บันทึก</button>`,
      onMount(body, close) {
        body.querySelector('[data-save]').addEventListener('click', async () => {
          const displayName = body.querySelector('#edit-name').value.trim();
          const classValue = body.querySelector('#edit-class').value;
          const patch = {};
          if (displayName && displayName !== name) patch.displayName = displayName;
          if (classValue) patch.classId = Number(classValue);
          if (!Object.keys(patch).length) return toast('ยังไม่มีอะไรเปลี่ยน', 'error');
          try {
            await api.adminUpdateUser(id, patch);
            close();
            toast('บันทึกแล้ว', 'ok');
            render();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      },
    });
  });
  on('user-reset', async (el) => {
    try {
      const res = await api.adminResetPassword(Number(el.dataset.id));
      openSheet({
        title: 'รหัสผ่านชั่วคราว',
        sub: `${res.displayName} (${res.username})`,
        body: `<p>บอกรหัสนี้กับเจ้าตัวโดยตรง ระบบจะบังคับให้ตั้งรหัสใหม่ทันทีที่เข้าสู่ระบบ</p>
          <p class="temp-password"><code>${esc(res.temporaryPassword)}</code></p>
          <p class="muted small">เซสชันเดิมของบัญชีนี้ถูกยกเลิกทั้งหมดแล้ว</p>`,
      });
      render({ silent: true });
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  on('user-disable', async (el) => {
    try {
      await api.adminDisableUser(Number(el.dataset.id), el.dataset.disabled !== '1');
      toast('อัปเดตสถานะบัญชีแล้ว', 'ok');
      render();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  on('user-erase', (el) => {
    const id = Number(el.dataset.id);
    const name = el.dataset.name ?? '';
    openSheet({
      title: 'ลบข้อมูลนักเรียน',
      sub: name,
      body: `<p>จะลบบัญชี ประวัติการโฟกัส ขวด XP คำขอแลกคะแนน และสัตว์เลี้ยงของนักเรียนคนนี้ทั้งหมด <strong>กู้คืนไม่ได้</strong></p>
        <div class="field"><label for="erase-reason">เหตุผล (บันทึกไว้ใน audit)</label>
          <input id="erase-reason" value="คำขอจากผู้ปกครอง" /></div>
        <label class="consent-row"><input type="checkbox" id="erase-roster" />
          <span>ลบออกจากทะเบียนนักเรียนด้วย (สมัครใหม่ไม่ได้จนกว่าจะ import อีกครั้ง)</span></label>
        <button class="btn btn-primary btn-block" data-erase-confirm>ยืนยันลบข้อมูล</button>`,
      onMount(body, close) {
        body.querySelector('[data-erase-confirm]').addEventListener('click', async () => {
          try {
            await api.adminEraseUser(id, {
              reason: body.querySelector('#erase-reason').value.trim() || undefined,
              removeFromRoster: body.querySelector('#erase-roster').checked,
            });
            close();
            toast('ลบข้อมูลนักเรียนเรียบร้อย', 'ok');
            render();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      },
    });
  });
  on('logout', () => logout());
  on('nav', (el) => go(el.dataset.path));

  return { html, activeTab: '/admin' };
}

/* ------------------------------------------------------------------ shared */

/** ปุ่ม ↩ บนแถบบน: เปิดเมนูบัญชีก่อน ไม่ออกจากระบบทันที (กันกดพลาดระหว่างคาบ) */
function logout() {
  openAccountSheet();
}

async function doLogout() {
  try {
    await api.logout();
  } catch {
    /* ignore */
  }
  // ปิด service อัตโนมัติด้วย ไม่งั้นมันจะถือโทเคนเก่าของบัญชีที่ออกไปแล้ว (ล็อกอินใหม่จะเปิดให้เอง)
  if (screenState.autoAvailable()) await screenState.disarm().catch(() => null);
  endpoint.setToken('');
  state.me = null;
  state.homeState = {};
  state.timetable = null;
  state.timetableLoaded = false;
  state.timetableDay = null;
  state.autoTried = false;
  clearOverlays();
  location.hash = '';
  renderAuth();
}

/* ------------------------------------------------------------------ router */

const views = {
  '/home': viewHome,
  '/bottles': viewBottles,
  '/timetable': viewTimetable,
  '/rank': viewRank,
  '/staff': viewStaff,
  '/queue': viewQueue,
  '/admin': viewAdmin,
};

async function render({ silent = false } = {}) {
  const seq = ++renderSeq;
  if (!state.meta) state.meta = await api.meta().catch(() => null);
  if (!state.me) {
    const me = await api.me().catch(() => null);
    if (!me) return renderAuth();
    state.me = me;
  }

  if (state.me.user.mustChangePassword) {
    return renderPasswordChange({ forced: true, username: state.me.user.username });
  }

  const role = state.me.user.role;
  let path = currentPath();
  const allowed =
    role === 'student'
      ? ['/home', '/bottles', '/timetable', '/rank']
      : role === 'admin'
        ? ['/staff', '/queue', '/admin']
        : ['/staff', '/queue'];
  if (!allowed.includes(path)) path = defaultRoute(role);

  const view = views[path];
  if (!view) return renderAuth();

  // การอัปเดตเล็ก ๆ ในหน้าเดิม (เช่น ให้ขนม/ลูบหัว) ไม่ต้องโชว์จอโหลด
  // ไม่งั้นจอจะวาบขาวหนึ่งเฟรมทุกครั้งที่กด
  const scrollY = silent ? window.scrollY : 0;
  if (!silent) app.innerHTML = `<div class="boot"><div class="boot-bottle">🍼</div><p>กำลังโหลด…</p></div>`;
  try {
    const result = await view();
    if (seq !== renderSeq || !result) return;
    app.innerHTML = shell(result.html, result.activeTab ?? path);
    window.scrollTo({ top: scrollY });
    scheduleAutoRefresh(path);
    checkActiveSession();
  } catch (err) {
    if (seq !== renderSeq) return;
    if (err instanceof ApiError && err.status === 401) {
      state.me = null;
      return renderAuth();
    }
    app.innerHTML = `<div class="card"><div class="empty-state">
      <span class="emoji">😵</span>${esc(err.message ?? 'เกิดข้อผิดพลาด')}<br/><br/>
      <button class="btn btn-sm btn-ghost" data-action="retry">ลองใหม่</button></div></div>`;
    actions = { retry: () => render() };
    console.error(err);
  }
}

let autoTimer = null;

/** ระหว่างเปิดหน้าแรกและโหมดอัตโนมัติทำงานอยู่ ให้ดึงสถานะจาก service มาอัปเดตการ์ดเป็นระยะ */
function scheduleAutoRefresh(path) {
  clearTimeout(autoTimer);
  autoTimer = null;
  if (path !== '/home' || !state.auto?.armed) return;
  autoTimer = setTimeout(() => {
    if (currentPath() === '/home' && document.visibilityState === 'visible') render({ silent: true });
  }, 20_000);
}

/** ถ้ามีเซสชันค้างอยู่ (เช่น ปิดแท็บไป) ให้ชวนกลับไปทำต่อ */
async function checkActiveSession() {
  if (state.me?.user?.role !== 'student' || state.homeState?.session) return;
  // โหมดอัตโนมัติ: service เป็นเจ้าของเซสชัน ห้ามเปิดจอโหมดหลับมาจบซ้ำ
  if (state.auto?.armed) return;

  // native: ถ้าระบบยังนับเซสชันค้างอยู่ (ปิดแอป/เครื่องรีสตาร์ท) ให้กลับเข้าจอโหมดหลับ
  if (screenState.available()) {
    const st = await screenState.get();
    if (st?.tracking && st.sessionId && state.nativeHandled !== st.sessionId) {
      const active = await api.activeFocus().catch(() => null);
      if (active?.session && active.session.id === st.sessionId) {
        state.nativeHandled = st.sessionId;
        const wallet = state.me.wallets?.find((w) => w.subjectId === active.session.subjectId);
        showSleepScreen({ ...active.session, subjectName: wallet?.name ?? 'วิชา' }, { resume: true });
        return;
      }
      screenState.stop();
    }
  }

  try {
    const active = await api.activeFocus();
    if (!active.session) return;
    const wallet = state.me.wallets?.find((w) => w.subjectId === active.session.subjectId);
    state.homeState = {
      session: { ...active.session, subjectName: wallet?.name ?? 'วิชา' },
    };
    if (currentPath() === '/home') render();
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ events */

document.addEventListener('click', (e) => {
  const target = e.target.closest('[data-action]');
  if (!target) return;
  if (!app.contains(target) && !document.getElementById('overlay-root').contains(target)) return;
  const fn = actions[target.dataset.action];
  if (!fn) return;
  e.preventDefault();
  try {
    fn(target, e);
  } catch (err) {
    console.error(err);
  }
});

window.addEventListener('hashchange', () => render());
document.addEventListener('visibilitychange', () => {
  // กลับเข้าแอปหลังปิดจอ: ดึงผลล่าสุดจาก service + เซิร์ฟเวอร์มาแสดง
  if (document.visibilityState !== 'visible') return;
  if (state.auto?.armed && currentPath() === '/home') render({ silent: true });
});
window.addEventListener('auth:password-change', () => {
  if (state.me?.user) state.me.user.mustChangePassword = true;
  clearOverlays();
  renderPasswordChange({ forced: true, username: state.me?.user?.username ?? '' });
});
window.addEventListener('auth:lost', () => {
  // เปิดแอปครั้งแรก/ยังไม่เคยล็อกอิน ก็ได้ 401 เหมือนกัน — เตือน "หมดอายุ" เฉพาะคนที่เคยล็อกอินอยู่จริง
  const wasSignedIn = Boolean(state.me?.user);
  state.me = null;
  state.autoTried = false;
  // โทเคนใช้ไม่ได้แล้ว — หยุด service ด้วย ไม่งั้นมันจะยิงคำขอด้วยโทเคนเก่าไปเรื่อย ๆ
  if (wasSignedIn && screenState.autoAvailable()) screenState.disarm();
  clearOverlays();
  renderAuth();
  if (wasSignedIn) toast('เซสชันหมดอายุ เข้าสู่ระบบอีกครั้งนะ', 'error');
});

/* -------------------------------------------------------------------- boot */

if ('serviceWorker' in navigator) {
  /* no service worker yet — left as a hook for offline mode */
}

render();
