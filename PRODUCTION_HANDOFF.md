# FocusPet — เอกสารส่งต่อเพื่อทำเป็น Production

> เอกสารนี้เขียนไว้ให้ **เอเจนต์/นักพัฒนาคนถัดไป** อ่านแล้วทำงานต่อได้ทันทีโดยไม่ต้องไล่อ่านทั้งโปรเจกต์
> อัปเดตล่าสุด: 23 พ.ย. 2569 · สถานะ: **พร้อมใช้ในโรงเรียนผ่าน LAN / เหลือ HTTPS + เอกสารลงนาม ก่อนเปิดจากนอกโรงเรียน**

---

## 0. สรุปสถานะ ณ วันส่งต่อ

| ด้าน | สถานะ | หลักฐาน |
| --- | --- | --- |
| ฟีเจอร์หลัก (โฟกัส 10 นาที → ขวด XP → แลกคะแนน) | ✅ ทำงาน | ทดสอบบนเครื่องจริง + เทสต์ |
| ล็อกอินด้วยรหัสประจำตัวนักเรียน | ✅ ทำงาน | `47651` → วัชรพงศ์ นามแสง · ม.6/13 |
| **โหมดอัตโนมัติ / ทำงานเบื้องหลัง** | ✅ ทดสอบบนเครื่องจริงแล้ว | ปิดจอ → ได้ขวดเองตอนครบเวลาโดยไม่ต้องเปิดจอ (`completed · native_ms 61514 · bottles 1`) แล้วต่อรอบถัดไปอัตโนมัติ |
| เทสต์ | ✅ ผ่านทั้งหมด | `npm test` (ดูจำนวนล่าสุดที่ท้ายหัวข้อ 2) |
| แอป Android | ✅ **release เซ็นชื่อแล้ว** | `apksigner verify` ผ่าน v1/v2/v3 · `pkgFlags` ไม่มี `DEBUGGABLE` |
| รหัสผ่านตัวอย่าง | ✅ ไม่เหลือแล้ว | `npm run harden` ปิดบัญชีเดโม 9 บัญชี + สุ่มรหัสใหม่ให้ `admin`/`47651` |
| บังคับเปลี่ยนรหัสครั้งแรก | ✅ ทำงาน | ทุก API ถูกปฏิเสธด้วย `password_change_required` จนกว่าจะตั้งรหัสใหม่ |
| Backup / กู้คืน | ✅ มีและซ้อมแล้ว | `npm run backup` รายวัน · กู้คืนไฟล์สำรองแล้วล็อกอินได้จริง |
| Git repository | ✅ มีแล้ว | commit แรกพร้อม `.gitignore` กันฐานข้อมูล/คีย์ |
| PDPA | ✅ มีเอกสาร + ปุ่มลบข้อมูล | `docs/` + หน้า **ระบบ → บัญชีผู้ใช้ → ลบข้อมูล** |
| ตารางเรียน/ทะเบียนหลายห้อง | ✅ อยู่ในฐานข้อมูลแล้ว | `GET /api/timetable` ตามห้องผู้ใช้ · `npm run import:roster` |
| HTTPS | ⚠️ มีไฟล์ตั้งค่าแล้ว ยังไม่ได้ติดตั้ง | `deploy/Caddyfile`, `deploy/cloudflared-config.yml` |
| รันเป็น service ที่รีสตาร์ตเอง | ⚠️ มีสคริปต์แล้ว ยังไม่ได้ติดตั้งบนเครื่องจริง | `deploy/focuspet.service`, `deploy/install-windows-service.ps1` |
| หนังสือยินยอมที่ลงนามแล้ว | ❌ ยังไม่ได้แจก | `docs/parental-consent.md` (พิมพ์แจกได้เลย) |
| **เซิร์ฟเวอร์จริงบนอินเทอร์เน็ต** | ⚠️ รันอยู่แล้วแต่ยังเป็น HTTP | `http://168.222.20.95:3000` (Windows Server 2016) — ดูหัวข้อ 2.1 |

**คำตัดสิน:** ใช้สอนได้จริงในวง LAN ของโรงเรียน · ก่อนเปิดให้เข้าจากบ้าน ต้องทำ **P1-1 (HTTPS)** และเก็บหนังสือยินยอมให้ครบก่อน

---

## 1. ภาพรวมระบบ

FocusPet คือเว็บแอป + แอป Android (Capacitor) ให้นักเรียน "วางโทรศัพท์แล้วปิดจอ" ระหว่างเรียน 10 นาทีเพื่อรับ 1 ขวด XP แยกตามวิชา แล้วนำขวดไปขอแลกเป็นคะแนนโดยมีครูอนุมัติ

**Stack**
- เซิร์ฟเวอร์: **Node.js ≥ 22.5 (ESM) + `node:http` ล้วน ไม่มี framework และไม่มี dependency ฝั่งเซิร์ฟเวอร์**
- ฐานข้อมูล: **SQLite ผ่าน `node:sqlite`** (built-in) ไฟล์เดียว `data/app.db` โหมด WAL
- หน้าเว็บ: vanilla JS/CSS ไม่มี build step, เสิร์ฟจาก `public/`
- มือถือ: **Capacitor 7** → `android/`, native plugin `ScreenStatePlugin.java` + `FocusService.java` (โหมดอัตโนมัติ)
- ภาษา UI: **ไทยทั้งหมด** ข้อความ error/validation เป็นภาษาไทย

