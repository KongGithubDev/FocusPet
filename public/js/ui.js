/* ------------------------------------------------------------- formatting */

export const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

export function mmss(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export function humanDuration(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s} วิ`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} นาที`;
  return `${Math.floor(m / 60)} ชม. ${m % 60} น.`;
}

const THAI_DAYS = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];

export function thaiDay(ts) {
  const d = new Date(ts);
  return `${THAI_DAYS[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}`;
}

export function thaiTime(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function relTime(ts) {
  const diff = Date.now() - ts;
  const min = Math.floor(diff / 60_000);
  if (min < 1) return 'เมื่อสักครู่';
  if (min < 60) return `${min} นาทีที่แล้ว`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} ชั่วโมงที่แล้ว`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day} วันที่แล้ว`;
  return thaiDay(ts);
}

export const pointsText = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, ''));

/* ------------------------------------------------------------------ toasts */

let toastSeq = 0;

export function toast(message, type = 'info', ms = 3200) {
  const stack = document.getElementById('toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.dataset.id = String(++toastSeq);
  el.innerHTML = `<span>${type === 'error' ? '⚠️' : type === 'ok' ? '✅' : '💬'}</span><span>${esc(message)}</span>`;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .25s ease, transform .25s ease';
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    setTimeout(() => el.remove(), 280);
  }, ms);
}

/* -------------------------------------------------------------- bottom sheet */

let activeSheet = null;

export function closeSheet() {
  if (!activeSheet) return;
  activeSheet.backdrop.remove();
  document.removeEventListener('keydown', activeSheet.onKey);
  activeSheet = null;
}

export function openSheet({ title, sub = '', body, onMount }) {
  closeSheet();
  const backdrop = document.createElement('div');
  backdrop.className = 'sheet-backdrop';
  backdrop.innerHTML = `
    <div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="sheet-handle"></div>
      <h2>${esc(title)}</h2>
      ${sub ? `<p class="sheet-sub">${esc(sub)}</p>` : ''}
      <div class="sheet-body">${body}</div>
    </div>`;

  const onKey = (e) => {
    if (e.key === 'Escape') closeSheet();
  };
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeSheet();
  });
  document.addEventListener('keydown', onKey);
  document.getElementById('overlay-root').appendChild(backdrop);
  activeSheet = { backdrop, onKey };
  onMount?.(backdrop.querySelector('.sheet-body'), closeSheet);
  return closeSheet;
}

/** Full-screen overlay helper (used by sleep mode + celebration). */
export function mountOverlay(html, className = '') {
  const root = document.getElementById('overlay-root');
  const el = document.createElement('div');
  el.className = className;
  el.innerHTML = html;
  root.appendChild(el);
  return el;
}

export function clearOverlays() {
  document.getElementById('overlay-root').innerHTML = '';
  activeSheet = null;
}

export function celebrate({ title, message, pills = [], onClose, emoji = '🍼' }) {
  const el = mountOverlay(
    `<div class="celebrate">
      <div class="celebrate-inner">
        <div class="bottle-big">${emoji}</div>
        <h2>${esc(title)}</h2>
        <p>${esc(message)}</p>
        <div class="reward-pills">${pills.map((p) => `<span class="pill ${p.tone ?? ''}">${p.html ?? esc(p.text)}</span>`).join('')}</div>
        <div class="spacer"></div>
        <button class="btn btn-primary btn-block" data-close>เย้! ไปต่อ</button>
      </div>
    </div>`,
    'celebrate-root',
  );
  // confetti
  const inner = el.querySelector('.celebrate-inner');
  const colors = ['#FFB4A2', '#A8E6CF', '#C9B6F7', '#FFE59B', '#A9D6FF'];
  for (let i = 0; i < 14; i++) {
    const piece = document.createElement('i');
    piece.className = 'confetti';
    piece.style.left = `${6 + Math.random() * 88}%`;
    piece.style.background = colors[i % colors.length];
    piece.style.animationDelay = `${Math.random() * 0.5}s`;
    piece.style.animationDuration = `${1.4 + Math.random()}s`;
    inner.appendChild(piece);
  }
  const close = () => {
    el.remove();
    onClose?.();
  };
  el.querySelector('[data-close]').addEventListener('click', close);
  el.addEventListener('click', (e) => {
    if (e.target === el) close();
  });
  return close;
}

/* ------------------------------------------------------------------ helpers */

export function statusBadge(status) {
  const map = {
    pending: ['pending', 'รอตรวจ'],
    approved: ['approved', 'อนุมัติแล้ว'],
    rejected: ['rejected', 'ไม่อนุมัติ'],
    cancelled: ['cancelled', 'ยกเลิก'],
  };
  const [cls, text] = map[status] ?? ['', status];
  return `<span class="badge ${cls}">${esc(text)}</span>`;
}

export function meter(label, value, max = 100, cls = '') {
  const pct = clamp(Math.round((value / max) * 100), 0, 100);
  return `<div class="meter">
    <div class="meter-label"><span>${esc(label)}</span><span>${Math.round(value)}%</span></div>
    <div class="meter-track"><div class="meter-fill ${cls}" style="width:${pct}%"></div></div>
  </div>`;
}

/** Sets aria-busy and disables a button while `fn` runs. */
export async function withBusy(button, fn) {
  if (!button || button.getAttribute('aria-busy') === 'true') return;
  button.setAttribute('aria-busy', 'true');
  button.disabled = true;
  try {
    return await fn();
  } finally {
    button.removeAttribute('aria-busy');
    button.disabled = false;
  }
}

export function vibrate(pattern = 12) {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* unsupported */
  }
}
