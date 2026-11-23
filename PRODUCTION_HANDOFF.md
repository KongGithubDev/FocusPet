# FocusPet — เอกสารส่งต่อเพื่อทำเป็น Production

> เอกสารนี้เขียนไว้ให้ **เอเจนต์/นักพัฒนาคนถัดไป** อ่านแล้วทำงานต่อได้ทันทีโดยไม่ต้องไล่อ่านทั้งโปรเจกต์
> อัปเดตล่าสุด: 23 พ.ย. 2026 · สถานะ: **ใช้งานในห้องเรียนเดียว (LAN) ได้จริง / ยังไม่พร้อม Production**

---

## 0. สรุปสถานะ ณ วันส่งต่อ

| ด้าน | สถานะ | หลักฐาน |
| --- | --- | --- |
| ฟีเจอร์หลัก (โฟกัส 10 นาที → ขวด XP → แลกคะแนน) | ✅ ทำงาน | ทดสอบบนเครื่องจริง + เทสต์ |
| ล็อกอินด้วยรหัสประจำตัวนักเรียน | ✅ ทำงาน | `47651` → วัชรพงศ์ นามแสง · ม.6/13 |
| เทสต์ | ✅ 20/20 ผ่าน | `npm test` |
| แอป Android | ⚠️ ติดตั้งได้ (debug build) | `adb install -r` สำเร็จ |
| HTTPS | ❌ ไม่มี | ทั้งระบบเป็น HTTP |
| รหัสผ่านตัวอย่าง | ❌ ยังไม่เปลี่ยน | `admin12345`, `teacher1234`, `student1234` |
| Backup / process manager | ❌ ไม่มี | รันด้วย `nohup` บนแล็ปท็อป |
| Git repository | ❌ ไม่มี | `fatal: not a git repository` |
| PDPA (ข้อมูลเด็กจริง) | ❌ ยังไม่มีเอกสารยินยอม | เก็บชื่อ + รหัสนักเรียนจริง |

**คำตัดสิน:** ใช้สอนในห้องเดียวแบบ supervised ได้ · ห้ามเปิดสู่อินเทอร์เน็ตก่อนปิดช่องโหว่ P0 ทั้งหมดในหัวข้อ 4

---

## 1. ภาพรวมระบบ

FocusPet คือเว็บแอป + แอป Android (Capacitor) ให้นักเรียน "วางโทรศัพท์แล้วปิดจอ" ระหว่างเรียน 10 นาทีเพื่อรับ 1 ขวด XP แยกตามวิชา แล้วนำขวดไปขอแลกเป็นคะแนนโดยมีครูอนุมัติ

**Stack**
- เซิร์ฟเวอร์: **Node.js ≥ 22.5 (ESM) + `node:http` ล้วน ไม่มี framework และไม่มี dependency ฝั่งเซิร์ฟเวอร์**
- ฐานข้อมูล: **SQLite ผ่าน `node:sqlite`** (built-in) ไฟล์เดียว `data/app.db` โหมด WAL
- หน้าเว็บ: vanilla JS/CSS ไม่มี build step, เสิร์ฟจาก `public/`
- มือถือ: **Capacitor 7** → `android/`, native plugin `ScreenStatePlugin.java` (อ่าน حالت واقعی صفحه)
- ภาษา UI: **ไทยทั้งหมด** ข้อความ error/validation เป็นภาษาไทย

**ไฟล์สำคัญ**

```
server/index.js          bootstrap + graceful shutdown (SIGINT/SIGTERM)
server/app.js            router, security headers, CORS, static+gzip, rate limit, sweeper
server/db.js             openDb (WAL, busy_timeout), migrations, tx, dayKey
server/lib.js            HttpError, cookies, clientIp, RateLimiter, sha256, validators
server/session.js        session token (เก็บเป็น sha256), TTL 30 วัน
server/game.js           กติกาเกม: RULES, streak, wallet, pet state
server/roster.js         ★ ทะเบียนนักเรียน (รหัส 5 หลัก → ชื่อ + ห้อง)
server/routes/auth.js    register/login/logout/roster/meta/password
server/routes/focus.js   start/beat/wake/complete/cancel/active/history
server/routes/game.js    me/leaderboard/redemptions/pet/*
server/routes/staff.js   teacher + admin endpoints
public/js/api.js         client + endpoint (base URL, Bearer token)
public/js/app.js         UI ทั้งหมด (view router แบบ manual)
public/js/native.js      เรียก Capacitor plugin (screenState)
public/data/timetable.json  ตารางเรียน ม.6/13 (hardcode ไฟล์เดียว)
scripts/seed.js          seed ข้อมูลตัวอย่าง (idempotent)
test/api.test.js         20 เทสต์ (node:test)
android/…/ScreenStatePlugin.java  native plugin
```

