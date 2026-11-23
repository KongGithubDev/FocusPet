#Requires -Version 5.1
<#
.SYNOPSIS
  ติดตั้ง FocusPet เป็นงานอัตโนมัติบน Windows 11 (Scheduled Task) — รันเองทุกครั้งที่เปิดเครื่อง

.DESCRIPTION
  สร้างงานใน Task Scheduler สองงาน:

    FocusPet          รันตอนเปิดเครื่อง (ไม่ต้องรอใครล็อกอิน) เรียก deploy\run-server.ps1
                      ซึ่งจะตั้ง env, เขียน log รายวันลง logs\focuspet-YYYYMMDD.log
                      และลบ log ที่เก่ากว่า 14 วันให้เอง
    FocusPet-Backup   รันทุกวัน 22:00 สั่ง npm run backup (สำรองฐานข้อมูล + ตรวจไฟล์สำเนา)

  สคริปต์นี้รันซ้ำได้ (idempotent) — ถ้ามีงานชื่อเดิมอยู่แล้วจะลบทิ้งก่อนสร้างใหม่

.PARAMETER Uninstall
  ลบงานทั้งสองออกจาก Task Scheduler (ไม่ลบไฟล์ฐานข้อมูลหรือไฟล์สำรอง)

.PARAMETER Port
  พอร์ตที่เซิร์ฟเวอร์ฟัง ค่าตั้งต้น 3000

.PARAMETER NoStart
  ติดตั้งแล้วไม่ต้องสั่งเริ่มงานทันที (รอให้เปิดเครื่องครั้งถัดไป)

.EXAMPLE
  # เปิด PowerShell 7 แบบ "Run as administrator" แล้วรันที่โฟลเดอร์โปรเจกต์
  powershell -NoProfile -ExecutionPolicy Bypass -File .\deploy\install-windows-service.ps1

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\deploy\install-windows-service.ps1 -Uninstall
#>
[CmdletBinding()]
param(
  [switch]$Uninstall,
  [int]$Port = 3000,
  [switch]$NoStart
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$TASK_SERVER = 'FocusPet'
$TASK_BACKUP = 'FocusPet-Backup'

$repoRoot = Split-Path -Parent $PSScriptRoot
$runner = Join-Path $PSScriptRoot 'run-server.ps1'
$logDir = Join-Path $repoRoot 'logs'

function Write-Head {
  param([string]$Text)
  Write-Host ''
  Write-Host ('── ' + $Text + ' ' + ('─' * [Math]::Max(1, 60 - $Text.Length))) -ForegroundColor Cyan
}

function Remove-TaskIfExists {
  param([string]$Name)
  # -ErrorAction SilentlyContinue เพราะ Get-ScheduledTask โวยถ้าไม่มีงานชื่อนี้
  $existing = Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
  if ($existing) {
    try { Stop-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue } catch { }
    Unregister-ScheduledTask -TaskName $Name -Confirm:$false
    Write-Host ("  • ลบงานเดิม '{0}' แล้ว" -f $Name) -ForegroundColor DarkYellow
    return $true
  }
  return $false
}

# ===========================================================================
#  โหมดถอนการติดตั้ง
# ===========================================================================
if ($Uninstall) {
  Write-Head 'ถอนการติดตั้ง FocusPet'
  $a = Remove-TaskIfExists -Name $TASK_SERVER
  $b = Remove-TaskIfExists -Name $TASK_BACKUP
  if (-not ($a -or $b)) {
    Write-Host '  • ไม่พบงาน FocusPet ใน Task Scheduler (ไม่มีอะไรต้องลบ)'
  }
  Write-Host ''
  Write-Host 'ถอนการติดตั้งเสร็จแล้ว' -ForegroundColor Green
  Write-Host 'ข้อมูลใน data\ และไฟล์สำรองใน backups\ ยังอยู่ครบ — ลบเองถ้าไม่ต้องการแล้ว'
  Write-Host ''
  exit 0
}

# ===========================================================================
#  1) ตรวจความพร้อมของเครื่อง
# ===========================================================================
Write-Head 'ตรวจความพร้อมของเครื่อง'

# --- ตรวจว่ารันด้วยสิทธิ์ผู้ดูแลเครื่อง (จำเป็นสำหรับงานที่เริ่มตอนเปิดเครื่อง) ---
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
  ).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  Write-Error @'
! ต้องรันด้วยสิทธิ์ผู้ดูแลเครื่อง
  วิธีทำ: กดปุ่ม Start → พิมพ์ "PowerShell 7" → คลิกขวา → Run as administrator
  แล้วรันคำสั่งนี้อีกครั้ง
'@
  exit 1
}
Write-Host '  • สิทธิ์ผู้ดูแลเครื่อง: ผ่าน' -ForegroundColor Green

