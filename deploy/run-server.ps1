#Requires -Version 5.1
<#
.SYNOPSIS
  ตัวครอบสำหรับรันเซิร์ฟเวอร์ FocusPet บน Windows (ไฟล์นี้คือตัวที่ Scheduled Task เรียก)

.DESCRIPTION
  หน้าที่ของไฟล์นี้ 4 อย่าง:
    1) ตั้งค่า env ให้เซิร์ฟเวอร์ (พอร์ต, ที่อยู่ฐานข้อมูล, เขตเวลา)
    2) สร้างโฟลเดอร์ logs/ ถ้ายังไม่มี
    3) เขียน log ต่อท้ายไฟล์รายวัน logs\focuspet-YYYYMMDD.log  และลบไฟล์ log ที่เก่ากว่า 14 วัน
       (นี่คือการหมุนเวียน log ของโปรเจกต์นี้ — ไม่ต้องติดตั้งเครื่องมืออื่น)
    4) รัน node server/index.js  แล้วส่ง exit code กลับให้ Task Scheduler รู้ว่าสำเร็จหรือล้ม

.EXAMPLE
  pwsh -NoProfile -ExecutionPolicy Bypass -File .\deploy\run-server.ps1
  รันเซิร์ฟเวอร์พร้อมเขียน log (แบบเดียวกับที่ Scheduled Task ทำ)

.EXAMPLE
  pwsh -NoProfile -File .\deploy\run-server.ps1 -Check
  ตรวจความพร้อมอย่างเดียว (เวอร์ชัน node, โฟลเดอร์, การลบ log เก่า) ไม่สตาร์ตเซิร์ฟเวอร์

.NOTES
  ถ้าเซิร์ฟเวอร์ทำงานข้ามเที่ยงคืน log จะยังอยู่ในไฟล์ของวันที่เริ่มรันต่อไป
  ไฟล์ใหม่จะเกิดเมื่อรีสตาร์ตครั้งถัดไป — เป็นพฤติกรรมที่ตั้งใจไว้ ไม่ใช่ข้อผิดพลาด
#>
[CmdletBinding()]
param(
  # พอร์ตที่เซิร์ฟเวอร์ฟัง (ค่าตั้งต้น 3000)
  [int]$Port = 3000,

  # ที่อยู่/interface ที่ bind — 0.0.0.0 = เครื่องอื่นในวง Wi-Fi เดียวกันต่อได้
  # ถ้าใช้ reverse proxy (Caddy) บนเครื่องเดียวกัน ให้เปลี่ยนเป็น 127.0.0.1
  [string]$BindHost = '0.0.0.0',

  # จำนวนวันที่เก็บไฟล์ log ย้อนหลัง
  [int]$LogKeepDays = 14,

  # ตรวจความพร้อมแล้วจบ ไม่สตาร์ตเซิร์ฟเวอร์ (ใช้ทดสอบว่าสคริปต์ทำงานถูก)
  [switch]$Check
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

<#
  จัดรูปแบบวันเวลาแบบ "ไม่อิงภาษาเครื่อง"

  สำคัญ: เครื่องที่ตั้งภาษาเป็นไทย (th-TH) ใช้ปฏิทินพุทธศักราชโดยปริยาย
  `Get-Date -Format yyyyMMdd` จะได้ 25691123 (พ.ศ.) ไม่ใช่ 20261123 (ค.ศ.)
  ทำให้ชื่อไฟล์ log ไม่ตรงกับไฟล์สำรองที่ scripts/backup.js สร้าง (ใช้ ค.ศ.)
  จึงต้องบังคับใช้ InvariantCulture ซึ่งเป็นปฏิทินเกรโกเรียนเสมอ
#>
function Get-Stamp {
  param([string]$Format = 'yyyyMMdd')
  (Get-Date).ToString($Format, [System.Globalization.CultureInfo]::InvariantCulture)
}

# ---- หาตำแหน่งรากของโปรเจกต์ (โฟลเดอร์แม่ของ deploy\) ----------------------
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $repoRoot

$logDir = Join-Path $repoRoot 'logs'
$dataDir = Join-Path $repoRoot 'data'
$backupDir = Join-Path $repoRoot 'backups'
$entry = Join-Path $repoRoot 'server\index.js'

# ---- 1) ตั้งค่า env ให้เซิร์ฟเวอร์ ------------------------------------------
$env:NODE_ENV = 'production'
$env:PORT = [string]$Port
$env:HOST = $BindHost
$env:DB_PATH = Join-Path $dataDir 'app.db'
$env:BACKUP_DIR = $backupDir
$env:BACKUP_KEEP_DAYS = '14'
# 420 = UTC+7 (เวลาไทย) ใช้ตัดวันและสรุปรายวัน
$env:TZ_OFFSET_MINUTES = '420'
# ปิด log ทุกคำขอ ไม่ให้ไฟล์ log โตเร็วเกินไป (เปลี่ยนเป็น '1' ชั่วคราวตอนไล่ปัญหาได้)
$env:LOG_REQUESTS = '0'
# ตั้งเป็น '1' ได้ "หลัง" ติดตั้ง reverse proxy แล้วเท่านั้น (ดู deploy\README.md ข้อ ง)
$env:TRUST_PROXY = '0'
# โดเมนเพิ่มเติมที่อนุญาตให้เรียก API ข้ามโดเมน (แอป Android ใช้ https://localhost อยู่แล้ว)
# $env:ALLOWED_ORIGINS = 'https://focuspet.example.com'
# ช่วงทดสอบระบบ: ตารางเรียนเต็มทุกเวลา (ทุกเวลานับเป็นคาบ วิชาวนตามคาบ) — ใช้งานจริงกับนักเรียนให้เปลี่ยนเป็น '0'
$env:FULL_TIMETABLE = '1'

# ---- 2) สร้างโฟลเดอร์ที่จำเป็น ----------------------------------------------
foreach ($dir in @($logDir, $dataDir, $backupDir)) {
  if (-not (Test-Path -LiteralPath $dir)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
  }
}

$logFile = Join-Path $logDir ("focuspet-{0}.log" -f (Get-Stamp 'yyyyMMdd'))

# ---- 3) ลบไฟล์ log ที่เก่ากว่ากำหนด (การหมุนเวียน log) ----------------------
$cutoff = (Get-Date).AddDays(-$LogKeepDays)
$removed = 0
try {
  $old = Get-ChildItem -LiteralPath $logDir -Filter 'focuspet-*.log' -File |
    Where-Object { $_.LastWriteTime -lt $cutoff }
  foreach ($file in $old) {
    Remove-Item -LiteralPath $file.FullName -Force -Confirm:$false
    $removed++
  }
} catch {
  # ลบ log เก่าไม่สำเร็จไม่ควรทำให้เซิร์ฟเวอร์ไม่ขึ้น — แค่บันทึกไว้
  Add-Content -LiteralPath $logFile -Value ("[{0}] ! ลบ log เก่าไม่สำเร็จ: {1}" -f (Get-Stamp 'HH:mm:ss'), $_.Exception.Message) -Encoding utf8
}

# ---- ตรวจว่ามี node และเวอร์ชันใหม่พอ ---------------------------------------
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  $msg = '! ไม่พบคำสั่ง node — ติดตั้ง Node.js 22.5 หรือใหม่กว่าจาก https://nodejs.org ก่อน'
  Add-Content -LiteralPath $logFile -Value ("[{0}] {1}" -f (Get-Stamp 'HH:mm:ss'), $msg) -Encoding utf8
  Write-Error $msg
  exit 1
}