**ไฟล์สำคัญ**

```
server/index.js          bootstrap + graceful shutdown (SIGINT/SIGTERM)
server/app.js            router, security headers, CORS allowlist, static+gzip, rate limit,
                         ประตูบังคับเปลี่ยนรหัสผ่าน, sweeper
server/db.js             openDb (WAL, busy_timeout), migrations v1–v6, tx, dayKey
server/lib.js            HttpError, cookies, clientIp, RateLimiter, sha256, validators,
                         นโยบายรหัสผ่าน (assertStrongPassword/randomPassword)
server/session.js        session token (เก็บเป็น sha256), TTL 30 วัน, destroyUserSessions
server/game.js           กติกาเกม: RULES, streak, wallet, pet state
server/roster.js         ★ ทะเบียนนักเรียน (ตาราง roster + ค่าตั้งต้นในไฟล์)
server/routes/auth.js    register/login/logout/logout-all/roster/meta/password
server/routes/focus.js   start/auto/beat/wake/complete/cancel/active/history/suggest
server/routes/game.js    me/leaderboard/redemptions/pet/*
server/routes/staff.js   teacher + admin endpoints (รวมการย้ายวิชาให้ครูคนอื่น)
server/routes/admin.js   ★ ตารางเรียน, ทะเบียน, บัญชีผู้ใช้, รีเซ็ตรหัส, ลบข้อมูล (PDPA)
public/js/api.js         client + endpoint (base URL, Bearer token, beacon)
public/js/app.js         UI ทั้งหมด (view router แบบ manual) + การ์ดโหมดอัตโนมัติ
public/js/native.js      เรียก Capacitor plugin (screenState + arm/disarm)
public/js/privacy.js     ★ เนื้อหาประกาศความเป็นส่วนตัว (ใช้ทั้งในแอปและ /privacy.html)
public/data/timetable.json  ตัวอย่างรูปแบบตาราง + ตารางสำรองออฟไลน์
scripts/seed.js          seed (idempotent, รหัสผ่านสุ่ม)
scripts/harden.js        ★ ปิดบัญชีเดโม + สุ่มรหัสแทนรหัสตัวอย่าง
scripts/backup.js        ★ สำรองฐานข้อมูล (checkpoint + integrity_check + เก็บ 14 วัน)
scripts/restore.js       ★ กู้คืนไฟล์สำรอง
scripts/import-roster.js ★ นำเข้าทะเบียนจาก CSV
scripts/import-timetable.js ★ นำเข้าตารางเรียนรายห้อง
test/api.test.js         เทสต์เกมหลัก
test/production.test.js  ★ เทสต์งาน production (รหัสผ่าน/CORS/คุกกี้/ตาราง/ทะเบียน/PDPA)
deploy/                  ★ systemd, Windows service, Caddy, Cloudflare Tunnel, runbook
docs/                    ★ เอกสาร PDPA (หนังสือยินยอม/ประกาศ/ขั้นตอนลบข้อมูล)
android/…/ScreenStatePlugin.java  native plugin (วัดเวลาจอดับ) + สะพานโหมดอัตโนมัติ
android/…/FocusService.java       ★ foreground service: เริ่ม/จบรอบเองเบื้องหลัง
android/…/BootReceiver.java       ★ เปิดโหมดอัตโนมัติต่อหลังรีบูต
android/keystore.properties       ค่าเซ็น APK (อยู่ใน .gitignore · keystore จริงอยู่นอก repo)
```

**API ที่มีอยู่**

```
POST /api/auth/register | login | logout | logout-all     GET /api/auth/roster?id=47651
POST /api/auth/password                                    GET /api/meta
POST /api/focus/start | auto | beat | wake | complete | cancel
GET  /api/focus/active | history | suggest
GET  /api/me | /api/leaderboard | /api/redemptions | /api/timetable
POST /api/redemptions | /api/redemptions/:id/cancel | /api/pet/feed | pat | rename
GET  /api/subjects/:id/summary
GET  /api/staff/overview | redemptions | students | sessions | subjects/:id
POST /api/staff/redemptions/:id/decide   PATCH /api/staff/subjects/:id
GET  /api/admin/overview | classes | users | subjects | roster | timetables
POST /api/admin/classes | users | subjects | roster | roster/remove
POST /api/admin/users/:id/disable | password | erase      PATCH /api/admin/users/:id
GET  /api/admin/timetables/:classId   PATCH /api/admin/timetables/:classId
POST /api/admin/timetables/:classId/map
GET  /healthz
```

**ตารางในฐานข้อมูล** (schema version 6)

```
users(id, username, role[student|teacher|admin], display_name, class_id, password_hash,
      disabled, must_change_password, consent_at, password_changed_at, …)
classes(id, name, code, …)              subjects(id, class_id, name, teacher_id, points_per_bottle, …)
roster(student_id, name, class_code, class_name, created_at)        ← ทะเบียนนักเรียน
timetables(class_id, data[JSON], updated_at, updated_by)            ← ตารางเรียนรายห้อง
pets(user_id, name, species, fullness, happiness, …)     xp_ledger / treat_ledger
focus_sessions(id, user_id, subject_id, state[running|completed|failed|cancelled|expired],
               beat_count, native_ms, platform, …)
redemptions(id, user_id, subject_id, bottles, status[pending|approved|rejected|cancelled], …)
auth_sessions(token_hash, user_id, expires_at, last_seen, ip, ua)
audit(id, actor_id, action, meta, created_at)
```

