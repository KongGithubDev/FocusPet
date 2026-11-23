# คู่มือปฏิบัติการ FocusPet (Deployment & Operations)

> 🚀 ขึ้น Render ทีละขั้น (รวมค่าใช้จ่ายและข้อจำกัดแผนฟรี): [`RENDER.md`](RENDER.md)

คู่มือนี้สำหรับ **ครูหรือผู้ดูแลระบบของโรงเรียน** ที่ต้องเอา FocusPet ขึ้นใช้งานจริงและดูแลต่อ
คำสั่งทุกบรรทัดคัดลอกไปวางได้เลย เปลี่ยนเฉพาะชื่อโดเมน/ไอพี/ชื่อแอปให้ตรงกับของจริง

> **ข้อกำหนดพื้นฐาน:** Node.js **22.5 ขึ้นไป** (โปรเจกต์ใช้โมดูล `node:sqlite` ที่เพิ่งมาใน 22.5)
> ตรวจด้วย `node --version` — ถ้าได้ `v20.x` หรือต่ำกว่า ระบบจะรันไม่ขึ้นเลย

สารบัญ

| | หัวข้อ |
| --- | --- |
| [ก](#ก-เลือกที่วางเซิร์ฟเวอร์) | เลือกที่วางเซิร์ฟเวอร์ |
| [ข](#ข-ติดตั้งบน-linux-ด้วย-systemd) | ติดตั้งบน Linux ด้วย systemd |
| [ค](#ค-ติดตั้งบน-windows) | ติดตั้งบน Windows |
| [ง](#ง-เปิด-https) | เปิด HTTPS (Caddy / Cloudflare Tunnel) + ตรวจธง Secure |
| [จ](#จ-สำรองและกู้คืนข้อมูล) | สำรองและกู้คืนข้อมูล + ซ้อมกู้คืน |
| [ฉ](#ฉ-ตรวจสุขภาพระบบ) | ตรวจสุขภาพระบบ |
| [ช](#ช-เมื่อย้ายเซิร์ฟเวอร์) | เมื่อย้ายเซิร์ฟเวอร์ |

---

## ก. เลือกที่วางเซิร์ฟเวอร์

### ตารางเปรียบเทียบ

| หัวข้อ | เครื่องในโรงเรียน + Caddy | Render | Fly.io |
| --- | --- | --- | --- |
| ค่าใช้จ่าย | ไม่มี (ใช้เครื่องที่มีอยู่) | ~7 USD/เดือน (ต้องมีดิสก์ถาวร) | ~2–5 USD/เดือน |
| ต้องมีไอพีสาธารณะ | **ต้องมี** (หรือใช้ Cloudflare Tunnel) | ไม่ต้อง | ไม่ต้อง |
| HTTPS | Caddy ขอใบรับรองให้อัตโนมัติ | ได้มาเลย | ได้มาเลย |
| ข้อมูลอยู่ที่ไหน | เครื่องในโรงเรียน (ควบคุมเองทั้งหมด) | ดิสก์ถาวรของ Render | volume ของ Fly |
| ความเร็วในโรงเรียน | เร็วที่สุด (วิ่งในวง LAN) | ขึ้นกับเน็ตขาออก | ขึ้นกับเน็ตขาออก |
| ใช้งานตอนเน็ตโรงเรียนล่ม | **ยังใช้ได้** (ถ้าต่อในวง Wi-Fi) | ใช้ไม่ได้ | ใช้ไม่ได้ |
| งานที่ครูต้องดูแล | อัปเดต/สำรอง/ไฟดับ/เครื่องหลับ | แทบไม่มี | แทบไม่มี |
| ไฟล์ตั้งค่าในโปรเจกต์ | `deploy/focuspet.service` + `deploy/Caddyfile` | `render.yaml` | `Dockerfile` + `fly.toml` |

**คำแนะนำ:** ถ้าโรงเรียนมีเครื่องที่เปิดทิ้งไว้ได้ ให้เลือก **เครื่องในโรงเรียน** เพราะเร็วที่สุด
ฟรี และข้อมูลนักเรียนไม่ออกนอกโรงเรียน ถ้าไม่มีคนดูแลเครื่องเลย ให้ใช้ **Fly.io** (ถูกกว่า Render)

### ⛔ Vercel ใช้กับ backend ตัวนี้ "ไม่ได้"

อย่าพยายาม deploy เซิร์ฟเวอร์นี้ขึ้น Vercel เพราะ:

1. **Vercel เป็น serverless — ไม่มีดิสก์ถาวร** ระบบไฟล์เป็นแบบชั่วคราว (ephemeral)
   ไฟล์ `data/app.db` จะถูกล้างทิ้งทุกครั้งที่ฟังก์ชันเกิดใหม่ (cold start)
   → **ข้อมูลนักเรียน XP สัตว์เลี้ยง และเซสชันโฟกัส หายทั้งหมด** โดยไม่มีคำเตือน
2. ถึงไฟล์จะยังอยู่ชั่วคราว แต่ฟังก์ชันหลายตัวรันแยกกัน แต่ละตัวเห็นไฟล์ของตัวเอง
   → ข้อมูลไม่ตรงกัน และ SQLite ในโหมด WAL ล็อกไฟล์ข้ามอินสแตนซ์ไม่ได้
3. ตัวเก็บกวาดเซสชันหมดอายุ (sweeper ใน `server/app.js`) และงานสำรองข้อมูลตามเวลา
   ต้องการโปรเซสที่รันค้างไว้ ซึ่ง serverless ไม่มี

**Vercel ใช้ได้อย่างเดียวคือ**: โฮสต์หน้าเว็บ static ในโฟลเดอร์ `public/`
(เช่น ให้นักเรียนเปิดหน้าเว็บจาก Vercel แต่ตั้ง "ที่อยู่เซิร์ฟเวอร์" ชี้ไปที่ API ที่รันอยู่ที่อื่น)
ถ้าทำแบบนี้ **ต้อง** ตั้ง `ALLOWED_ORIGINS=https://<ชื่อ>.vercel.app` ที่ฝั่งเซิร์ฟเวอร์ด้วย
ไม่งั้นเบราว์เซอร์จะถูก CORS ปฏิเสธ

---

## ข. ติดตั้งบน Linux ด้วย systemd

สมมติเครื่องเป็น Ubuntu 22.04/24.04 และวางโค้ดไว้ที่ `/opt/focuspet`

### ข.1 เตรียมเครื่อง

```bash
# ตั้งเขตเวลาให้เป็นไทยก่อน (สำคัญ: ตัวตั้งเวลาสำรองข้อมูล 22:00 อิงเวลาเครื่อง)
sudo timedatectl set-timezone Asia/Bangkok
timedatectl                       # ตรวจว่าได้ +07

# ติดตั้ง Node 22 จาก NodeSource
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node --version                    # ต้องได้ v22.5.0 ขึ้นไป
```

### ข.2 สร้างผู้ใช้เฉพาะงาน

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin focuspet
```

### ข.3 วางโค้ด

```bash
sudo mkdir -p /opt/focuspet
# คัดลอกจากเครื่องที่มีโค้ดอยู่ (รันในโฟลเดอร์โปรเจกต์)
sudo rsync -a --exclude node_modules --exclude data --exclude backups \
  --exclude android --exclude .git ./ /opt/focuspet/

cd /opt/focuspet
sudo npm ci --omit=dev
```

### ข.4 สร้างโฟลเดอร์ข้อมูลและให้สิทธิ์

```bash
sudo mkdir -p /opt/focuspet/data /opt/focuspet/backups
sudo chown -R focuspet:focuspet /opt/focuspet/data /opt/focuspet/backups
sudo chmod 750 /opt/focuspet/data /opt/focuspet/backups
```

### ข.5 เตรียมฐานข้อมูลครั้งแรก

```bash
sudo -u focuspet env DB_PATH=/opt/focuspet/data/app.db \
  node /opt/focuspet/scripts/seed.js
```

คำสั่งนี้สร้างตารางทั้งหมดและบัญชีผู้ดูแลชื่อ `admin` พร้อมเขียนรหัสผ่านเริ่มต้นลงไฟล์
`*credentials*.txt` **เอาไฟล์นั้นไปเก็บในที่ปลอดภัยแล้วลบออกจากเครื่อง**
ทุกบัญชีถูกบังคับให้เปลี่ยนรหัสผ่านตอนเข้าครั้งแรกอยู่แล้ว

ถ้าต้องการตรวจค่าตั้งความปลอดภัยของฐานข้อมูล:

```bash
sudo -u focuspet env DB_PATH=/opt/focuspet/data/app.db npm run harden
```

### ข.6 ติดตั้ง service

```bash
sudo cp /opt/focuspet/deploy/focuspet.service /etc/systemd/system/

# ตรวจ path ของ node ก่อน — ถ้าไม่ใช่ /usr/bin/node ต้องแก้ ExecStart ในไฟล์
which node

sudo systemctl daemon-reload
sudo systemctl enable --now focuspet
systemctl status focuspet          # ต้องเห็น active (running)
```

### ข.7 ติดตั้งงานสำรองข้อมูลอัตโนมัติ

```bash
sudo cp /opt/focuspet/deploy/focuspet-backup.service /etc/systemd/system/
sudo cp /opt/focuspet/deploy/focuspet-backup.timer   /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now focuspet-backup.timer

systemctl list-timers focuspet-backup.timer     # ดูว่าจะรันครั้งถัดไปเมื่อไร
sudo systemctl start focuspet-backup.service    # สั่งสำรองเดี๋ยวนี้ (ทดสอบ)
journalctl -u focuspet-backup.service -n 30     # ดูผล
```

### ข.8 ตรวจว่าใช้งานได้

```bash
curl -s http://127.0.0.1:3000/healthz           # ต้องได้ {"ok":true}
journalctl -u focuspet -f                       # ดู log สด (Ctrl+C เพื่อออก)
```

### ข.9 คำสั่งที่ใช้บ่อย

```bash
sudo systemctl restart focuspet     # รีสตาร์ต (ใช้หลังอัปเดตโค้ด)
sudo systemctl stop focuspet        # หยุด (ต้องทำก่อนกู้คืนข้อมูล)
sudo systemctl disable focuspet     # ไม่ให้ขึ้นตอนบูต
journalctl -u focuspet --since today            # log วันนี้
journalctl -u focuspet -p err -n 50             # เฉพาะ error 50 บรรทัดล่าสุด
```

### ข.10 อัปเดตโค้ดครั้งถัดไป

```bash
# 1) สำรองก่อนเสมอ
sudo -u focuspet env DB_PATH=/opt/focuspet/data/app.db \
  BACKUP_DIR=/opt/focuspet/backups node /opt/focuspet/scripts/backup.js

# 2) คัดลอกโค้ดใหม่ทับ (ไม่แตะ data/ กับ backups/)
sudo rsync -a --exclude node_modules --exclude data --exclude backups \
  --exclude android --exclude .git ./ /opt/focuspet/
cd /opt/focuspet && sudo npm ci --omit=dev

# 3) รีสตาร์ตแล้วตรวจ
sudo systemctl restart focuspet
curl -s http://127.0.0.1:3000/healthz
```

---

## ค. ติดตั้งบน Windows

เหมาะกับโรงเรียนที่มีคอมพิวเตอร์ Windows 11 เปิดทิ้งไว้ในห้องพักครูหรือห้องเซิร์ฟเวอร์

### ค.1 เตรียมเครื่อง

1. ติดตั้ง **Node.js 22 LTS** จาก <https://nodejs.org> (ติ๊กให้ติดตั้ง npm ด้วย)
2. ติดตั้ง **PowerShell 7**: `winget install Microsoft.PowerShell`
3. เปิด **PowerShell 7 แบบ Run as administrator** แล้ว `cd` ไปที่โฟลเดอร์โปรเจกต์

```powershell
node --version          # ต้องได้ v22.5.0 ขึ้นไป
npm ci --omit=dev
node scripts/seed.js    # เตรียมฐานข้อมูล + บัญชี admin (ทำครั้งเดียว)
```

### ค.2 ติดตั้งงานอัตโนมัติ

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\deploy\install-windows-service.ps1
```

สคริปต์จะ:

- ตรวจว่า Node ใหม่พอ (>= 22.5), มี pwsh, มี npm, และรันด้วยสิทธิ์ผู้ดูแลเครื่อง
- สร้างงาน **`FocusPet`** รันตอนเปิดเครื่อง (ไม่ต้องรอใครล็อกอิน) ล้มแล้วขึ้นเองอัตโนมัติ
- สร้างงาน **`FocusPet-Backup`** รันทุกวัน 22:00 สั่ง `npm run backup`
- เริ่มเซิร์ฟเวอร์ให้ทันที

งาน `FocusPet` ไม่ได้เรียก `node` ตรง ๆ แต่เรียก `deploy\run-server.ps1` ซึ่งเป็นตัวครอบที่
ตั้ง env ให้, เขียน log ต่อท้าย `logs\focuspet-YYYYMMDD.log` และ **ลบ log ที่เก่ากว่า 14 วัน**
(นี่คือการหมุนเวียน log ของโปรเจกต์นี้ ไม่ต้องลงเครื่องมืออื่น)

### ค.3 ตรวจและสั่งงาน

```powershell
Get-ScheduledTask FocusPet                  # ดูว่างานมีอยู่และสถานะเป็นอะไร
Get-ScheduledTaskInfo FocusPet              # LastTaskResult = 0 คือปกติ
Invoke-RestMethod http://127.0.0.1:3000/healthz    # ต้องได้ ok = True

Start-ScheduledTask FocusPet                # เริ่ม
Stop-ScheduledTask  FocusPet                # หยุด
Stop-ScheduledTask FocusPet; Start-ScheduledTask FocusPet   # รีสตาร์ต

# ดู log สด
Get-Content -Tail 50 -Wait ".\logs\focuspet-$((Get-Date).ToString("yyyyMMdd",[cultureinfo]::InvariantCulture)).log"
```

### ค.4 ⚠️ ปิดการหลับของเครื่อง (ลืมบ่อยที่สุด)

ถ้าเครื่องหลับ นักเรียนทั้งห้องจะต่อเซิร์ฟเวอร์ไม่ได้ และงานสำรองข้อมูล 22:00 จะไม่ทำงาน
รันครั้งเดียวจบ:

```powershell
powercfg /change standby-timeout-ac 0       # ไม่หลับเมื่อเสียบปลั๊ก
powercfg /change hibernate-timeout-ac 0     # ไม่จำศีลเมื่อเสียบปลั๊ก
powercfg /change monitor-timeout-ac 10      # ปิดแค่จอได้ ไม่กระทบเซิร์ฟเวอร์
powercfg /query SCHEME_CURRENT SUB_SLEEP    # ตรวจผล
```

เพิ่มเติม: ใน Settings → System → Power ให้ตั้ง "When plugged in, turn off my screen after"
ได้ แต่ **อย่า** ตั้ง "Make my device sleep after"

### ค.5 เปิดพอร์ตใน Windows Firewall (ถ้าให้เครื่องอื่นในวง Wi-Fi ต่อ)

```powershell
New-NetFirewallRule -DisplayName 'FocusPet 3000' -Direction Inbound `
  -Protocol TCP -LocalPort 3000 -Action Allow -Profile Private
```

> อนุญาตเฉพาะโปรไฟล์ `Private` (วง Wi-Fi โรงเรียน) ไม่ใช่ `Public`

หาไอพีของเครื่องเพื่อบอกนักเรียน:

```powershell
(Get-NetIPAddress -AddressFamily IPv4 |
  Where-Object { $_.InterfaceAlias -notmatch 'Loopback' }).IPAddress
```

### ค.6 ถอนการติดตั้ง

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\deploy\install-windows-service.ps1 -Uninstall
```

ลบแค่งานใน Task Scheduler — ข้อมูลใน `data\` และไฟล์สำรองใน `backups\` ยังอยู่ครบ

---

## ง. เปิด HTTPS

### ทำไมต้องมี HTTPS

ถ้าใช้ `http://` ล้วน: รหัสผ่านนักเรียนวิ่งแบบไม่เข้ารหัสในวง Wi-Fi และคุกกี้เซสชัน
(`fp_sid`) จะ **ไม่** ได้ธง `Secure` ใครดักฟังก็เอาเซสชันไปใช้ได้ → ต้องมี HTTPS ก่อนเปิดใช้งานจริง

### ทางเลือก

| สถานการณ์ | ใช้ |
| --- | --- |
| โรงเรียนมีโดเมน + ไอพีสาธารณะ + forward พอร์ต 80/443 ได้ | **Caddy** (`deploy/Caddyfile`) |
| โรงเรียนไม่มีไอพีสาธารณะ / อยู่หลัง NAT ของผู้ให้บริการ | **Cloudflare Tunnel** (`deploy/cloudflared-config.yml`) |
| ใช้ Render หรือ Fly.io | ได้ HTTPS มาเลย ไม่ต้องทำอะไร |

### ง.1 Caddy (มีโดเมนสาธารณะ)

```bash
# ติดตั้ง Caddy
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key \
  | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt \
  | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy

# วางค่าตั้งแล้วแก้โดเมน
sudo cp /opt/focuspet/deploy/Caddyfile /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile          # แก้ focuspet.example.com + อีเมล
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy

curl -I https://focuspet.example.com/healthz    # ต้องได้ HTTP/2 200
```

### ง.2 Cloudflare Tunnel (ไม่มีไอพีสาธารณะ)

```bash
curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb \
  -o cloudflared.deb && sudo dpkg -i cloudflared.deb

cloudflared tunnel login                     # เปิดลิงก์ในเบราว์เซอร์ เลือกโดเมนโรงเรียน
cloudflared tunnel create focuspet           # จดค่า UUID ที่ได้

sudo mkdir -p /etc/cloudflared
sudo cp /opt/focuspet/deploy/cloudflared-config.yml /etc/cloudflared/config.yml
sudo nano /etc/cloudflared/config.yml        # ใส่ UUID, credentials-file, hostname จริง

cloudflared tunnel route dns focuspet focuspet.example.com
sudo cloudflared --config /etc/cloudflared/config.yml service install
sudo systemctl enable --now cloudflared
systemctl status cloudflared
```

### ง.3 ⚠️ ลำดับการตั้ง `TRUST_PROXY` (ห้ามสลับขั้น)

`TRUST_PROXY=1` บอกเซิร์ฟเวอร์ให้ **เชื่อ** ส่วนหัว `X-Forwarded-For` / `X-Forwarded-Proto`
ถ้าตั้งไว้ตอนที่ยังไม่มี proxy อยู่ข้างหน้า ใครก็ส่งส่วนหัวปลอมมาได้
→ ระบบจำกัดอัตราการล็อกอินต่อไอพี (`login:<ip>`) จะถูกหลอกง่าย ๆ และคุกกี้อาจได้ธง
`Secure` ทั้งที่จริง ๆ ไม่ได้วิ่งผ่าน HTTPS

ลำดับที่ถูกต้อง:

1. ติดตั้ง proxy ให้เปิด `https://โดเมน/healthz` ผ่านก่อน
2. แก้ `/etc/systemd/system/focuspet.service`:
   - `Environment=HOST=127.0.0.1` (ไม่ให้ต่อตรงข้าม proxy ได้)
   - `Environment=TRUST_PROXY=1`
   - `Environment=ALLOWED_ORIGINS=https://focuspet.example.com`
3. `sudo systemctl daemon-reload && sudo systemctl restart focuspet`
4. ตรวจธง `Secure` ตามข้อถัดไป

บน Windows ให้แก้ค่าพวกนี้ใน `deploy\run-server.ps1` (ส่วน "ตั้งค่า env") แล้วรีสตาร์ตงาน

### ง.4 ตรวจว่าคุกกี้ได้ธง `Secure` จริง

คุกกี้ชื่อ **`fp_sid`** ถูกตั้งตอนล็อกอินสำเร็จ ตรวจด้วย `curl -i`:

```bash
# ใช้บัญชีจริงที่มีอยู่ (ตัวอย่างใช้ admin)
curl -i -s https://focuspet.example.com/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"<รหัสผ่านจริง>"}' \
  | grep -i 'set-cookie'
```

ผลที่ **ถูกต้อง** — ต้องมีทั้ง `Secure` และ `HttpOnly`:

```
set-cookie: fp_sid=xxxxxxxx; Path=/; SameSite=Lax; HttpOnly; Max-Age=2592000; Secure
```

ผลที่ **ยังไม่ถูก** (ไม่มีคำว่า `Secure`) แปลว่า:

- ยังไม่ได้ตั้ง `TRUST_PROXY=1` → ตั้งแล้วรีสตาร์ต, **หรือ**
- proxy ไม่ได้ส่ง `X-Forwarded-Proto: https` มาให้ → ตรวจค่าตั้งของ Caddy/cloudflared

ตรวจเพิ่มว่า HTTP ถูกเปลี่ยนเป็น HTTPS จริง:

```bash
curl -I http://focuspet.example.com/healthz    # ต้องได้ 301/308 ไป https://
```

ตรวจว่าเซิร์ฟเวอร์เห็นไอพีจริงของผู้ใช้ (ไม่ใช่ไอพีของ proxy):

```bash
# เปิด log คำขอชั่วคราวแล้วดู ไอพี ใน journal
sudo systemctl set-environment LOG_REQUESTS=1   # (หรือแก้ใน unit แล้ว restart)
journalctl -u focuspet -f
```

---

## จ. สำรองและกู้คืนข้อมูล

ข้อมูลทั้งระบบอยู่ในไฟล์เดียว: `data/app.db` (SQLite โหมด WAL)
**ห้ามคัดลอกไฟล์นี้ตรง ๆ ตอนเซิร์ฟเวอร์กำลังทำงาน** เพราะข้อมูลบางส่วนยังค้างใน `app.db-wal`
ให้ใช้ `npm run backup` ซึ่งทำ `wal_checkpoint(TRUNCATE)` ให้ก่อน

### จ.1 สำรองด้วยมือ

```bash
npm run backup                      # → backups/app-YYYYMMDD-HHmm.db
npm run backup -- --keep 30         # เก็บย้อนหลัง 30 วัน (ตั้งต้น 14 วัน)
npm run backup -- --out /mnt/usb    # เปลี่ยนโฟลเดอร์ปลายทาง
```

สคริปต์ทำ 4 ขั้น: checkpoint WAL → คัดลอกไฟล์ → `PRAGMA integrity_check` กับ **ไฟล์สำเนา**
→ ลบไฟล์เก่าเกินกำหนด ถ้าไฟล์สำเนาเสียหาย สคริปต์จะลบทิ้งและ **exit 1**
(systemd / Task Scheduler จึงจับได้ว่าล้มเหลว)

### จ.2 สำรองอัตโนมัติ

| ที่วาง | วิธี |
| --- | --- |
| Linux | `focuspet-backup.timer` ทุกวัน 22:00 (`Persistent=true` → ถ้าเครื่องปิดอยู่จะรันทันทีที่เปิด) |
| Windows | งาน `FocusPet-Backup` ทุกวัน 22:00 |
| Render | เปิด Shell แล้วรัน `npm run backup` เป็นระยะ + เปิด Disk Snapshot |
| Fly.io | `fly ssh console -C "node /app/scripts/backup.js"` |

ตรวจว่างานสำรองทำงานจริง:

```bash
# Linux
systemctl list-timers focuspet-backup.timer
journalctl -u focuspet-backup.service -n 30
ls -lh /opt/focuspet/backups
```

```powershell
# Windows
Get-ScheduledTaskInfo FocusPet-Backup       # LastTaskResult ต้องเป็น 0
Get-ChildItem .\backups | Sort-Object LastWriteTime -Descending | Select-Object -First 5
```

### จ.3 ⚠️ สำเนาต้องออกไปอยู่นอกเครื่องด้วย

ไฟล์สำรองที่อยู่ในเครื่องเดียวกับฐานข้อมูล **ไม่ช่วยอะไร** ถ้าฮาร์ดดิสก์เสียหรือเครื่องหาย
ทำอย่างน้อยหนึ่งอย่าง (สัปดาห์ละครั้ง):

```bash
# คัดลอกออก USB
cp /opt/focuspet/backups/app-*.db /mnt/usb/focuspet-backup/

# หรือดึงจากเครื่องอื่นผ่าน scp
scp focuspet-server:/opt/focuspet/backups/app-*.db ./backup-ครูเก็บเอง/
```

```powershell
# Windows: คัดลอกไปไดรฟ์ OneDrive / ไดรฟ์แชร์
Copy-Item .\backups\app-*.db 'D:\focuspet-backup\'
```

### จ.4 กู้คืนข้อมูล

```bash
# 1) ดูรายการไฟล์สำรองที่มี
node scripts/restore.js

# 2) ดูว่าไฟล์นั้นมีข้อมูลอะไร (ยังไม่เขียนทับ)
node scripts/restore.js backups/app-20261123-2200.db

# 3) หยุดเซิร์ฟเวอร์ก่อนเสมอ
sudo systemctl stop focuspet                     # Linux
# Stop-ScheduledTask FocusPet                     # Windows

# 4) กู้คืนจริง
node scripts/restore.js backups/app-20261123-2200.db --yes

# 5) เปิดกลับแล้วตรวจ
sudo systemctl start focuspet
curl -s http://127.0.0.1:3000/healthz
```

สคริปต์จะย้ายไฟล์ปัจจุบันไปเป็น `app.db.before-restore-<เวลา>` ก่อนเขียนทับเสมอ
ถ้ากู้คืนผิดไฟล์ ยังย้อนกลับได้

### จ.5 ซ้อมกู้คืน (ต้องทำอย่างน้อย 1 ครั้งก่อนเปิดใช้งานจริง)

ไฟล์สำรองที่ยังไม่เคยลองกู้คืน = ยังไม่รู้ว่าใช้ได้จริงหรือไม่
**ซ้อมบนสำเนา ไม่ใช่บนของจริง** เทอมละครั้งก็พอ:

```bash
# 1) สร้างพื้นที่ซ้อมแยกจากของจริงโดยสิ้นเชิง
mkdir -p /tmp/focuspet-drill
cp /opt/focuspet/backups/app-20261123-2200.db /tmp/focuspet-drill/app.db

# 2) รันเซิร์ฟเวอร์ชี้ไปที่ฐานข้อมูลซ้อม คนละพอร์ตกับของจริง
cd /opt/focuspet
DB_PATH=/tmp/focuspet-drill/app.db PORT=3999 LOG_REQUESTS=1 node server/index.js
```

เปิดอีกหน้าต่างแล้วตรวจ:

```bash
curl -s http://127.0.0.1:3999/healthz            # ต้องได้ {"ok":true}
# ล็อกอินด้วยบัญชีจริงบัญชีหนึ่ง เพื่อยืนยันว่าข้อมูลผู้ใช้ครบ
curl -s http://127.0.0.1:3999/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"<รหัสผ่านจริง>"}'
```

ตรวจจำนวนข้อมูลในไฟล์สำรองตรงกับที่ควรเป็น:

```bash
node -e "const{DatabaseSync}=require('node:sqlite');" 2>/dev/null || true
node --input-type=module -e "
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('/tmp/focuspet-drill/app.db', { readOnly: true });
for (const t of ['users', 'focus_sessions', 'classes']) {
  console.log(t, db.prepare('SELECT COUNT(*) AS n FROM ' + t).get().n);
}
console.log('integrity', Object.values(db.prepare('PRAGMA integrity_check').get())[0]);
"
```

เสร็จแล้วกด `Ctrl+C` ปิดเซิร์ฟเวอร์ซ้อม แล้วลบพื้นที่ซ้อม:

```bash
rm -rf /tmp/focuspet-drill
```

**บันทึกไว้ด้วยว่าซ้อมครั้งล่าสุดเมื่อไรและผลเป็นอย่างไร** (เขียนในสมุดงานของครูก็ได้)

---

## ฉ. ตรวจสุขภาพระบบ

### ฉ.1 เช็กลิสต์รายสัปดาห์

| ตรวจอะไร | คำสั่ง | ค่าที่ถูกต้อง |
| --- | --- | --- |
| เซิร์ฟเวอร์ตอบ | `curl -s http://127.0.0.1:3000/healthz` | `{"ok":true}` |
| service ยังรัน | `systemctl is-active focuspet` | `active` |
| ไม่มี error ใหม่ | `journalctl -u focuspet -p err --since '7 days ago'` | ว่าง |
| สำรองล่าสุดไม่เกิน 1 วัน | `ls -lt /opt/focuspet/backups \| head -3` | ไฟล์ของเมื่อวาน/วันนี้ |
| งานสำรองไม่ล้ม | `systemctl is-failed focuspet-backup.service` | `inactive` หรือ `failed` = ต้องแก้ |
| ดิสก์ยังเหลือ | `df -h /opt/focuspet` | ใช้ไม่เกิน 80% |
| ขนาดฐานข้อมูล | `du -h /opt/focuspet/data/app.db` | โตขึ้นช้า ๆ (หลัก MB) |

### ฉ.2 ตรวจ `/healthz`

```bash
curl -s http://127.0.0.1:3000/healthz            # ในเครื่อง
curl -s https://focuspet.example.com/healthz     # ผ่าน proxy
curl -I -X HEAD http://127.0.0.1:3000/healthz    # รองรับ HEAD ด้วย (ใช้กับระบบเฝ้าระวัง)
```

ถ้า **ไม่ตอบ**: ไล่ตามลำดับ

```bash
systemctl status focuspet                        # service ล้มไหม
journalctl -u focuspet -n 50                     # error อะไร
ss -tlnp | grep 3000                             # มีใครฟังพอร์ต 3000 อยู่ไหม
sudo systemctl restart focuspet                  # ลองรีสตาร์ต
```

### ฉ.3 ดู log

```bash
# Linux (journald)
journalctl -u focuspet -f                        # สด
journalctl -u focuspet --since today             # วันนี้
journalctl -u focuspet -p err -n 50              # เฉพาะ error
journalctl --disk-usage                          # journald กินพื้นที่เท่าไร
sudo journalctl --vacuum-time=30d                # ลบ log เก่ากว่า 30 วัน
```

```powershell
# Windows
Get-Content -Tail 100 ".\logs\focuspet-$((Get-Date).ToString("yyyyMMdd",[cultureinfo]::InvariantCulture)).log"
Get-ChildItem .\logs | Sort-Object LastWriteTime -Descending     # มีไฟล์วันไหนบ้าง
Select-String -Path .\logs\focuspet-*.log -Pattern 'Error|! '    # หา error
```

ตั้งต้น `LOG_REQUESTS=0` คือ **ไม่** บันทึกทุกคำขอ (ไม่ให้ log โตเร็ว)
ตอนไล่ปัญหาให้เปลี่ยนเป็น `1` ชั่วคราวแล้วรีสตาร์ต **แล้วอย่าลืมเปลี่ยนกลับ**

### ฉ.4 ตรวจพื้นที่ดิสก์

```bash
df -h                                            # ทุกพาร์ติชัน
du -sh /opt/focuspet/data /opt/focuspet/backups  # ขนาดข้อมูล + ไฟล์สำรอง
ls -lh /opt/focuspet/data/                       # ดู app.db-wal ว่าโตผิดปกติไหม
```

- `app.db-wal` ปกติไม่ควรเกินสิบ MB ถ้าโตมาก (หลายร้อย MB) แปลว่า checkpoint ไม่เกิด
  → รัน `npm run backup` หนึ่งครั้ง (มี `wal_checkpoint(TRUNCATE)` อยู่ในนั้น)
- ไฟล์สำรองย้อนหลัง 14 วันกินพื้นที่ประมาณ `ขนาด app.db × 14`
  เผื่อพื้นที่ไว้อย่างน้อย 20 เท่าของขนาดฐานข้อมูล

```powershell
# Windows
Get-PSDrive C | Select-Object Used, Free
Get-ChildItem .\data, .\backups, .\logs | Measure-Object -Property Length -Sum
```

### ฉ.5 บน Render / Fly.io

```bash
# Fly
fly status
fly logs
fly ssh console -C "df -h /data"
fly ssh console -C "ls -lh /data /data/backups"

# Render — ใช้หน้า Dashboard: Events, Logs, Metrics, Disk
```

---

## ช. เมื่อย้ายเซิร์ฟเวอร์

ย้ายเครื่อง / เปลี่ยนไอพี / เปลี่ยนโดเมน / ย้ายขึ้นคลาวด์ → ต้องทำ **3 อย่าง** ไม่งั้นแอปจะต่อไม่ติด

### ช.1 ย้ายข้อมูลไปเครื่องใหม่

```bash
# เครื่องเก่า: สำรอง แล้วหยุดเซิร์ฟเวอร์ไม่ให้มีข้อมูลเพิ่ม
npm run backup
sudo systemctl stop focuspet

# คัดลอกไฟล์สำรองล่าสุดไปเครื่องใหม่
scp /opt/focuspet/backups/app-20261123-2200.db ครูเครื่องใหม่:/tmp/

# เครื่องใหม่: ติดตั้งตามข้อ ข. แล้วกู้คืนทับฐานข้อมูลเปล่า
sudo systemctl stop focuspet
sudo -u focuspet env DB_PATH=/opt/focuspet/data/app.db \
  node /opt/focuspet/scripts/restore.js /tmp/app-20261123-2200.db --yes
sudo systemctl start focuspet
curl -s http://127.0.0.1:3000/healthz
```

### ช.2 แก้ที่อยู่เซิร์ฟเวอร์ในแอป Android

ไฟล์หน้าเว็บของแอป Android อยู่ **ในตัวแอป** ไม่ได้โหลดจากเซิร์ฟเวอร์
แอปจึงต้องรู้ที่อยู่ API เอง โดยเก็บไว้ใน `localStorage` คีย์ **`focuspet.server`**

วิธีแก้ (ให้นักเรียนทำเองในแอป):

1. เปิดแอป FocusPet
2. ไปที่หน้า **"ที่อยู่เซิร์ฟเวอร์"**
3. ใส่ที่อยู่ใหม่ **พร้อม `https://` หรือ `http://` และพอร์ต (ถ้าไม่ใช่พอร์ตมาตรฐาน)**
   - ในวง LAN: `http://192.168.1.50:3000`
   - มีโดเมน + HTTPS: `https://focuspet.example.com`
   - Fly.io: `https://focuspet-school.fly.dev`
   - Render: `https://focuspet.onrender.com`
4. บันทึก แล้วลองล็อกอินใหม่

> **ทางลัดเวลาเปลี่ยนทั้งห้อง:** เลี่ยงการใช้ไอพีเปล่า ๆ ตั้งแต่แรก
> ให้ตั้งชื่อโดเมนไว้ (หรือ A record ใน DNS ภายใน) แล้วเวลาย้ายเครื่องก็แก้ที่ DNS ที่เดียว
> นักเรียนไม่ต้องแก้อะไรในแอปเลย

ถ้าแอปขึ้นข้อความ **"เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตรวจสอบ Wi-Fi หรือที่อยู่เซิร์ฟเวอร์"**
ให้ตรวจตามลำดับ: อยู่วง Wi-Fi เดียวกันไหม → ที่อยู่ในหน้า "ที่อยู่เซิร์ฟเวอร์" ถูกไหม →
เครื่องเซิร์ฟเวอร์เปิดอยู่และ `/healthz` ตอบไหม → firewall เปิดพอร์ตไหม

### ช.3 ตั้ง `ALLOWED_ORIGINS` ให้ตรงกับที่อยู่ใหม่

เซิร์ฟเวอร์ปฏิเสธคำขอข้ามโดเมนจาก origin ที่ไม่ได้อนุญาต (CORS)
ค่าที่อนุญาตอยู่แล้วโดยปริยาย (ไม่ต้องใส่ซ้ำ):

```
https://localhost   http://localhost   capacitor://localhost   ionic://localhost
```

สามค่าแรกคือสิ่งที่แอป Capacitor ใช้ ดังนั้น **แอป Android ใช้ได้เลยไม่ต้องตั้งอะไร**
ต้องตั้ง `ALLOWED_ORIGINS` เพิ่ม **เฉพาะเมื่อ** มีหน้าเว็บเปิดจากโดเมนอื่นมาเรียก API เช่น
โฮสต์หน้า static ไว้บน Vercel/GitHub Pages แล้วชี้ API มาที่เซิร์ฟเวอร์นี้

```bash
# Linux — แก้ใน unit
sudo nano /etc/systemd/system/focuspet.service
#   Environment=ALLOWED_ORIGINS=https://focuspet.example.com,https://focuspet.vercel.app
sudo systemctl daemon-reload && sudo systemctl restart focuspet
```

```powershell
# Windows — แก้ใน deploy\run-server.ps1 ส่วน "ตั้งค่า env"
#   $env:ALLOWED_ORIGINS = 'https://focuspet.example.com'
Stop-ScheduledTask FocusPet; Start-ScheduledTask FocusPet
```

```bash
# Fly.io
fly secrets set ALLOWED_ORIGINS=https://focuspet-school.fly.dev

# Render — แก้ค่า ALLOWED_ORIGINS ในหน้า Environment ของ service แล้วกด Save (deploy ใหม่เอง)
```

ตรวจว่า CORS ทำงานถูก (ต้องเห็นส่วนหัว `access-control-allow-origin` ตอบกลับ):

```bash
curl -i -s -X OPTIONS https://focuspet.example.com/api/auth/login \
  -H 'Origin: https://focuspet.example.com' \
  -H 'Access-Control-Request-Method: POST' \
  | grep -i 'access-control'
```

กฎจำง่าย: **ใส่ค่าให้ตรงเป๊ะทั้งโปรโตคอลและพอร์ต** — `https://a.com` กับ `http://a.com`
กับ `https://a.com:8443` นับเป็นสาม origin ที่ต่างกัน และ **ไม่ต้องมี `/` ปิดท้าย**

### ช.4 เช็กลิสต์หลังย้ายเสร็จ

- [ ] `curl -s https://ที่อยู่ใหม่/healthz` ได้ `{"ok":true}`
- [ ] ล็อกอินด้วยบัญชีจริงได้ และคุกกี้ `fp_sid` มีธง `Secure` (ข้อ ง.4)
- [ ] จำนวนผู้ใช้/เซสชันในเครื่องใหม่ตรงกับเครื่องเก่า (ดูผลตอน restore)
- [ ] งานสำรองอัตโนมัติถูกตั้งบนเครื่องใหม่แล้ว และทดลองรันผ่าน
- [ ] `ALLOWED_ORIGINS` และ `TRUST_PROXY` ตั้งถูกตามที่วางใหม่
- [ ] แก้ "ที่อยู่เซิร์ฟเวอร์" ในแอปของนักเรียนครบทุกเครื่อง
- [ ] เครื่องเก่า: ปิด service (`sudo systemctl disable --now focuspet`) แต่ **เก็บไฟล์สำรองไว้
      อีกอย่างน้อย 1 เดือน** ก่อนล้างเครื่อง

---

## ภาคผนวก: ตัวแปรสภาพแวดล้อมทั้งหมด

| ตัวแปร | ค่าตั้งต้น | หน้าที่ |
| --- | --- | --- |
| `PORT` | `3000` | พอร์ตที่เซิร์ฟเวอร์ฟัง |
| `HOST` | `0.0.0.0` | interface ที่ bind — ตั้ง `127.0.0.1` เมื่อมี reverse proxy หน้า |
| `DB_PATH` | `data/app.db` | ไฟล์ฐานข้อมูล SQLite |
| `TZ_OFFSET_MINUTES` | `420` | เขตเวลาสำหรับตัดวัน/สรุปรายวัน (420 = UTC+7) |
| `TRUST_PROXY` | `0` | `1` = เชื่อ `X-Forwarded-For`/`X-Forwarded-Proto` — ตั้งหลังมี proxy แล้วเท่านั้น |
| `LOG_REQUESTS` | เปิด | ตั้ง `0` เพื่อปิด log ทุกคำขอ |
| `ALLOWED_ORIGINS` | (ว่าง) | origin เพิ่มเติมที่อนุญาตให้เรียก API คั่นด้วย `,` |
| `BACKUP_DIR` | `backups/` | โฟลเดอร์เก็บไฟล์สำรอง |
| `BACKUP_KEEP_DAYS` | `14` | เก็บไฟล์สำรองย้อนหลังกี่วัน |

## ภาคผนวก: ไฟล์ในโฟลเดอร์นี้

| ไฟล์ | ใช้เมื่อ |
| --- | --- |
| `focuspet.service` | ติดตั้งเซิร์ฟเวอร์เป็น service บน Linux (systemd) |
| `focuspet-backup.service` | งานสำรองข้อมูลแบบรันครั้งเดียวจบ (ถูกเรียกโดย timer) |
| `focuspet-backup.timer` | ตั้งเวลาสำรองข้อมูลทุกวัน 22:00 |
| `install-windows-service.ps1` | ติดตั้ง/ถอน Scheduled Task บน Windows 11 |
| `run-server.ps1` | ตัวครอบที่ Scheduled Task เรียก (ตั้ง env + เขียน/หมุนเวียน log) |
| `Caddyfile` | reverse proxy + HTTPS อัตโนมัติ (มีโดเมนสาธารณะ) |
| `cloudflared-config.yml` | Cloudflare Tunnel (ไม่มีไอพีสาธารณะ) |
| `../render.yaml` | deploy ขึ้น Render |
| `../Dockerfile` + `../fly.toml` | deploy ขึ้น Fly.io |