**API ที่มีอยู่**

```
POST /api/auth/register | login | logout          GET /api/auth/roster?id=47651
POST /api/auth/password                            GET /api/meta
POST /api/focus/start | beat | wake | complete | cancel
GET  /api/focus/active | history
GET  /api/me | /api/leaderboard | /api/redemptions
POST /api/redemptions | /api/redemptions/:id/cancel | /api/pet/feed | pat | rename
GET  /api/subjects/:id/summary
GET  /api/staff/overview | redemptions | students | sessions | subjects/:id
POST /api/staff/redemptions/:id/decide   PATCH /api/staff/subjects/:id
GET  /api/admin/overview | classes | users | subjects
POST /api/admin/classes | users | subjects    POST /api/admin/users/:id/disable
GET  /healthz
```

**ตารางในฐานข้อมูล**

```
users(id, username, role[student|teacher|admin], display_name, class_id, password_hash, disabled, …)
classes(id, name, code, …)              subjects(id, class_id, name, teacher_id, points_per_bottle, …)
pets(user_id, name, species, hunger, happiness, …)     xp_ledger / treat_ledger
focus_sessions(id, user_id, subject_id, state[started|running|completed|failed|cancelled|expired], …)
redemptions(id, user_id, subject_id, bottles, status[pending|approved|rejected|cancelled], …)
auth_sessions(token_hash, user_id, expires_at, last_seen, ip, ua)
audit(id, user_id, action, meta, created_at)
```

**การยืนยันตัวตน 2 ทาง (สำคัญ)**
- เว็บเบราว์เซอร์ → คุกกี้ `fp_sid` (`HttpOnly; SameSite=Lax; Secure` เมื่อเป็น HTTPS)
- แอป Android (origin `https://localhost`) → ส่ง `client:"android"` ตอน login แล้วได้ `token` กลับมาเก็บใน `localStorage` ใช้เป็น `Authorization: Bearer`
- รหัสผ่าน hash ด้วย scrypt; session เก็บเป็น sha256 ของ token (ถ้า DB หลุด token ใช้ไม่ได้)

---

## 2. วิธีรัน / ตรวจสอบ (ทำได้ทันที)

```bash
# ติดตั้ง (เฉพาะ capacitor)
npm install

# สร้างข้อมูลตัวอย่าง + ห้อง ม.6/13 + 5 วิชา (idempotent รันซ้ำได้)
npm run seed

# รัน
npm start                      # http://localhost:3000
curl http://localhost:3000/healthz

# เทสต์ (ต้องได้ 20 pass / 0 fail)
npm test
```

**บัญชีที่มีในฐานข้อมูลตอนนี้**

| username | รหัสผ่าน | บทบาท |
| --- | --- | --- |
| `47651` | `student1234` | นักเรียนจริง (วัชรพงศ์ นามแสง · ม.6/13) |
| `student1`…`student6` | `student1234` | นักเรียนตัวอย่าง (ข้อมูลเดโม — **ต้องลบก่อนใช้จริง**) |
| `teacher.pim` / `nat` / `kai` | `teacher1234` | ครู (วิชา ม.6/13 ทั้ง 5 ผูกกับ `teacher.pim`) |
| `admin` | `admin12345` | ผู้ดูแลระบบ |

**สภาพแวดล้อม**

```
PORT=3000  HOST=0.0.0.0  DB_PATH=data/app.db  TZ_OFFSET_MINUTES=420
TRUST_PROXY=1        # เปิดเฉพาะเมื่ออยู่หลัง reverse proxy ที่ควบคุมได้
LOG_REQUESTS=0       # ปิด log รายคำขอ
```

**แอป Android**