**การยืนยันตัวตน 2 ทาง (สำคัญ)**
- เว็บเบราว์เซอร์ → คุกกี้ `fp_sid` (`HttpOnly; SameSite=Lax; Secure` เมื่อเป็น HTTPS)
- แอป Android (origin `https://localhost`) → ส่ง `client:"android"` ตอน login แล้วได้ `token` กลับมาเก็บใน `localStorage` ใช้เป็น `Authorization: Bearer`
- รหัสผ่าน hash ด้วย scrypt; session เก็บเป็น sha256 ของ token (ถ้า DB หลุด token ใช้ไม่ได้)
- เปลี่ยนรหัสผ่าน = เครื่องอื่นหลุดทั้งหมด · ปุ่ม "ออกจากระบบทุกเครื่อง" อยู่ในเมนูบัญชี (ปุ่ม ↩ มุมขวาบน)

---

## 2. วิธีรัน / ตรวจสอบ (ทำได้ทันที)

```bash
# ติดตั้ง (เฉพาะ capacitor)
npm install

# สร้างห้อง ม.6/13 + 5 วิชา + ทะเบียน + ตารางเรียน + บัญชี admin (idempotent)
npm run seed          # รหัสผ่านสุ่มจะถูกพิมพ์ออกและเขียนลง data/initial-credentials.txt

# ฐานข้อมูลเก่าที่ยังมีรหัสตัวอย่าง → ปิดบัญชีเดโมและสุ่มรหัสใหม่
npm run harden -- --dry-run
npm run harden

# รัน
npm start                      # http://localhost:3000
curl http://localhost:3000/healthz

# เทสต์ (ต้องผ่านทั้งหมด 0 fail)
npm test
```

**บัญชีในฐานข้อมูลตอนนี้ (หลัง `npm run harden`)**

| username | รหัสผ่าน | สถานะ |
| --- | --- | --- |
| `admin` | สุ่มใหม่แล้ว — ดู `data/rotated-credentials.txt` | ต้องเปลี่ยนรหัสตอนเข้าครั้งแรก |
| `47651` | สุ่มใหม่แล้ว — ดูไฟล์เดียวกัน (ทดสอบบนเครื่องจริงแล้วเปลี่ยนเป็นรหัสของเจ้าตัว) | ต้องเปลี่ยนรหัสตอนเข้าครั้งแรก |
| `student1…6`, `teacher.pim/nat/kai` | — | **ปิดบัญชีแล้ว** (`disabled = 1`) |

> 🔐 `data/rotated-credentials.txt` และ `data/initial-credentials.txt` อยู่ใน `.gitignore`
> **แจกรหัสให้เจ้าตัวแล้วลบไฟล์ทิ้ง**

### 2.1 เซิร์ฟเวอร์ที่ติดตั้งไว้แล้ว (Windows Server 2016 · 168.222.20.95)