# --- ตรวจเวอร์ชัน Node (node:sqlite ต้อง 22.5 ขึ้นไป) ---
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Error @'
! ไม่พบคำสั่ง node
  ติดตั้ง Node.js รุ่น LTS (22.5 ขึ้นไป) จาก https://nodejs.org แล้วเปิด PowerShell ใหม่
'@
  exit 1
}

$nodeRaw = (& $nodeCmd.Source --version).Trim()           # เช่น "v22.11.0"
$nodeVer = [version]($nodeRaw.TrimStart('v') -replace '-.*$', '')
$minVer = [version]'22.5.0'
if ($nodeVer -lt $minVer) {
  Write-Error ("! Node {0} เก่าเกินไป — โปรเจกต์นี้ใช้โมดูล node:sqlite ซึ่งต้องการ {1} ขึ้นไป`n  ดาวน์โหลดรุ่นใหม่จาก https://nodejs.org" -f $nodeRaw, $minVer)
  exit 1
}
Write-Host ("  • Node {0}: ผ่าน (ต้องการ >= {1})" -f $nodeRaw, $minVer) -ForegroundColor Green

# --- ตรวจว่ามี pwsh (PowerShell 7) ให้ Task Scheduler เรียก ---
# PowerShell 7 ถ้ามี · ไม่มีก็ใช้ powershell.exe 5.1 ที่ติดมากับ Windows (Server 2016 ไม่มี pwsh)
$pwshCmd = Get-Command pwsh -ErrorAction SilentlyContinue
if (-not $pwshCmd) {
  $pwshCmd = Get-Command powershell -ErrorAction SilentlyContinue
}
if (-not $pwshCmd) {
  Write-Error '! ไม่พบทั้ง pwsh.exe และ powershell.exe'
  exit 1
}
Write-Host ("  • PowerShell: ผ่าน ({0})" -f $pwshCmd.Source) -ForegroundColor Green

# --- ตรวจว่ามี npm (ใช้ในงานสำรองข้อมูล) ---
$npmCmd = Get-Command npm -ErrorAction SilentlyContinue
if (-not $npmCmd) {
  Write-Error '! ไม่พบคำสั่ง npm — ติดตั้ง Node.js ใหม่โดยติ๊กให้ติดตั้ง npm ด้วย'
  exit 1
}
Write-Host '  • npm: ผ่าน' -ForegroundColor Green

# --- ตรวจว่าไฟล์ที่จำเป็นอยู่ครบ ---
foreach ($needed in @($runner, (Join-Path $repoRoot 'server\index.js'), (Join-Path $repoRoot 'package.json'))) {
  if (-not (Test-Path -LiteralPath $needed)) {
    Write-Error ("! ไม่พบไฟล์ {0} — รันสคริปต์นี้จากโฟลเดอร์โปรเจกต์ FocusPet" -f $needed)
    exit 1
  }
}
Write-Host ("  • โฟลเดอร์โปรเจกต์: {0}" -f $repoRoot) -ForegroundColor Green

if (-not (Test-Path -LiteralPath $logDir)) {
  New-Item -ItemType Directory -Path $logDir -Force | Out-Null
}

# ===========================================================================
#  2) สร้างงาน FocusPet — รันเซิร์ฟเวอร์ตอนเปิดเครื่อง
# ===========================================================================
Write-Head ("สร้างงาน '" + $TASK_SERVER + "'")
Remove-TaskIfExists -Name $TASK_SERVER | Out-Null

# ผู้ใช้ที่งานจะรันด้วย = ผู้ใช้ที่กำลังรันสคริปต์นี้
$currentUser = [Security.Principal.WindowsIdentity]::GetCurrent().Name

# LogonType S4U = รันได้ตอนเปิดเครื่องโดยไม่ต้องเก็บรหัสผ่านไว้ และไม่ต้องรอใครล็อกอิน
# RunLevel Highest = สิทธิ์สูงสุด (เผื่อต้องเปิดพอร์ตหรือเขียนไฟล์ในที่หวง)
$principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType S4U -RunLevel Highest