```bash
npx cap sync android
cd android && ./gradlew assembleDebug
# ผลลัพธ์: android/app/build/outputs/apk/debug/app-debug.apk

# ติดตั้ง (Wireless debugging ต้องเปิดอยู่)
export MSYS_NO_PATHCONV=1
adb devices
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

ในแอปต้องกรอก "ที่อยู่เซิร์ฟเวอร์" เช่น `192.168.100.8:3000` (เก็บใน `localStorage['focuspet.server']`)
⚠️ แก้ไฟล์ใน `public/` แล้ว **ต้อง** `cap sync` + build + ติดตั้งใหม่ ไม่ใช่แค่ refresh

---

## 3. สิ่งที่ทำงานแล้ว — อย่าทำพัง

1. **กติกาเกมตัดสินฝั่งเซิร์ฟเวอร์เท่านั้น** — เซิร์ฟเวอร์คำนวณจาก `started_at` / `last_beat_at` / `wake_at` / `native_ms` ไม่เชื่อเวลาที่ client ส่งมา
2. **ตรวจจับการโกง**: heartbeat ขาดช่วง, เปิดจอก่อนครบ 10 นาที (`/api/focus/wake` ก่อน `wake_at`), สลับแอประหว่างโฟกัส, native screen state
3. **ชื่อ-ห้องมาจากทะเบียนเสมอ** (`server/roster.js`) — ฝั่ง client แก้ชื่อไม่ได้, รหัสที่ไม่อยู่ในทะเบียนสมัครไม่ได้ (`roster_not_found`)
4. **Cookie flags / CSP / path traversal guard / rate limit** มีอยู่แล้วใน `server/app.js` + `server/lib.js` — ถ้าแก้ static server ต้องคง guard `file.startsWith(PUBLIC_DIR + sep)`
5. **สลับแท็บในหน้า "ตารางเรียน" ได้** — `viewTimetable()` ต้องลงทะเบียน `on('nav')` และ `on('logout')` ทุกครั้งที่สร้าง view ใหม่ (เคยพลาดแล้วทำปุ่มตายทั้งหน้า)
6. **`scripts/seed.js` ต้อง idempotent** — รันซ้ำต้องไม่สร้างห้อง/วิชาซ้ำ และไม่ลบข้อมูลเดิม
7. **ข้อความ UI เป็นภาษาไทย** — ห้ามแปลเป็นอังกฤษ และห้ามใช้ `adb input text` พิมพ์ไทย (พิมพ์ไม่ได้ ให้สร้างผ่าน API/curl)

---

## 4. งานที่ต้องทำต่อ — เรียงตามลำดับความสำคัญ

### P0 — ต้องเสร็จก่อนให้นักเรียนใช้จริง (ประมาณ 2–4 ชั่วโมง)

- [ ] **P0-1 เปลี่ยนรหัสผ่านทั้งหมด + บังคับเปลี่ยนตอน login ครั้งแรก**
  - เพิ่มฟิลด์ `must_change_password` ใน `users` (migration ใหม่ใน `server/db.js`)
  - บังคับเปลี่ยนเมื่อ `must_change_password = 1` ยกเว้น endpoint `/api/auth/password`
  - ลบ/ปิดบัญชีเดโม `student1..6` และครูตัวอย่างก่อนใช้จริง (`disabled = 1` หรือลบทิ้ง)
  - **เกณฑ์ผ่าน:** login ด้วย `admin12345` ไม่ได้อีก / เทสต์ใหม่ครอบคลุมกรณีนี้

- [ ] **P0-2 Backup ฐานข้อมูลอัตโนมัติ**
  - สคริปต์ `scripts/backup.js`: `PRAGMA wal_checkpoint(TRUNCATE)` แล้วคัดลอก `app.db` ไป `backups/app-YYYYMMDD-HHmm.db` เก็บ 14 วัน (ลบเก่าอัตโนมัติ)
  - ตั้ง schedule (cron/Windows Task Scheduler) วันละครั้ง + รันมือก่อน deploy
  - **เกณฑ์ผ่าน:** กู้คืนไฟล์ backup เปิดเซิร์ฟเวอร์ได้และข้อมูลครบ

- [ ] **P0-3 เอาโค้ดเข้า Git**
  - `git init`, commit แรก, ตรวจว่า `.gitignore` กัน `node_modules/`, `data/`, `*.log`, `android/app/build/`, `*.apk`, `*.jks` แล้ว
  - **เกณฑ์ผ่าน:** `git status` สะอาด และไม่มีไฟล์ฐานข้อมูล/คีย์หลุดเข้า commit

- [ ] **P0-4 รันแบบ service ที่ไม่ตายเมื่อปิดฝาเครื่อง**
  - Linux: systemd unit (`Restart=always`, `Environment=PORT=3000`, `WorkingDirectory=…`)
  - Windows: NSSM หรือ Task Scheduler + ปิด sleep ตอนเสียบสาย
  - เปิด `LOG_REQUESTS=0` ถ้าไม่ต้องการ log ถี่ และทำ log rotation
  - **เกณฑ์ผ่าน:** ปิด SSH/หน้าจอ แล้ว `/healthz` ยังตอบหลัง 10 นาที

- [ ] **P0-5 เอกสารความยินยอม (PDPA)**
  - เก็บชื่อ-นามสกุล + รหัสนักเรียนจริง = ข้อมูลส่วนบุคคลของผู้เยาว์
  - ต้องมีหนังสือยินยอมผู้ปกครอง, ประกาศความเป็นส่วนตัว, และช่องทางขอลบข้อมูล
  - **เกณฑ์ผ่าน:** มีไฟล์/ลิงก์ประกาศในแอป และผู้ดูแลตอบคำถาม "ลบข้อมูลนักเรียนคนหนึ่งได้อย่างไร" ได้

### P1 — ก่อนใช้ทั้งโรงเรียน / เปิดสู่อินเทอร์เน็ต (ประมาณ 1 วัน)

- [ ] **P1-1 HTTPS + reverse proxy**
  - Caddy หน้าเซิร์ฟเวอร์: `focuspet.example.com { reverse_proxy 127.0.0.1:3000 }` (ใบรับรองอัตโนมัติ) หรือ Cloudflare Tunnel ถ้าไม่มี IP สาธารณะ
  - ตั้ง `TRUST_PROXY=1` **หลัง** วาง proxy เท่านั้น (ไม่ตั้ง = rate limit เห็น IP เป็น 127.0.0.1 ทั้งหมด)
  - คุกกี้จะได้ `Secure` อัตโนมัติผ่าน `isSecureRequest()` — ตรวจด้วย `curl -i` ว่ามี `Secure` ใน `set-cookie`
  - **เกณฑ์ผ่าน:** เปิดผ่าน `https://` ได้, `http://` redirect ไป https, ไม่มี warning ใบรับรอง

