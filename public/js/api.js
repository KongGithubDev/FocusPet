export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/* ------------------------------------------------------------------ endpoint */

const SERVER_KEY = 'focuspet.server';

/**
 * เซิร์ฟเวอร์ตั้งต้นของแอป Android — เปิดแอปครั้งแรกจะต่อที่นี่ทันทีโดยไม่ต้องกรอก
 * (ยังเปลี่ยนได้จากปุ่ม "เซิร์ฟเวอร์: ..." ในหน้าเข้าสู่ระบบ)
 */
export const DEFAULT_SERVER = 'http://168.222.20.95:3000';
const TOKEN_KEY = 'focuspet.token';

let baseUrl = '';
let authToken = '';

function readStore(key) {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function writeStore(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* private mode — keep in memory only */
  }
}

/** แอป Android ต้องรู้ที่อยู่เซิร์ฟเวอร์เอง (ไฟล์เว็บอยู่ในตัวแอป ไม่ได้เสิร์ฟจากเซิร์ฟเวอร์) */
export function normalizeBase(url) {
  let raw = String(url ?? '').trim();
  if (!raw) return '';
  if (!/^https?:\/\//i.test(raw)) raw = `http://${raw}`;
  raw = raw.replace(/\/+$/, '');
  try {
    const parsed = new URL(raw);
    if (!parsed.hostname) return '';
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return '';
  }
}

export const endpoint = {
  /** fallback = ที่อยู่ที่ใช้เมื่อยังไม่เคยตั้งเอง (แอป Android ใช้ DEFAULT_SERVER, เว็บใช้ origin ตัวเอง) */
  load({ fallback = '' } = {}) {
    baseUrl = normalizeBase(readStore(SERVER_KEY)) || normalizeBase(fallback);
    authToken = readStore(TOKEN_KEY);
  },
  get base() {
    return baseUrl;
  },
  get isRemote() {
    return Boolean(baseUrl);
  },
  setBase(url) {
    baseUrl = normalizeBase(url);
    writeStore(SERVER_KEY, baseUrl);
    return baseUrl;
  },
  clear() {
    baseUrl = '';
    writeStore(SERVER_KEY, '');
  },
  setToken(token) {
    authToken = token || '';
    writeStore(TOKEN_KEY, authToken);
  },
};

function request(method, path, body) {
  const url = baseUrl ? `${baseUrl}${path}` : path;
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (authToken) headers.authorization = `Bearer ${authToken}`;

  return fetch(url, {
    method,
    credentials: baseUrl ? 'omit' : 'same-origin',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
    .catch(() => {
      throw new ApiError(0, 'offline', 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตรวจสอบ Wi-Fi หรือที่อยู่เซิร์ฟเวอร์');
    })
    .then(async (res) => {
      const text = await res.text();
      let data = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = null;
        }
      }

      if (!res.ok) {
        const err = data?.error ?? {};
        if (res.status === 401 && !path.startsWith('/api/auth/')) {
          window.dispatchEvent(new CustomEvent('auth:lost'));
        }
        // ผู้ดูแลระบบรีเซ็ตรหัสผ่านระหว่างที่ยังเปิดแอปอยู่ → พาไปจอตั้งรหัสใหม่
        if (res.status === 403 && err.code === 'password_change_required') {
          window.dispatchEvent(new CustomEvent('auth:password-change'));
        }
        throw new ApiError(res.status, err.code ?? 'error', err.message ?? 'เกิดข้อผิดพลาด ลองใหม่อีกครั้ง', err.details);
      }
      return data;
    })
    .then((data) => {
      // โทเคนจะถูกส่งกลับมาเฉพาะเมื่อขอแบบ native — เก็บไว้ใช้เป็น Authorization header
      if (data && typeof data.token === 'string' && data.token) endpoint.setToken(data.token);
      return data;
    });
}

/**
 * ส่งข้อมูลแบบ "ยิงแล้วลืม" ตอนหน้าจอกำลังดับ (ใช้คู่กับ /api/focus/beat|wake)
 * navigator.sendBeacon แนบ Authorization ไม่ได้ จึงใช้ fetch+keepalive เมื่อมี Bearer token (แอป Android)
 */
export function beacon(path, payload) {
  const url = baseUrl ? `${baseUrl}${path}` : path;
  const body = JSON.stringify(payload);
  if (!authToken) {
    try {
      if (navigator.sendBeacon?.(url, new Blob([body], { type: 'application/json' }))) return;
    } catch {
      /* fallthrough */
    }
  }
  const headers = { 'content-type': 'application/json' };
  if (authToken) headers.authorization = `Bearer ${authToken}`;
  fetch(url, {
    method: 'POST',
    keepalive: true,
    credentials: baseUrl ? 'omit' : 'same-origin',
    headers,
    body,
  }).catch(() => {});
}

/**
 * ใส่ testSeconds ลงใน body เฉพาะเมื่อโหมดทดสอบส่งค่ามาจริง
 * (ผู้เรียกเดิมที่ส่งอาร์กิวเมนต์เดียวจะได้ body เหมือนเดิมเป๊ะ)
 */
const testBody = (testSeconds) => (Number(testSeconds) > 0 ? { testSeconds: Number(testSeconds) } : {});

export const api = {
  get: (path) => request('GET', path),
  post: (path, body = {}) => request('POST', path, body),
  patch: (path, body = {}) => request('PATCH', path, body),

  me: () => request('GET', '/api/me'),
  login: (username, password, client) => request('POST', '/api/auth/login', { username, password, ...(client ? { client } : {}) }),
  rosterLookup: (id) => request('GET', `/api/auth/roster?id=${encodeURIComponent(id)}`),
  register: (payload) => request('POST', '/api/auth/register', payload),
  logout: () => request('POST', '/api/auth/logout', {}),
  logoutAll: () => request('POST', '/api/auth/logout-all', {}),
  changePassword: (currentPassword, newPassword, client) =>
    request('POST', '/api/auth/password', { currentPassword, newPassword, ...(client ? { client } : {}) }),
  meta: () => request('GET', '/api/meta'),
  timetable: (classId) => request('GET', `/api/timetable${classId ? `?classId=${encodeURIComponent(classId)}` : ''}`),

  startFocus: (subjectId, testSeconds) => request('POST', '/api/focus/start', { subjectId, ...testBody(testSeconds) }),
  beat: (payload) => request('POST', '/api/focus/beat', payload),
  wake: (sessionId) => request('POST', '/api/focus/wake', { sessionId }),
  completeFocus: (payload) => request('POST', '/api/focus/complete', payload),
  cancelFocus: (sessionId, reason) => request('POST', '/api/focus/cancel', { sessionId, reason }),
  activeFocus: () => request('GET', '/api/focus/active'),
  suggestFocus: () => request('GET', '/api/focus/suggest'),
  autoFocus: (subjectId, testSeconds) =>
    request('POST', '/api/focus/auto', { ...(subjectId ? { subjectId } : {}), ...testBody(testSeconds) }),

  // โหมดทดสอบ (เปิดด้วย TEST_MODE บนเซิร์ฟเวอร์เท่านั้น)
  testFinish: () => request('POST', '/api/focus/test/finish', {}),
  testCleanup: () => request('POST', '/api/focus/test/cleanup', {}),

  feed: () => request('POST', '/api/pet/feed', {}),
  pat: () => request('POST', '/api/pet/pat', {}),
  renamePet: (name) => request('POST', '/api/pet/rename', { name }),

  requestRedeem: (payload) => request('POST', '/api/redemptions', payload),
  cancelRedeem: (id) => request('POST', `/api/redemptions/${id}/cancel`, {}),
  myRedemptions: () => request('GET', '/api/redemptions'),
  leaderboard: (subjectId) => request('GET', `/api/leaderboard?subjectId=${encodeURIComponent(subjectId)}`),

  staffOverview: () => request('GET', '/api/staff/overview'),
  staffRedemptions: (status = 'pending') => request('GET', `/api/staff/redemptions?status=${status}`),
  decide: (id, action, note) => request('POST', `/api/staff/redemptions/${id}/decide`, { action, note }),
  staffStudents: (subjectId) => request('GET', `/api/staff/students?subjectId=${subjectId}`),
  staffSessions: (subjectId, flagged) =>
    request('GET', `/api/staff/sessions?subjectId=${subjectId}${flagged ? '&flagged=1' : ''}`),
  updateSubject: (id, patch) => request('PATCH', `/api/staff/subjects/${id}`, patch),
  staffAddSubject: (body) => request('POST', '/api/staff/subjects', body),
  staffResetPassword: (studentId) => request('POST', `/api/staff/students/${studentId}/password`, {}),

  adminOverview: () => request('GET', '/api/admin/overview'),
  adminCreateClass: (payload) => request('POST', '/api/admin/classes', payload),
  adminCreateUser: (payload) => request('POST', '/api/admin/users', payload),
  adminCreateSubject: (payload) => request('POST', '/api/admin/subjects', payload),
  adminAssignSubjectTeacher: (subjectId, teacherId) => request('PATCH', `/api/staff/subjects/${subjectId}`, { teacherId }),
  adminUsers: (query = '') => request('GET', `/api/admin/users${query ? `?q=${encodeURIComponent(query)}` : ''}`),
  adminUpdateUser: (id, patch) => request('PATCH', `/api/admin/users/${id}`, patch),
  adminResetPassword: (id) => request('POST', `/api/admin/users/${id}/password`, {}),
  adminDisableUser: (id, disabled) => request('POST', `/api/admin/users/${id}/disable`, { disabled }),
  adminEraseUser: (id, payload = {}) => request('POST', `/api/admin/users/${id}/erase`, payload),
  adminRoster: (params = '') => request('GET', `/api/admin/roster${params}`),
  adminUpsertRoster: (entries) => request('POST', '/api/admin/roster', { entries }),
  adminRemoveRoster: (id) => request('POST', '/api/admin/roster/remove', { id }),
  adminTimetables: () => request('GET', '/api/admin/timetables'),
  adminSaveTimetable: (classId, timetable) => request('PATCH', `/api/admin/timetables/${classId}`, { timetable }),
  adminTimetable: (classId) => request('GET', `/api/admin/timetables/${encodeURIComponent(classId)}`),
  adminMapTimetable: (classId, map) => request('POST', `/api/admin/timetables/${encodeURIComponent(classId)}/map`, { map }),
};