if (-not (Test-Path -LiteralPath $entry)) {
  $msg = "! ไม่พบไฟล์ $entry — วางสคริปต์นี้ไว้ในโฟลเดอร์ deploy\ ของโปรเจกต์"
  Add-Content -LiteralPath $logFile -Value ("[{0}] {1}" -f (Get-Stamp 'HH:mm:ss'), $msg) -Encoding utf8
  Write-Error $msg
  exit 1
}

# ---- เขียนหัวบล็อกลง log ทุกครั้งที่สตาร์ต ----------------------------------
$header = @(
  '',
  ('=' * 72),
  ("[{0}] เริ่มเซิร์ฟเวอร์ FocusPet" -f (Get-Stamp 'yyyy-MM-dd HH:mm:ss')),
  ("  node        : {0} ({1})" -f (& $nodeCmd.Source --version), $nodeCmd.Source),
  ("  โฟลเดอร์งาน : {0}" -f $repoRoot),
  ("  ที่อยู่      : http://{0}:{1}" -f $BindHost, $Port),
  ("  ฐานข้อมูล   : {0}" -f $env:DB_PATH),
  ("  log         : {0}" -f $logFile),
  ("  ลบ log เก่า : {0} ไฟล์ (เกิน {1} วัน)" -f $removed, $LogKeepDays),
  ('=' * 72)
)
Add-Content -LiteralPath $logFile -Value $header -Encoding utf8

if ($Check) {
  Write-Host 'ตรวจความพร้อมผ่าน — ไม่ได้สตาร์ตเซิร์ฟเวอร์ (โหมด -Check)'
  Write-Host ("log อยู่ที่: {0}" -f $logFile)
  exit 0
}

# ---- 4) รันเซิร์ฟเวอร์ แล้วต่อท้าย log ---------------------------------------
# 2>&1 รวม stderr เข้า stdout  →  ส่งผ่าน pipeline เติมเวลาหน้าบรรทัด  →  ต่อท้ายไฟล์
#
# สำคัญ: node เขียน "ExperimentalWarning: SQLite is an experimental feature" ลง stderr
# ถ้าปล่อยให้ $ErrorActionPreference = 'Stop' เห็น stderr จาก native command
# PowerShell จะโยน NativeCommandError แล้วเซิร์ฟเวอร์จะถูกฆ่าทิ้งทันทีที่สตาร์ต
# จึงต้อง (ก) ปิด warning ตัวนี้ที่ตัว node เอง และ (ข) ไม่ให้ stderr เป็น error ในบล็อกนี้
$previousErrorAction = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
try {
  & $nodeCmd.Source '--disable-warning=ExperimentalWarning' 'server/index.js' 2>&1 |
    ForEach-Object { "[{0}] {1}" -f (Get-Stamp 'HH:mm:ss'), $_ } |
    Add-Content -LiteralPath $logFile -Encoding utf8
  $code = $LASTEXITCODE
} catch {
  Add-Content -LiteralPath $logFile -Value ("[{0}] ! เซิร์ฟเวอร์หยุดเพราะข้อผิดพลาด: {1}" -f (Get-Stamp 'HH:mm:ss'), $_.Exception.Message) -Encoding utf8
  $code = 1
} finally {
  $ErrorActionPreference = $previousErrorAction
}

if ($null -eq $code) { $code = 0 }
Add-Content -LiteralPath $logFile -Value ("[{0}] เซิร์ฟเวอร์หยุดทำงาน (exit code {1})" -f (Get-Stamp 'yyyy-MM-dd HH:mm:ss'), $code) -Encoding utf8

# ส่ง exit code กลับให้ Task Scheduler — ถ้าไม่ใช่ 0 ระบบจะสั่งรีสตาร์ตตามที่ตั้งไว้
exit $code