| รายการ | ค่า |
| --- | --- |
| ที่อยู่ | `http://168.222.20.95:3000` (เข้าได้จากอินเทอร์เน็ต) |
| โฟลเดอร์ | `C:ocuspet` · ฐานข้อมูล `C:ocuspet\datapp.db` · log `C:ocuspet\logs\` |
| Node | v22.23.5 (ติดตั้งใหม่ทับ v18 เดิม) |
| รันเป็น | Scheduled Task ชื่อ `FocusPet` (รันตอนบูต หน่วง 30 วินาที) + `FocusPet-Backup` ทุกวัน 22:00 |
| เข้าไปจัดการ | `ssh Administrator@168.222.20.95` (ติดตั้งคีย์ของเครื่องพัฒนาไว้แล้วใน `administrators_authorized_keys`) |
| บัญชีแอดมินของแอป | `admin` / รหัสจาก seed — **ต้องเปลี่ยนตอนล็อกอินครั้งแรก** |

คำสั่งที่ใช้บ่อย (รันผ่าน ssh):

```powershell
Get-ScheduledTask FocusPet                     # ดูสถานะ
Stop-ScheduledTask FocusPet; Start-ScheduledTask FocusPet    # รีสตาร์ต (ใช้หลังอัปโค้ด)
Get-Content -Tail 50 C:ocuspet\logsocuspet-$(Get-Date -Format yyyyMMdd -ErrorAction SilentlyContinue).log
cd C:ocuspet; npm run backup                  # สำรองเดี๋ยวนี้
```

อัปเดตโค้ดจากเครื่องพัฒนา:

```bash
git archive --format=zip -o /tmp/focuspet.zip HEAD
scp /tmp/focuspet.zip Administrator@168.222.20.95:C:/Windows/Temp/focuspet.zip
# แล้วบนเซิร์ฟเวอร์: หยุด task → ลบโฟลเดอร์ server/public/scripts/test/deploy/docs → Expand-Archive -Force → npm ci --omit=dev → start task
```

> ⚠️ **สามข้อที่ต้องแก้ก่อนให้นักเรียนใช้จริงบนเครื่องนี้**
> 0. ~~`TEST_MODE=1`~~ **ปิดแล้ว** (23 พ.ย. 2569 23:3x) — `/api/meta` คืน `testMode:false` และ endpoint ทดสอบตอบ 403
> 1. **ยังเป็น HTTP ล้วน** — รหัสผ่านและโทเคนวิ่งผ่านอินเทอร์เน็ตแบบไม่เข้ารหัส ต้องใส่ HTTPS ก่อน
>    (ทางที่ง่ายที่สุด: Cloudflare Tunnel บนเซิร์ฟเวอร์เครื่องนี้ ไม่ต้องเปิดพอร์ตเพิ่ม และได้ใบรับรองฟรี)
> 2. เปิดโหมดทดสอบชั่วคราวได้ด้วย `[Environment]::SetEnvironmentVariable('TEST_MODE','1','Machine')` แล้วรีสตาร์ต task
>    (อย่าลืมปิดกลับเป็น `'0'` — เปิดค้างไว้ = ใครล็อกอินได้ก็ย่นรอบเหลือ 20 วินาที)
> 3. **Windows Firewall โปรไฟล์ Public/Private ปิดอยู่** และพอร์ต `3389` (RDP), `445` (SMB), `22` เปิดสู่อินเทอร์เน็ต
>    ควรจำกัดด้วย firewall ให้เหลือเท่าที่จำเป็นก่อนเก็บข้อมูลเด็กจริงไว้บนเครื่องนี้

**สภาพแวดล้อม**

```
PORT=3000  HOST=0.0.0.0  DB_PATH=data/app.db  TZ_OFFSET_MINUTES=420
TRUST_PROXY=1        # เปิดเฉพาะเมื่ออยู่หลัง reverse proxy ที่ควบคุมได้
LOG_REQUESTS=0       # ปิด log รายคำขอ
ALLOWED_ORIGINS=     # โดเมนเพิ่มเติมที่เรียก API ข้ามโดเมนได้ (คั่นด้วย ,)
TEST_MODE=           # ห้ามตั้งบนเครื่องจริง · 1 = เปิดเมนูทดสอบ (ย่นรอบโฟกัส/จบรอบทันที)
AUTO_REQUIRE_CLASS=  # ค่าตั้งต้นเปิด · โหมดอัตโนมัติเริ่มรอบเฉพาะในคาบเรียน (0 = ปล่อยให้เก็บนอกคาบ)
BACKUP_DIR=backups   BACKUP_KEEP_DAYS=14
```

**แอป Android (release)**

```bash
npx cap sync android
cd android
export JAVA_HOME="/c/Program Files/Android/Android Studio/jbr"   # ต้องเป็น JDK 21
./gradlew assembleRelease
# ผลลัพธ์: android/app/build/outputs/apk/release/app-release.apk

export MSYS_NO_PATHCONV=1
"$ANDROID_HOME/build-tools/36.1.0/apksigner.bat" verify --verbose app/build/outputs/apk/release/app-release.apk
adb install -r app/build/outputs/apk/release/app-release.apk
adb shell dumpsys package com.focuspet.app | grep pkgFlags        # ต้องไม่มี DEBUGGABLE
```

ในแอปต้องกรอก "ที่อยู่เซิร์ฟเวอร์" เช่น `192.168.100.8:3000` (เก็บใน `localStorage['focuspet.server']`)
⚠️ แก้ไฟล์ใน `public/` แล้ว **ต้อง** `cap sync` + build + ติดตั้งใหม่ ไม่ใช่แค่ refresh

---

## 3. สิ่งที่ทำงานแล้ว — อย่าทำพัง

1. **กติกาเกมตัดสินฝั่งเซิร์ฟเวอร์เท่านั้น** — เซิร์ฟเวอร์คำนวณจาก `started_at` / `last_beat_at` / `wake_at` / `native_ms` ไม่เชื่อเวลาที่ client ส่งมา
2. **ตรวจจับการโกง**: heartbeat ขาดช่วง, เปิดจอก่อนครบ 10 นาที (`/api/focus/wake` ก่อน `wake_at`), สลับแอประหว่างโฟกัส, native screen state
   เวลาที่ใช้ตัดสินคือ `min(ช่วงที่เซิร์ฟเวอร์วัดได้, nativeMs + 12 วินาที)` — ส่ง `nativeMs` เกินจริงก็ไม่ช่วย
3. **ชื่อ-ห้องมาจากทะเบียนเสมอ** (ตาราง `roster`) — ฝั่ง client แก้ชื่อไม่ได้, รหัสที่ไม่อยู่ในทะเบียนสมัครไม่ได้ (`roster_not_found`)
   ถ้าตาราง `roster` ว่าง จะ fallback ไปใช้ค่าตั้งต้นใน `server/roster.js` (พอมีข้อมูลในตารางแล้วจะไม่ fallback อีก)
4. **Cookie flags / CSP / path traversal guard / rate limit** มีอยู่แล้วใน `server/app.js` + `server/lib.js` — ถ้าแก้ static server ต้องคง guard `file.startsWith(PUBLIC_DIR + sep)`
5. **ประตูบังคับเปลี่ยนรหัสผ่าน** (`PASSWORD_GATE_ALLOW` ใน `server/app.js`) — เพิ่ม endpoint ใหม่เข้ารายการนี้เฉพาะที่จำเป็นต่อการเปลี่ยนรหัสจริง ๆ
6. **CORS เป็น allowlist แล้ว** — origin นอกรายการถูกปฏิเสธด้วย 403 `origin_not_allowed`
   ถ้าย้ายโดเมน ต้องตั้ง `ALLOWED_ORIGINS` ไม่งั้นแอป/เว็บจะเรียก API ไม่ได้
7. **สลับแท็บในหน้า "ตารางเรียน" ได้** — `viewTimetable()` ต้องลงทะเบียน `on('nav')` และ `on('logout')` ทุกครั้งที่สร้าง view ใหม่ (เคยพลาดแล้วทำปุ่มตายทั้งหน้า)
8. **`scripts/seed.js` ต้อง idempotent** — รันซ้ำต้องไม่สร้างห้อง/วิชาซ้ำ และไม่ลบข้อมูลเดิม
9. **ข้อความ UI เป็นภาษาไทย** — ห้ามแปลเป็นอังกฤษ และห้ามใช้ `adb input text` พิมพ์ไทย (พิมพ์ไม่ได้ ให้สร้างผ่าน API/curl ที่เป็น UTF-8)
10. **`TEST_MODE` ต้องปิดบนเครื่องจริง** — เปิดแล้วนักเรียนย่นรอบเหลือ 20 วินาทีและกด "จบรอบทันที" ได้
    ตรวจด้วย `curl -s http://<host>/api/meta | grep testMode` ต้องได้ `false`
