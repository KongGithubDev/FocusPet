# ขึ้น Render ทีละขั้น (ให้เข้าใช้งานจากนอกโรงเรียนได้)

เอกสารนี้พาไปจากเครื่องที่รันอยู่ตอนนี้ → เว็บที่เข้าได้จากทุกที่ด้วย `https://<ชื่อ>.onrender.com`
ไฟล์ตั้งค่าอยู่ที่ [`render.yaml`](../render.yaml) แล้ว Render จะอ่านเอง

---

## 0. เรื่องที่ต้องรู้ก่อนเริ่ม (อ่านให้จบก่อนจ่ายเงิน)

| เรื่อง | ความจริง |
| --- | --- |
| แผนฟรีของ Render | **ติดดิสก์ถาวรไม่ได้** → ไฟล์ `app.db` หายทุกครั้งที่ deploy/รีสตาร์ต ใช้เก็บข้อมูลจริงไม่ได้ |
| แผนที่ใช้ได้ | **Starter** ($7/เดือน) + ดิสก์ 1 GB ($0.25/เดือน) ≈ **$7.25/เดือน** (~250 บาท) |
| ข้อมูลนักเรียน | จะไปอยู่บนเซิร์ฟเวอร์ของผู้ให้บริการต่างประเทศ (สิงคโปร์) — ต้องระบุเรื่องนี้ในประกาศความเป็นส่วนตัวและแจ้งผู้ปกครอง |
| ทางเลือกฟรี | รันบนเครื่องของโรงเรียนแล้วเปิดทางด้วย **Cloudflare Tunnel** (ดู [`cloudflared-config.yml`](cloudflared-config.yml)) — ฟรี ได้ HTTPS และ **ข้อมูลยังอยู่ในโรงเรียน** |

> ถ้ายังไม่แน่ใจเรื่องค่าใช้จ่าย ให้ใช้ Cloudflare Tunnel ไปก่อน เปลี่ยนมาใช้ Render ทีหลังได้ตลอด
> (ย้ายแค่ไฟล์ `data/app.db` ไฟล์เดียว)

---

## 1. เอาโค้ดขึ้น GitHub (repo แบบ **ส่วนตัว** เท่านั้น)

repo นี้มีชื่อ-นามสกุลและรหัสประจำตัวนักเรียนจริงอยู่ใน `server/roster.js` และเอกสารใน `docs/`
**ห้ามตั้งเป็น public**

```bash
# 1) สร้าง repo ส่วนตัวชื่อ focuspet ที่ https://github.com/new  (เลือก Private, ไม่ต้องติ๊ก README)
# 2) ที่เครื่องนี้
cd "C:/Users/kongw/OneDrive/Documents/PROJECT/Surajit/Game Point While Study"
git branch -M main
git remote add origin https://github.com/<ชื่อผู้ใช้>/focuspet.git
git push -u origin main
```

ตรวจก่อน push ว่าไม่มีอะไรหลุด (ต้องไม่มีผลลัพธ์):

```bash
git ls-files | grep -iE "app\.db|credentials|keystore\.properties|local\.properties|\.jks$"
```

---

## 2. สร้าง service ที่ Render

1. สมัคร/เข้า <https://dashboard.render.com> → **New** → **Blueprint**
2. เชื่อมบัญชี GitHub แล้วเลือก repo `focuspet`
3. Render อ่าน `render.yaml` เอง จะเห็นรายการ: web service `focuspet` + disk `focuspet-data` 1 GB
4. กด **Apply** แล้วรอ build (ครั้งแรกประมาณ 2–4 นาที)
5. ถ้าถูกถามเรื่องแผน ให้เลือก **Starter** — แผนฟรีจะติดดิสก์ไม่ได้และ deploy ไม่ผ่าน

---

## 3. เตรียมฐานข้อมูลครั้งแรก

ฐานข้อมูลบน Render เริ่มจาก **ว่างเปล่า** (ไฟล์ `data/app.db` ของเครื่องนี้ไม่ได้อยู่ใน git)

เปิด **Shell** ของ service ใน Render แล้วรันตามลำดับ:

```bash
node scripts/seed.js        # สร้างห้อง ม.6/13 + 5 วิชา + ทะเบียนตั้งต้น + ตารางเรียน + บัญชี admin
                            # ← จดรหัสผ่าน admin ที่พิมพ์ออกมาทันที แล้วเปลี่ยนตอนล็อกอินครั้งแรก
node scripts/import-roster.js <ไฟล์.csv>     # ถ้ามีรายชื่อจริงทั้งห้อง
```

**อยากย้ายข้อมูลเดิมจากเครื่องนี้ไปด้วย** (นักเรียนไม่ต้องสมัครใหม่):