- [ ] **P1-2 APK release ที่เซ็นชื่อ**
  - สร้าง keystore (`keytool -genkeypair …`) เก็บ **นอก repo** + สำรองให้ดี (หาย = อัปเดตแอปไม่ได้อีก)
  - เพิ่ม `signingConfigs` + `buildTypes.release` ใน `android/app/build.gradle` อ่านรหัสผ่านจาก `keystore.properties` (อยู่ใน `.gitignore`)
  - ปิด debug: `capacitor.config.json` → `webContentsDebuggingEnabled: false`, `allowMixedContent: false`; พิจารณา `cleartext: false` เมื่อมี HTTPS
  - `./gradlew assembleRelease` → `apksigner verify` ผ่าน
  - **เกณฑ์ผ่าน:** ติดตั้งทับเวอร์ชันเก่าได้ (`adb install -r`) และ `adb shell dumpsys package com.focuspet.app` ไม่มี `DEBUGGABLE`

- [ ] **P1-3 ตารางเรียนหลายห้อง**
  - ตอนนี้ `public/data/timetable.json` เป็นของ ม.6/13 ห้องเดียว **ทุกคนเห็นเหมือนกัน**
  - ย้ายไปเก็บใน DB (ตาราง `timetables` หรือ JSON ต่อ `class_id`) + endpoint `GET /api/timetable` ตามห้องของผู้ใช้ + หน้าจัดการสำหรับแอดมิน
  - **เกณฑ์ผ่าน:** ผู้ใช้ห้องอื่นเห็นตารางของห้องตัวเอง

- [ ] **P1-4 ทะเบียนนักเรียนจริง**
  - เติม `ROSTER` ใน `server/roster.js` หรือย้ายเป็นตาราง `roster(id, name, class_code)` + import จาก CSV ที่ฝ่ายทะเบียนให้
  - นิยามรหัสห้องให้ครบ (ตอนนี้มี `M613` เดียว) และ map `classCode → classes.id`
  - **เกณฑ์ผ่าน:** นักเรียน 5 คนต่างห้องสมัครและได้ห้องถูกต้อง

- [ ] **P1-5 จำกัดสิทธิ์/CORS ให้แคบลง**
  - `access-control-allow-origin: *` ใช้ได้เพราะใช้ Bearer ไม่ใช่คุกกี้ แต่ควรจำกัดเป็น origin ของแอป (`https://localhost`) + โดเมนโรงเรียน
  - เพิ่ม endpoint "ออกจากทุกเครื่อง" (`destroyUserSessions` มีอยู่แล้วใน `server/session.js` — ยังไม่มี route)
  - **เกณฑ์ผ่าน:** เรียก API จาก origin แปลกปลอมถูกปฏิเสธ และปุ่ม logout-all ใช้งานได้

