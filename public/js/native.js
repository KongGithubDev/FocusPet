/**
 * สะพานไปยัง native (Capacitor) — ถ้าเปิดในเบราว์เซอร์ปกติ ทุกฟังก์ชันจะคืนค่า null
 * เราเรียกผ่าน window.Capacitor ที่ตัว native ฉีดเข้ามา ไม่ต้องมี bundler
 */

const cap = typeof window !== 'undefined' ? window.Capacitor : undefined;

export const isNative = Boolean(cap?.isNativePlatform?.());

function plugin() {
  if (!isNative) return null;
  return cap?.Plugins?.ScreenState ?? null;
}

export const screenState = {
  /** มี native plugin พร้อมใช้ไหม (แอป Android เท่านั้น) */
  available: () => Boolean(plugin()),

  async start({ sessionId, requiredSeconds }) {
    const p = plugin();
    if (!p) return null;
    try {
      return await p.start({ sessionId, requiredSeconds });
    } catch {
      return null;
    }
  },

  async stop() {
    const p = plugin();
    if (!p) return null;
    try {
      return await p.stop();
    } catch {
      return null;
    }
  },

  async get() {
    const p = plugin();
    if (!p) return null;
    try {
      return await p.getState();
    } catch {
      return null;
    }
  },

  /** อีเวนต์จากระบบ (จอดับ/จอตื่น/สลับแอป) — ใช้เสริม UI ถ้ามี */
  onChange(cb) {
    const p = plugin();
    if (!p?.addListener) return null;
    try {
      const handle = p.addListener('stateChanged', cb);
      return handle;
    } catch {
      return null;
    }
  },
};