11. **โหมดอัตโนมัติกับการกดเริ่มเองใช้พร้อมกันไม่ได้** — ตอน armed การ์ดจะซ่อนปุ่ม "เริ่มโฟกัส" และ `checkActiveSession()` จะไม่เปิดจอโหมดหลับทับเซสชันของ service

---

## 4. งานที่ต้องทำต่อ — เรียงตามลำดับความสำคัญ

### ✅ เสร็จแล้วในรอบนี้ (เก็บไว้เป็นหลักฐาน)

- **P0-1 รหัสผ่าน** — migration `must_change_password`, ประตูกั้น API, รายการรหัสต้องห้าม, รีเซ็ตรหัสโดยแอดมิน (ได้รหัสชั่วคราว), `npm run harden`
- **P0-2 Backup** — `npm run backup` (checkpoint → คัดลอก → `integrity_check` → ลบไฟล์เกิน 14 วัน) และ `npm run restore` ซ้อมกู้คืนสำเร็จแล้ว
- **P0-3 Git** — repo + `.gitignore` + `.gitattributes`
- **P0-5 PDPA** — ติ๊กยินยอมตอนสมัคร, ประกาศในแอป + `/privacy.html`, เอกสารใน `docs/`, ปุ่มลบข้อมูลของแอดมิน (`POST /api/admin/users/:id/erase`)
- **P1-2 APK release** — เซ็นด้วย keystore นอก repo, `debuggable false`, `webContentsDebuggingEnabled false`, ติดตั้งทับได้
- **P1-3 ตารางเรียนหลายห้อง** — ตาราง `timetables` + `GET /api/timetable` + `npm run import:timetable`
- **P1-4 ทะเบียนนักเรียน** — ตาราง `roster` + `npm run import:roster` (CSV) + หน้าแอดมิน
- **P1-5 CORS/logout-all** — allowlist + `POST /api/auth/logout-all` + เมนูบัญชีในแอป
- **โหมดอัตโนมัติ** — `FocusService` (foreground service) + `BootReceiver` + `POST /api/focus/auto`

### P0 — เหลืออยู่

- [ ] **P0-4 รันแบบ service ที่ไม่ตายเมื่อปิดฝาเครื่อง** *(มีไฟล์พร้อมแล้ว เหลือติดตั้งบนเครื่องจริง)*
  - Linux: `sudo cp deploy/focuspet.service /etc/systemd/system/` → `systemctl enable --now focuspet`
  - Windows: `pwsh -File deploy/install-windows-service.ps1` (สร้าง task `FocusPet` + `FocusPet-Backup`) แล้ว `powercfg /change standby-timeout-ac 0`
  - **เกณฑ์ผ่าน:** ปิด SSH/หน้าจอ แล้ว `/healthz` ยังตอบหลัง 10 นาที และรีบูตแล้วขึ้นเอง

- [ ] **P0-5b เก็บหนังสือยินยอมที่ลงนามแล้ว** *(เอกสารพร้อมพิมพ์)*
  - พิมพ์ `docs/parental-consent.md` (เติมชื่อโรงเรียน/ครูผู้ดูแล/ช่องทางติดต่อก่อน) แจกและเก็บคืนให้ครบทุกคนที่ใช้งาน
  - **เกณฑ์ผ่าน:** มีแฟ้มหนังสือยินยอมของนักเรียนทุกคนที่มีบัญชีในระบบ

### P1 — ก่อนเปิดให้เข้าจากนอกโรงเรียน