### P2 — ปรับปรุงระยะยาว

- [ ] Rate limiter เก็บใน memory ของ process เดียว → ย้ายไป Redis/SQLite ถ้าจะรันหลาย instance
- [ ] หน้า "ลืมรหัสผ่าน" (ตอนนี้ครู/แอดมินต้องรีเซ็ตให้)
- [ ] Export คะแนนเป็น CSV/เกรดรายวิชา
- [ ] Audit log แบบเก็บยาว + หน้าให้แอดมินดู
- [ ] ผูกคาบในตารางเรียนเข้ากับวิชา → กดคาบแล้วเริ่มโฟกัสวิชานั้นได้เลย (ยังไม่ได้ทำ)
- [ ] สตรีค/โควตารายวันตรวจ `TZ_OFFSET_MINUTES` ให้ตรงกับเวลาโรงเรียนในเทอมพิเศษ
- [ ] PWA offline shell (ตอนนี้ถ้าเซิร์ฟเวอร์ล่ม แอปขึ้น "เชื่อมต่อเซิร์ฟเวอร์ไม่ได้" เฉย ๆ)

---

## 5. กับดักที่เคยเจอ (ประหยัดเวลาคนต่อไป)

**Windows / bash**
- เทอร์มินัลเป็น Git Bash บน Windows → ใช้ `ls/mv/rm/cp`, `/dev/null`, path ด้วย `/`
- คำสั่ง adb ที่มี path แบบ Unix ต้อง `export MSYS_NO_PATHCONV=1` ไม่งั้น path เพี้ยน
- ข้อมูลไทยใน DB จะแสดงเป็นตัวขยะในคอนโซล Windows — เป็นปัญหา **การแสดงผล** ไม่ใช่ข้อมูลเสีย (ตรวจด้วย API/ไฟล์แทน)

**SQLite / WAL**
- สำรองต้องคัดลอกทั้ง `app.db`, `app.db-wal`, `app.db-shm` หรือ `wal_checkpoint(TRUNCATE)` ก่อน ไม่งั้นได้ข้อมูลเก่า
- `node:sqlite` ต้อง Node ≥ 22.5 (มี `DatabaseSync`)

**Capacitor**
- แก้ `public/**` แล้วไม่อัปเดตในแอป → ลืม `npx cap sync android` + build ใหม่
- แอปยิงไป `https://localhost` (androidScheme) → ต้องกรอก IP เซิร์ฟเวอร์เอง และต้องมี Bearer token (คุกกี้ข้ามโดเมนใช้ไม่ได้)
- MIUI/Xiaomi บล็อกการติดตั้ง APK เป็นครั้งคราว → ใช้ `adb install -r` แทนการโหลดผ่าน Chrome

**ADB (Wireless debugging)**
- เครื่องหลุดบ่อยเพราะจอหลับ/ปิด wireless debugging → `adb kill-server && adb start-server` แล้วรอ mDNS ประกาศ, ตรวจ `adb devices`
- จอ 1220×2712: พิกัดจริง = พิกัดภาพตัวอย่าง × 2.358
- `adb exec-out screencap -p > shot.png` บางครั้งได้ 0 byte → `screencap -p /sdcard/s.png` แล้ว `adb pull`
- `input text` พิมพ์ภาษาไทยไม่ได้ → สร้างข้อมูลไทยผ่าน API/curl
- คืนค่าเครื่องหลังทดสอบ: `svc power stayon false`, `settings put system screen_brightness_mode 1`, `screen_off_timeout 60000`

**เกม / ตรรกะ**
- อย่าคำนวณ `wakeAt` ฝั่ง client; เซิร์ฟเวอร์คืน `requiredSeconds` + `wakeAt` มาให้
- `strict` เรื่อง `subjectId`: ต้องเป็นวิชาของห้องผู้ใช้เท่านั้น (มี guard อยู่แล้วใน `routes/game.js`)
- ก่อนแก้กติกา ให้แก้/เพิ่มเทสต์ใน `test/api.test.js` ก่อน แล้วรัน `npm test` ให้ครบ

---

## 6. แนวทางการเขียนโค้ดในโปรเจกต์นี้