```bash
# ที่เครื่องนี้ — ทำสำเนาที่สะอาดก่อน แล้วแปลงเป็น base64
npm run backup
powershell -Command "[Convert]::ToBase64String([IO.File]::ReadAllBytes('backups\app-YYYYMMDD-HHmm.db'))" > db.b64
# เปิดไฟล์ db.b64 คัดลอกข้อความทั้งก้อน แล้วใน Shell ของ Render:
#   cat > /var/data/db.b64   (วางข้อความ แล้วกด Ctrl-D)
#   base64 -d /var/data/db.b64 > /var/data/app.db && rm /var/data/db.b64
#   แล้วกด Restart service
```

---

## 4. ตั้งค่าให้ครบหลัง deploy

ที่หน้า service → **Environment**:

| ตัวแปร | ค่าที่ต้องเป็น |
| --- | --- |
| `ALLOWED_ORIGINS` | `https://<ชื่อ>.onrender.com` (ตอนสร้าง blueprint ยังไม่รู้ชื่อ จึงต้องมาเติมเอง) |
| `TEST_MODE` | `1` ระหว่างทดลอง · **เปลี่ยนเป็น `0` ก่อนให้นักเรียนใช้จริง** |

ตรวจผล:

```bash
curl -s https://<ชื่อ>.onrender.com/healthz            # {"ok":true,...}
curl -s https://<ชื่อ>.onrender.com/api/meta           # ดู "testMode" ว่าตรงกับที่ตั้งใจ
curl -i -s -X POST https://<ชื่อ>.onrender.com/api/auth/login \
  -H 'content-type: application/json' -d '{"username":"admin","password":"<รหัสจาก seed>"}' \
  | grep -i set-cookie                                 # ต้องเห็นธง Secure
```

---

## 5. ชี้แอป Android ไปที่โดเมนใหม่

ในแอป → ปุ่ม **เซิร์ฟเวอร์: …** ที่หน้าเข้าสู่ระบบ (หรือถอนแอปแล้วติดตั้งใหม่)
ใส่ `https://<ชื่อ>.onrender.com`

- ไม่ต้อง build APK ใหม่ ที่อยู่เซิร์ฟเวอร์เก็บอยู่ใน `localStorage` ของแอป
- เป็น HTTPS แล้ว คุกกี้จะได้ธง `Secure` อัตโนมัติ และแอปจะไม่ติดปัญหา mixed content อีก
- **โหมดอัตโนมัติ**: ต้องปิดแล้วเปิดใหม่หนึ่งครั้ง เพื่อให้ service ฝั่ง Android จำที่อยู่ใหม่

---

## 6. สำรองข้อมูลบน Render (อย่าข้าม)

`render.yaml` แนบ cron ที่แชร์ดิสก์กับ web service ไม่ได้ จึงต้องทำเอง:

```bash
# ใน Shell ของ Render — ทำอย่างน้อยเดือนละครั้ง และทุกครั้งก่อน deploy ใหญ่
npm run backup
ls -la /var/data/backups
```

แล้ว **ดาวน์โหลดไฟล์ออกมาเก็บนอก Render ด้วย** (ดิสก์ของผู้ให้บริการไม่ใช่ข้อมูลสำรอง):

```bash
# ใน Shell: แปลงเป็น base64 แล้วคัดลอกข้อความออกมาเก็บที่เครื่องโรงเรียน
base64 /var/data/backups/app-YYYYMMDD-HHmm.db
```

เปิด **Disk Snapshot** ของ Render เพิ่มได้อีกชั้น (มีในแผนเสียเงิน)

---

## 7. รายการตรวจก่อนเปิดให้นักเรียนใช้จริง

- [ ] `TEST_MODE=0` และ `curl …/api/meta` เห็น `"testMode":false`
- [ ] `ALLOWED_ORIGINS` ใส่โดเมนจริงแล้ว
- [ ] เปลี่ยนรหัสผ่าน `admin` จากที่ seed แจกมา
- [ ] `npm run harden` ถ้ามีการนำฐานข้อมูลเก่าขึ้นมา (ปิดบัญชีเดโม/รหัสตัวอย่าง)
- [ ] ทดสอบกู้คืนไฟล์สำรองอย่างน้อย 1 ครั้ง
- [ ] แก้ประกาศความเป็นส่วนตัว (`public/js/privacy.js` + `docs/privacy-notice.md`) ให้ระบุว่าข้อมูลเก็บที่ผู้ให้บริการคลาวด์ในสิงคโปร์ ไม่ใช่เครื่องในโรงเรียน แล้วแจ้งผู้ปกครอง