- [ ] **P1-1 HTTPS + reverse proxy** *(ไฟล์ตั้งค่าพร้อม)*
  - `deploy/Caddyfile` (ใบรับรองอัตโนมัติ) หรือ `deploy/cloudflared-config.yml` ถ้าไม่มี IP สาธารณะ
  - ตั้ง `TRUST_PROXY=1` **หลัง** วาง proxy เท่านั้น และตั้ง `ALLOWED_ORIGINS=https://<โดเมน>`
  - **เกณฑ์ผ่าน:** `curl -i https://… | grep -i set-cookie` เห็น `Secure`, `http://` redirect ไป https, ไม่มี warning ใบรับรอง

- [ ] **P1-6 ผูกคาบเรียนเข้ากับวิชาให้ครบ** (ทำให้โหมดอัตโนมัติเลือกวิชาได้ตรงทุกคาบ)
  - `POST /api/admin/timetables/:classId/map` ใส่ map จากรหัสวิชาในตาราง (เช่น `ค33202`) → `subjects.id`
  - คาบที่ยังไม่ได้ผูก โหมดอัตโนมัติจะใช้วิชาที่เพิ่งเก็บล่าสุดแทน
  - **เกณฑ์ผ่าน:** `GET /api/focus/suggest` ระหว่างคาบคืน `source: "timetable"` และวิชาตรงกับตาราง

### P2 — ปรับปรุงระยะยาว

- [ ] Rate limiter เก็บใน memory ของ process เดียว → ย้ายไป Redis/SQLite ถ้าจะรันหลาย instance
- [ ] หน้า "ลืมรหัสผ่าน" (ตอนนี้ครู/แอดมินต้องรีเซ็ตให้ผ่านหน้า **ระบบ**)
- [ ] Export คะแนนเป็น CSV/เกรดรายวิชา
- [ ] หน้าแอดมินสำหรับดู audit log ย้อนหลังแบบเต็ม (ตอนนี้โชว์ 50 รายการล่าสุด)
- [ ] หน้าแอดมินสำหรับแก้ตารางเรียน/ผูกวิชาแบบมี UI (ตอนนี้ทำผ่าน API/สคริปต์)
- [ ] PWA offline shell (ตอนนี้ถ้าเซิร์ฟเวอร์ล่ม แอปขึ้น "เชื่อมต่อเซิร์ฟเวอร์ไม่ได้" เฉย ๆ)

---

## 5. กับดักที่เคยเจอ (ประหยัดเวลาคนต่อไป)

**Windows / bash**
- เทอร์มินัลเป็น Git Bash บน Windows → ใช้ `ls/mv/rm/cp`, `/dev/null`, path ด้วย `/`
- คำสั่ง adb ที่มี path แบบ Unix ต้อง `export MSYS_NO_PATHCONV=1` ไม่งั้น path เพี้ยน
- ข้อมูลไทยใน DB จะแสดงเป็นตัวขยะในคอนโซล Windows — เป็นปัญหา **การแสดงผล** ไม่ใช่ข้อมูลเสีย (ตรวจด้วย API/ไฟล์แทน)
- **แต่ถ้าเขียนข้อมูลไทยผ่านคอนโซล/คำสั่งที่ไม่ใช่ UTF-8 ข้อมูลจะพังจริง** — เคยเจอชื่อสัตว์เลี้ยงกลายเป็น `U+FFFD` 4 ตัว
  ตอนนี้ `str()` ใน `server/lib.js` ปฏิเสธข้อความที่มี `U+FFFD` แล้ว (`invalid_encoding`) · ส่ง JSON ไทยด้วย `curl --data-binary @ไฟล์.json`
- **โลเคล th-TH ทำให้ `Get-Date -Format yyyyMMdd` ได้ปี พ.ศ.** (`25691123`) — สคริปต์ PowerShell ใน `deploy/` จึงบังคับใช้ `InvariantCulture`

**SQLite / WAL**
- สำรองต้องคัดลอกทั้ง `app.db`, `app.db-wal`, `app.db-shm` หรือ `wal_checkpoint(TRUNCATE)` ก่อน ไม่งั้นได้ข้อมูลเก่า (`scripts/backup.js` ทำให้แล้ว)
- `node:sqlite` ต้อง Node ≥ 22.5 (มี `DatabaseSync`)

**Capacitor / Gradle**
- แก้ `public/**` แล้วไม่อัปเดตในแอป → ลืม `npx cap sync android` + build ใหม่
- **ต้อง build ด้วย JDK 21** → `export JAVA_HOME="/c/Program Files/Android/Android Studio/jbr"`
  ถ้าใช้ JDK 17 จะได้ `error: invalid source release: 21`
- ต้องมี `android/local.properties` ที่มี `sdk.dir` (ไฟล์อยู่ใน `.gitignore` — เครื่องใหม่ต้องสร้างเอง)
  เขียนเป็น `sdk.dir=C\:/Users/<user>/AppData/Local/Android/Sdk` (escape `:` และใช้ `/`)
- debug build มี `applicationIdSuffix .debug` แล้ว ติดตั้งคู่กับ release ได้ แต่ถ้าเครื่องยังมี debug รุ่นเก่า (ก่อนเพิ่ม suffix) ที่ใช้ `com.focuspet.app`
  ต้อง `adb uninstall com.focuspet.app` ก่อน ไม่งั้นติดตั้ง release ไม่ได้ (ลายเซ็นคนละตัว)