- ESM เท่านั้น (`import`/`export`), ไม่มี TypeScript, ไม่มี linter — รักษารูปแบบเดิม (2 spaces, semicolon)
- **ไม่เพิ่ม dependency ใหม่** ถ้าใช้ built-in ได้ (โปรเจกต์ตั้งใจให้ dependency ฝั่งเซิร์ฟเวอร์เป็นศูนย์)
- ข้อความที่ผู้ใช้เห็น = ภาษาไทย, คอมเมนต์ภาษาไทยได้, ชื่อตัวแปร/ฟังก์ชันภาษาอังกฤษ
- ทุก endpoint ใหม่: validate ด้วย helper ใน `server/lib.js` (`str`, `int`, `oneOf`), โยน `HttpError`/`notFound`/`forbidden`, คืน JSON ผ่าน `json()`
- งานที่เปลี่ยนสิทธิ์/คะแนน: เรียก `ctx.audit(...)` ด้วย
- เพิ่ม/แก้ behavior → เพิ่มเทสต์ใน `test/api.test.js` (ใช้ `createApp` + `fetch` กับพอร์ตชั่วคราว)

---

## 7. Definition of Done (Production)

ระบบถือว่า "พร้อม Production" เมื่อครบทุกข้อ:

1. `npm test` ผ่านทั้งหมด และมีเทสต์ครอบ P0-1 (บังคับเปลี่ยนรหัส) + P1-5 (CORS/logout-all)
2. ไม่มีบัญชี/รหัสผ่านตัวอย่างเหลืออยู่ใน DB จริง (`students1..6` ปิดหรือลบ)
3. เข้าใช้งานผ่าน `https://` เท่านั้น, คุกกี้มี `Secure`, `TRUST_PROXY=1` ตั้งถูก
4. เซิร์ฟเวอร์รันเป็น service ที่ restart เองได้ และ `/healthz` ตอบหลังเครื่องรีบูต
5. มี backup รายวัน + ทดสอบกู้คืนสำเร็จอย่างน้อย 1 ครั้ง
6. APK เป็น release ที่เซ็นด้วย keystore ของโรงเรียน, `DEBUGGABLE` ปิด
7. โค้ดอยู่ใน Git พร้อม commit history และ `.gitignore` กันข้อมูล/คีย์
8. มีเอกสารยินยอมผู้ปกครอง + ประกาศความเป็นส่วนตัว + วิธีลบข้อมูลนักเรียน
9. ตารางเรียน/ทะเบียนรองรับทุกห้องที่ใช้จริง (ไม่ใช่ hardcode ม.6/13)
10. มีคนรับผิดชอบดูแลเซิร์ฟเวอร์ชัดเจน (ใครรีสตาร์ต ใครกู้ backup ใครอนุมัติบัญชี)

---

## 8. คำถามที่ต้องตัดสินใจกับเจ้าของโปรเจกต์ก่อนลงมือ

1. จะเปิดใช้เฉพาะในวง LAN โรงเรียน หรือให้เข้าจากบ้านได้ด้วย? (ตัดสินเรื่อง HTTPS/Cloudflare Tunnel)
2. มีเซิร์ฟเวอร์/คอมพิวเตอร์ที่ไม่ sleep ให้ใช้หรือยัง? (ถ้าไม่มี ต้องซื้อ/ขอจากโรงเรียนก่อน P0-4)
3. ใครเป็นเจ้าของ keystore และเก็บที่ไหน?
4. วิชา ม.6/13 ทั้ง 5 ควรอยู่กับครูคนไหน (ตอนนี้ `teacher.pim` ทั้งหมด) และคะแนนต่อขวดเท่าไร
5. จะ import รายชื่อนักเรียนจากไฟล์ของฝ่ายทะเบียนได้ไหม (CSV: รหัส, ชื่อ-นามสกุล, ห้อง)
6. ต้องให้นักเรียนติดตั้งเองหรือให้ครูติดตั้งทีละเครื่อง? (กระทบวิธีแจก APK และคำแนะนำในแอป)

---

## 9. จุดเริ่มที่แนะนำสำหรับคนถัดไป

```bash
git init && git add -A && git commit -m "chore: baseline FocusPet ก่อนขึ้น production"
npm run seed && npm test          # ยืนยันว่า baseline ดี
# แล้วไล่ P0-1 → P0-2 → P0-3 → P0-4 → P0-5 ตามหัวข้อ 4
```

งานที่ให้ผลตอบแทนสูงสุดต่อเวลา: **P0-1 (รหัสผ่าน) + P0-2 (backup) + P1-1 (HTTPS)** — สามอย่างนี้เปลี่ยนสถานะจาก "เดโมในห้อง" เป็น "ใช้ได้จริงทั้งโรงเรียน"
