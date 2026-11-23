import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/** Timezone used to bucket "days" (streaks, daily caps). Default: Asia/Bangkok. */
export const TZ_OFFSET_MINUTES = Number(process.env.TZ_OFFSET_MINUTES ?? 420);

export function dayKey(ms = Date.now()) {
  return new Date(ms + TZ_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10);
}

export function shiftDayKey(key, deltaDays) {
  const d = new Date(`${key}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

const SCHEMA_V1 = `
CREATE TABLE classes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('student','teacher','admin')),
  display_name TEXT NOT NULL,
  class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL,
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE subjects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  teacher_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  points_per_bottle REAL NOT NULL DEFAULT 1,
  min_bottles INTEGER NOT NULL DEFAULT 1,
  focus_seconds INTEGER NOT NULL DEFAULT 600,
  daily_cap INTEGER NOT NULL DEFAULT 8,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_subjects_class ON subjects(class_id, active);

CREATE TABLE pets (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  species TEXT NOT NULL,
  fullness REAL NOT NULL DEFAULT 70,
  happiness REAL NOT NULL DEFAULT 70,
  decays_at INTEGER NOT NULL,
  born_at INTEGER NOT NULL
);

CREATE TABLE focus_sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('running','completed','failed','cancelled','expired')),
  started_at INTEGER NOT NULL,
  last_beat_at INTEGER NOT NULL,
  hidden_at INTEGER,
  wake_at INTEGER,
  ended_at INTEGER,
  gap_seconds INTEGER,
  required_seconds INTEGER NOT NULL,
  reward_bottles INTEGER NOT NULL DEFAULT 0,
  fail_reason TEXT,
  flags TEXT,
  ip TEXT,
  ua TEXT
);
CREATE INDEX idx_focus_user ON focus_sessions(user_id, started_at DESC);
CREATE INDEX idx_focus_state ON focus_sessions(state, started_at);

CREATE TABLE xp_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  ref TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_xp_user_subject ON xp_ledger(user_id, subject_id);

CREATE TABLE treat_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  ref TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_treat_user ON treat_ledger(user_id);

CREATE TABLE redemptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  bottles INTEGER NOT NULL,
  points REAL NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','cancelled')),
  student_note TEXT,
  teacher_note TEXT,
  decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE INDEX idx_redemptions_subject ON redemptions(subject_id, status);
CREATE INDEX idx_redemptions_user ON redemptions(user_id, created_at DESC);

CREATE TABLE auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  ip TEXT,
  ua TEXT
);
CREATE INDEX idx_auth_expires ON auth_sessions(expires_at);

CREATE TABLE audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id INTEGER,
  action TEXT NOT NULL,
  meta TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_audit_created ON audit(created_at DESC);

CREATE VIEW v_wallet AS
  SELECT user_id, subject_id, SUM(delta) AS bottles
  FROM xp_ledger GROUP BY user_id, subject_id;
`;

// v2: นับจำนวน heartbeat เพื่อตรวจว่าหน้ากำลังทำงานอยู่จริงก่อนปิดจอ
const MIGRATION_V2 = `
ALTER TABLE focus_sessions ADD COLUMN beat_count INTEGER NOT NULL DEFAULT 0;
`;

// v3: เก็บผลวัดจากแอป Android (ScreenState) เพื่อตรวจทานย้อนหลัง
const MIGRATION_V3 = `
ALTER TABLE focus_sessions ADD COLUMN native_ms INTEGER;
ALTER TABLE focus_sessions ADD COLUMN platform TEXT;
`;

// v4: บังคับเปลี่ยนรหัสผ่านครั้งแรก + บันทึกเวลาที่ได้รับความยินยอม (PDPA)
const MIGRATION_V4 = `
ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN consent_at INTEGER;
ALTER TABLE users ADD COLUMN password_changed_at INTEGER;
`;

// v5: ทะเบียนนักเรียนย้ายเข้าฐานข้อมูล (import จาก CSV ได้) แทนการ hardcode ในไฟล์
const MIGRATION_V5 = `
CREATE TABLE roster (
  student_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  class_code TEXT NOT NULL,
  class_name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_roster_class ON roster(class_code);
`;

// v6: ตารางเรียนแยกตามห้อง (เดิม hardcode ไฟล์เดียวให้ทุกคนเห็นเหมือนกัน)
const MIGRATION_V6 = `
CREATE TABLE timetables (
  class_id INTEGER PRIMARY KEY REFERENCES classes(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);
`;

const MIGRATIONS = [SCHEMA_V1, MIGRATION_V2, MIGRATION_V3, MIGRATION_V4, MIGRATION_V5, MIGRATION_V6];

export function openDb(file = process.env.DB_PATH ?? resolve('data/app.db')) {
  if (file !== ':memory:') mkdirSync(dirname(resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

function migrate(db) {
  const current = Number(db.prepare('PRAGMA user_version').get().user_version ?? 0);
  for (let version = current; version < MIGRATIONS.length; version++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[version]);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

/** Run `fn` inside a transaction (node:sqlite has no helper). */
export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* already rolled back */
    }
    throw err;
  }
}