- แอปยิงไป `https://localhost` (androidScheme) → ต้องกรอก IP เซิร์ฟเวอร์เอง และต้องมี Bearer token
  `allowMixedContent` ยังต้องเป็น `true` ตราบใดที่เซิร์ฟเวอร์เป็น `http://` (WebView จะบล็อกคำขอข้ามโปรโตคอล)
- `navigator.sendBeacon` แนบ `Authorization` ไม่ได้ → ใช้ `beacon()` ใน `public/js/api.js` ที่สลับไปใช้ `fetch(keepalive)` เมื่อมี token
- **`PowerManager.isInteractive()` เชื่อไม่ได้ตอนจอเพิ่งดับ** — เครื่องทดสอบรายงาน `interactive=true` ในวินาทีที่ได้ `ACTION_SCREEN_OFF`
  `FocusService` จึงยึดสถานะจาก broadcast (`screenOff`) เป็นหลัก
- โทรศัพท์จริงมีแอปอื่นปลุกจอเองบ่อย (แจ้งเตือน/AOD/ยกเครื่องขึ้น) ทำให้ขวดแตกทั้งที่นักเรียนไม่ได้แตะ
  จึงมี **ช่วงผ่อนผัน 5 วินาที** เมื่อจอติดขณะเครื่องยังล็อกอยู่ (ปลดล็อกจริง = ตื่นทันที ไม่ผ่อนผัน)
- เวลาทดสอบโหมดอัตโนมัติ ให้เปิดห้ามรบกวน (`adb shell settings put global zen_mode 1`) และอย่าแตะเครื่อง
  ไม่งั้นแจ้งเตือนจะปลุกจอแล้วขวดแตกก่อนครบเวลา (อย่าลืมคืนค่าเป็น 0)
- `adb shell input keyevent 26` เป็นปุ่ม **สลับ** เปิด/ปิดจอ — ถ้าจอดับอยู่แล้วจะกลายเป็นเปิดจอ ตรวจสถานะก่อนเสมอ
- `startForegroundService` คืนค่าทันที อย่าอ่าน SharedPreferences ต่อแล้วคาดว่า service เขียนค่าแล้ว
  (`ScreenStatePlugin.arm()` จึงเขียน `armed/baseUrl/token` ลง prefs เองก่อนสตาร์ต)

**ADB (Wireless debugging)**
- เครื่องหลุดบ่อยเพราะจอหลับ/ปิด wireless debugging → `adb kill-server && adb start-server` แล้วรอ mDNS ประกาศ, ตรวจ `adb devices`
- จอ 1220×2712: พิกัดจริง = พิกัดภาพตัวอย่าง × 1.356 (เมื่อย่อภาพเป็นกว้าง 900)
- `adb exec-out screencap -p > shot.png` บางครั้งได้ 0 byte → `screencap -p /sdcard/s.png` แล้ว `adb pull`
- `screencap` คืนภาพขนาดคงที่ ~18 KB (ภาพดำ) เมื่อจอล็อกอยู่หรือแถบแจ้งเตือนเปิดค้าง — ปลดล็อกก่อนค่อยจับภาพ
- `input text` พิมพ์ภาษาไทยไม่ได้ → สร้างข้อมูลไทยผ่าน API/curl
- `input keyevent 111` (ESC) บางคีย์บอร์ดจะพิมพ์อักขระแปลกลงช่องแทนที่จะปิดคีย์บอร์ด — ตรวจค่าในช่องก่อนกดต่อ
- คืนค่าเครื่องหลังทดสอบ: `svc power stayon false`, `settings put system screen_brightness_mode 1`, `screen_off_timeout 60000`

**เกม / ตรรกะ**
- อย่าคำนวณ `wakeAt` ฝั่ง client; เซิร์ฟเวอร์คืน `requiredSeconds` + `wakeAt` มาให้
- `strict` เรื่อง `subjectId`: ต้องเป็นวิชาของห้องผู้ใช้เท่านั้น (มี guard อยู่แล้วใน `routes/game.js`)
- ก่อนแก้กติกา ให้แก้/เพิ่มเทสต์ใน `test/api.test.js` หรือ `test/production.test.js` ก่อน แล้วรัน `npm test` ให้ครบ

---

## 6. แนวทางการเขียนโค้ดในโปรเจกต์นี้

- ESM เท่านั้น (`import`/`export`), ไม่มี TypeScript, ไม่มี linter — รักษารูปแบบเดิม (2 spaces, semicolon)
- **ไม่เพิ่ม dependency ใหม่** ถ้าใช้ built-in ได้ (โปรเจกต์ตั้งใจให้ dependency ฝั่งเซิร์ฟเวอร์เป็นศูนย์)
- ข้อความที่ผู้ใช้เห็น = ภาษาไทย, คอมเมนต์ภาษาไทยได้, ชื่อตัวแปร/ฟังก์ชันภาษาอังกฤษ
- ทุก endpoint ใหม่: validate ด้วย helper ใน `server/lib.js` (`str`, `int`, `oneOf`), โยน `HttpError`/`notFound`/`forbidden`, คืน JSON ผ่าน `json()`
- งานที่เปลี่ยนสิทธิ์/คะแนน/ข้อมูลส่วนบุคคล: เรียก `ctx.audit(...)` ด้วย
- เพิ่ม/แก้ behavior → เพิ่มเทสต์ (ใช้ `createApp` + `fetch` กับพอร์ตชั่วคราว)
- แก้ข้อความประกาศความเป็นส่วนตัว → แก้ที่ `public/js/privacy.js` ที่เดียว (หน้า `/privacy.html` ใช้ไฟล์เดียวกัน) แล้วอย่าลืมอัปเดต `docs/privacy-notice.md` ให้ตรงกัน

