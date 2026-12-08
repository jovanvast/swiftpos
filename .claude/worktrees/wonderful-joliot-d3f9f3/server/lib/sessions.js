// server/lib/sessions.js — plain server-side session tokens (no JWT needed
// for a handful of trusted LAN terminals).
import crypto from "node:crypto";

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12h fixed expiry; re-login to refresh

export function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString("hex");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  db.prepare("INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .run(token, userId, now.toISOString(), expiresAt.toISOString());
  return token;
}

/** Returns the associated user row, or null if the token is missing/expired. */
export function validateToken(db, token) {
  if (!token) return null;
  const row = db.prepare(
    "SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id " +
    "WHERE sessions.token = ? AND sessions.expires_at > ?"
  ).get(token, new Date().toISOString());
  return row || null;
}

export function deleteSession(db, token) {
  db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
}

/** Lazily sweep expired sessions — called opportunistically on login. */
export function sweepExpiredSessions(db) {
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(new Date().toISOString());
}