# -File ทำให้ไม่ต้องกังวลเรื่องเครื่องหมายคำพูดซ้อนกัน
$serverAction = New-ScheduledTaskAction `
  -Execute $pwshCmd.Source `
  -Argument ('-NoProfile -ExecutionPolicy Bypass -File "{0}" -Port {1}' -f $runner, $Port) `
  -WorkingDirectory $repoRoot

# รันตอนเปิดเครื่อง + หน่วง 30 วินาที รอให้เครือข่ายพร้อม
$startupTrigger = New-ScheduledTaskTrigger -AtStartup
$startupTrigger.Delay = 'PT30S'

# ค่าตั้งของงาน:
#   RestartCount/RestartInterval  ล้มแล้วลองใหม่ 999 ครั้ง เว้นครั้งละ 1 นาที
#   ExecutionTimeLimit 0          ไม่จำกัดเวลารัน (เซิร์ฟเวอร์ต้องรันค้างไว้)
#   MultipleInstances IgnoreNew   ถ้ามีตัวที่รันอยู่แล้ว ไม่สร้างตัวซ้อน
#   StartWhenAvailable            ถ้าพลาดรอบไป ให้รันทันทีที่ทำได้
#   DontStopIfGoingOnBatteries    ถอดปลั๊กแล้วอย่าหยุดเซิร์ฟเวอร์
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -RestartCount 999 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit (New-TimeSpan -Seconds 0) `
  -MultipleInstances IgnoreNew

Register-ScheduledTask `
  -TaskName $TASK_SERVER `
  -Description 'FocusPet — เซิร์ฟเวอร์เกมเลี้ยงสัตว์จากการโฟกัสระหว่างเรียน (รันตอนเปิดเครื่อง)' `
  -Action $serverAction `
  -Trigger $startupTrigger `
  -Principal $principal `
  -Settings $settings `
  -Force | Out-Null

Write-Host ("  • สร้างงาน '{0}' แล้ว — รันตอนเปิดเครื่อง (หน่วง 30 วินาที) ด้วยผู้ใช้ {1}" -f $TASK_SERVER, $currentUser) -ForegroundColor Green

# ===========================================================================
#  3) สร้างงาน FocusPet-Backup — สำรองฐานข้อมูลทุกวัน 22:00
# ===========================================================================
Write-Head ("สร้างงาน '" + $TASK_BACKUP + "'")
Remove-TaskIfExists -Name $TASK_BACKUP | Out-Null

# เรียก npm run backup ผ่าน PowerShell เพื่อให้ต่อท้าย log รายวันได้
# (*>&1 รวมทุก stream เข้า stdout แล้วเขียนลง logs\focuspet-backup-YYYYMMDD.log
#  ชื่อไฟล์ขึ้นต้นด้วย focuspet- จึงถูกลบอัตโนมัติพร้อม log อื่นเมื่อเกิน 14 วัน)
#
# ใช้ ToString(...InvariantCulture) ไม่ใช่ Get-Date -Format เพราะเครื่องที่ตั้งภาษาไทย
# ใช้ปฏิทินพุทธศักราช จะได้ชื่อไฟล์ 2569xxxx แทน 2026xxxx (ไม่ตรงกับไฟล์สำรองของ backup.js)
$backupInner = "npm run backup *>&1 | Add-Content -LiteralPath (Join-Path 'logs' ('focuspet-backup-' + (Get-Date).ToString('yyyyMMdd', [System.Globalization.CultureInfo]::InvariantCulture) + '.log')) -Encoding utf8"
$backupAction = New-ScheduledTaskAction `
  -Execute $pwshCmd.Source `
  -Argument ('-NoProfile -ExecutionPolicy Bypass -Command "{0}"' -f $backupInner) `
  -WorkingDirectory $repoRoot

$backupTrigger = New-ScheduledTaskTrigger -Daily -At '22:00'

# งานสำรองไม่ต้องรันค้าง — จำกัดเวลาไว้ 1 ชั่วโมง และลองใหม่ 3 ครั้งถ้าล้ม
$backupSettings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 10) `
  -ExecutionTimeLimit (New-TimeSpan -Hours 1) `
  -MultipleInstances IgnoreNew

