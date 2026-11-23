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

  /* ----------------------------------------------- โหมดอัตโนมัติ (เบื้องหลัง) */

  /**
   * เปิดโหมดอัตโนมัติ — ส่งที่อยู่เซิร์ฟเวอร์กับโทเคนให้ service ฝั่ง Android
   * จากนั้น service จะเริ่ม/จบเซสชันเองเมื่อนักเรียนปิดจอ แม้แอปจะถูกปิดไปแล้ว
   */
  async arm({ baseUrl, token, testSeconds = 0 }) {
    const p = plugin();
    if (!p?.arm) return null;
    try {
      return await p.arm({ baseUrl, token, testSeconds });
    } catch {
      return null;
    }
  },

  async disarm() {
    const p = plugin();
    if (!p?.disarm) return null;
    try {
      return await p.disarm();
    } catch {
      return null;
    }
  },

  /** สถานะโหมดอัตโนมัติล่าสุด (armed, กำลังนับอยู่ไหม, ผลล่าสุด) */
  async autoState() {
    const p = plugin();
    if (!p?.autoState) return null;
    try {
      return await p.autoState();
    } catch {
      return null;
    }
  },

  /** โหมดอัตโนมัติใช้ได้เฉพาะแอปที่มี service นี้ (APK รุ่นใหม่) */
  autoAvailable: () => Boolean(plugin()?.arm),

  async requestNotificationPermission() {
    const p = plugin();
    if (!p?.requestNotificationPermission) return null;
    try {
      return await p.requestNotificationPermission();
    } catch {
      return null;
    }
  },

  async openBatterySettings() {
    const p = plugin();
    if (!p?.openBatterySettings) return null;
    try {
      return await p.openBatterySettings();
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
