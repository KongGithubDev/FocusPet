import { newToken, sha256 } from './lib.js';

export const COOKIE_NAME = 'fp_sid';
export const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;

export function createSession(db, userId, { ip, ua, now }) {
  const token = newToken();
  db.prepare(
    `INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at, last_seen, ip, ua)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(sha256(token), userId, now, now + SESSION_TTL_MS, now, ip ?? null, (ua ?? '').slice(0, 200));
  return token;
}

export function findSession(db, token, now) {
  if (!token || typeof token !== 'string') return null;
  const row = db
    .prepare(
      `SELECT s.token_hash, s.expires_at, s.last_seen, u.id, u.username, u.role, u.display_name, u.class_id, u.disabled,
              u.must_change_password
         FROM auth_sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?`,
    )
    .get(sha256(token));
  if (!row) return null;
  if (row.expires_at <= now || row.disabled) return null;
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    displayName: row.display_name,
    classId: row.class_id,
    mustChangePassword: Boolean(row.must_change_password),
    lastSeen: row.last_seen,
  };
}

export function touchSession(db, token, now) {
  db.prepare('UPDATE auth_sessions SET last_seen = ? WHERE token_hash = ?').run(now, sha256(token));
}

export function destroySession(db, token) {
  if (!token) return;
  db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(sha256(token));
}

export function destroyUserSessions(db, userId) {
  db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(userId);
}

export function purgeExpired(db, now) {
  return db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(now).changes;
}