---

## 7. Definition of Done (Production)

| # | เกณฑ์ | สถานะ |
| --- | --- | --- |
| 1 | `npm test` ผ่านทั้งหมด และมีเทสต์ครอบ P0-1 + P1-5 | ✅ |
| 2 | ไม่มีบัญชี/รหัสผ่านตัวอย่างเหลืออยู่ใน DB จริง | ✅ (`npm run harden`) |
| 3 | เข้าใช้งานผ่าน `https://` เท่านั้น, คุกกี้มี `Secure`, `TRUST_PROXY=1` ตั้งถูก | ⚠️ ไฟล์พร้อม ยังไม่ติดตั้ง |
| 4 | เซิร์ฟเวอร์รันเป็น service ที่ restart เองได้ และ `/healthz` ตอบหลังเครื่องรีบูต | ⚠️ สคริปต์พร้อม ยังไม่ติดตั้ง |
| 5 | มี backup รายวัน + ทดสอบกู้คืนสำเร็จอย่างน้อย 1 ครั้ง | ✅ กู้คืนสำเร็จแล้ว · เหลือตั้ง schedule |
| 6 | APK เป็น release ที่เซ็นด้วย keystore ของโรงเรียน, `DEBUGGABLE` ปิด | ✅ (keystore ปัจจุบันอยู่ที่ `C:/Users/kongw/.focuspet-keys/`) |
| 7 | โค้ดอยู่ใน Git พร้อม commit history และ `.gitignore` กันข้อมูล/คีย์ | ✅ |
| 8 | มีเอกสารยินยอมผู้ปกครอง + ประกาศความเป็นส่วนตัว + วิธีลบข้อมูลนักเรียน | ✅ เอกสารพร้อม · เหลือเก็บลายเซ็น |
| 9 | ตารางเรียน/ทะเบียนรองรับทุกห้องที่ใช้จริง | ✅ โครงสร้างพร้อม · เหลือ import ข้อมูลจริง |
| 10 | มีคนรับผิดชอบดูแลเซิร์ฟเวอร์ชัดเจน | ❌ ต้องตกลงกับโรงเรียน |

---

## 8. คำถามที่ต้องตัดสินใจกับเจ้าของโปรเจกต์

1. ~~จะเปิดเฉพาะ LAN หรือให้เข้าจากบ้าน?~~ → **ตัดสินแล้ว: เซิร์ฟเวอร์อยู่บนโฮสต์ที่มีดิสก์ถาวร (Render/Fly.io/เครื่องโรงเรียน) ไม่ใช่ Vercel**
2. มีเครื่อง/บัญชีโฮสต์ที่จะใช้จริงหรือยัง? (ต้องรู้ก่อนทำ P0-4 และ P1-1)
3. **keystore**: ตอนนี้สร้างไว้ที่ `C:/Users/kongw/.focuspet-keys/focuspet-release.jks` (รหัสอยู่ใน `android/keystore.properties`)
   ต้องตัดสินใจว่าโรงเรียนจะถือไฟล์นี้เองไหม และสำรองไว้ที่ไหนอีกอย่างน้อย 1 ที่ — **หาย = อัปเดตแอปทับเวอร์ชันเดิมไม่ได้อีกเลย**
4. วิชา ม.6/13 ทั้ง 5 ตอนนี้ผูกกับบัญชี `admin` (เพราะครูตัวอย่างถูกปิด) — ต้องสร้างบัญชีครูจริงแล้วย้ายวิชาด้วย
   `PATCH /api/staff/subjects/:id` (`{ "teacherId": <id> }`) และกำหนดคะแนนต่อขวดให้ตรงกับที่ตกลงกัน
5. จะ import รายชื่อนักเรียนจากไฟล์ของฝ่ายทะเบียนได้ไหม (CSV: รหัส, ชื่อ-นามสกุล, รหัสห้อง, ชื่อห้อง)
6. ต้องให้นักเรียนติดตั้งเองหรือให้ครูติดตั้งทีละเครื่อง? (กระทบวิธีแจก APK)

---

## 9. จุดเริ่มที่แนะนำสำหรับคนถัดไป

```bash
npm install && npm test            # ยืนยันว่า baseline ดี
npm run backup                     # สำรองก่อนแตะอะไรทั้งนั้น
git log --oneline                  # ดูว่ารอบที่แล้วทำอะไรไว้
cat deploy/README.md               # ขั้นตอนติดตั้งจริงทีละขั้น
```

งานที่ให้ผลตอบแทนสูงสุดต่อเวลาตอนนี้: **P0-4 (ติดตั้งเป็น service) → P1-1 (HTTPS) → P1-6 (ผูกคาบเข้ากับวิชา)**
สามอย่างนี้เปลี่ยนสถานะจาก "ใช้ได้ในห้องเรียน" เป็น "ใช้ได้ทั้งโรงเรียนและเข้าจากบ้านได้"