Register-ScheduledTask `
  -TaskName $TASK_BACKUP `
  -Description 'FocusPet — สำรองฐานข้อมูลทุกวัน 22:00 (npm run backup) เก็บย้อนหลัง 14 วัน' `
  -Action $backupAction `
  -Trigger $backupTrigger `
  -Principal $principal `
  -Settings $backupSettings `
  -Force | Out-Null

Write-Host ("  • สร้างงาน '{0}' แล้ว — ทุกวัน 22:00" -f $TASK_BACKUP) -ForegroundColor Green

# ===========================================================================
#  4) เริ่มเซิร์ฟเวอร์ทันที (ไม่ต้องรอเปิดเครื่องใหม่)
# ===========================================================================
if (-not $NoStart) {
  Write-Head 'เริ่มเซิร์ฟเวอร์'
  Start-ScheduledTask -TaskName $TASK_SERVER
  Write-Host '  • สั่งเริ่มงานแล้ว (รออีกสักครู่ให้เซิร์ฟเวอร์พร้อม)' -ForegroundColor Green
}

# ===========================================================================
#  5) สรุปวิธีใช้งานต่อ
# ===========================================================================
$logPattern = Join-Path $logDir 'focuspet-YYYYMMDD.log'

Write-Host ''
Write-Host '===========================================================================' -ForegroundColor Green
Write-Host ' ติดตั้งเสร็จแล้ว — สิ่งที่ต้องรู้ต่อ' -ForegroundColor Green
Write-Host '===========================================================================' -ForegroundColor Green
Write-Host ''
Write-Host '[1] ตรวจว่างานถูกสร้างจริง' -ForegroundColor Yellow
Write-Host '      Get-ScheduledTask FocusPet'
Write-Host '      Get-ScheduledTask FocusPet-Backup'
Write-Host '      Get-ScheduledTaskInfo FocusPet        # ดูผลการรันครั้งล่าสุด (LastTaskResult = 0 คือปกติ)'
Write-Host ''
Write-Host '[2] ตรวจว่าเซิร์ฟเวอร์ตอบจริง (ต้องได้ {"ok":true})' -ForegroundColor Yellow
Write-Host ("      curl.exe -s http://127.0.0.1:{0}/healthz" -f $Port)
Write-Host ("      Invoke-RestMethod http://127.0.0.1:{0}/healthz   # ถ้าไม่มี curl" -f $Port)
Write-Host ''
Write-Host '[3] เริ่ม / หยุด / รีสตาร์ต' -ForegroundColor Yellow
Write-Host '      Start-ScheduledTask FocusPet          # เริ่ม'
Write-Host '      Stop-ScheduledTask  FocusPet          # หยุด'
Write-Host '      Stop-ScheduledTask FocusPet; Start-ScheduledTask FocusPet    # รีสตาร์ต (ใช้ตอนอัปเดตโค้ด)'
Write-Host '      Disable-ScheduledTask FocusPet        # ปิดไม่ให้ขึ้นตอนเปิดเครื่อง'
Write-Host '      Enable-ScheduledTask  FocusPet        # เปิดกลับ'
Write-Host ''
Write-Host '[4] log อยู่ที่ไหน' -ForegroundColor Yellow
Write-Host ("      {0}" -f $logPattern)
Write-Host ("      Get-Content -Tail 50 -Wait (Join-Path '{0}' ('focuspet-' + (Get-Date).ToString('yyyyMMdd',[cultureinfo]::InvariantCulture) + '.log'))" -f $logDir)
Write-Host '      (ชื่อไฟล์ใช้ปี ค.ศ. เสมอ — เครื่องภาษาไทยต้องใส่ InvariantCulture ไม่งั้นได้ปี พ.ศ.)'
Write-Host '      (ไฟล์ log เก่ากว่า 14 วันจะถูกลบอัตโนมัติทุกครั้งที่เซิร์ฟเวอร์เริ่มทำงาน)'
Write-Host ("      log การสำรองข้อมูล: {0}" -f (Join-Path $logDir 'focuspet-backup-YYYYMMDD.log'))
Write-Host ''
Write-Host '[5] สำรอง / กู้คืนข้อมูล' -ForegroundColor Yellow
Write-Host '      npm run backup                        # สำรองเดี๋ยวนี้'
Write-Host '      Start-ScheduledTask FocusPet-Backup   # ทดสอบงานสำรองอัตโนมัติ'
Write-Host '      node scripts/restore.js               # ดูรายการไฟล์สำรอง'
Write-Host '      Stop-ScheduledTask FocusPet; node scripts/restore.js backups\app-....db --yes'
Write-Host '      (ต้องหยุดเซิร์ฟเวอร์ก่อนกู้คืนเสมอ)'
Write-Host ''
Write-Host '[6] สำคัญมาก: ห้ามให้เครื่องหลับตอนเสียบปลั๊ก' -ForegroundColor Red
Write-Host '    ถ้าเครื่องหลับ นักเรียนจะต่อเซิร์ฟเวอร์ไม่ได้ทั้งห้อง รันคำสั่งนี้ครั้งเดียว:'
Write-Host '      powercfg /change standby-timeout-ac 0'
Write-Host '      powercfg /change hibernate-timeout-ac 0'
Write-Host '      powercfg /change monitor-timeout-ac 10     # ปิดแค่จอได้ ไม่กระทบเซิร์ฟเวอร์'
Write-Host '    ตรวจผล: powercfg /query SCHEME_CURRENT SUB_SLEEP'
Write-Host ''
Write-Host '[7] ถอนการติดตั้ง' -ForegroundColor Yellow
Write-Host '      pwsh -NoProfile -File .\deploy\install-windows-service.ps1 -Uninstall'
Write-Host ''
Write-Host 'อ่านคู่มือปฏิบัติการฉบับเต็มได้ที่ deploy\README.md' -ForegroundColor Cyan
Write-Host ''
