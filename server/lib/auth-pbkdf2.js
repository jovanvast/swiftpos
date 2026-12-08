// server/lib/auth-pbkdf2.js — server-side port of js/auth.js's password scheme.
// Same algorithm (PBKDF2-SHA256, 120,000 iterations, 16-byte salt, 256-bit key,
// base64-encoded salt/hash) so an existing client-side account's salt/hash can
// be migrated into the server's `users` table byte-for-byte, with no rehash.
import crypto from "node:crypto";

export const ITERATIONS = 120_000;
export const MIN_PASSWORD_LENGTH = 8;

/** Constant-time string comparison to prevent a timing side-channel. */
export function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function deriveHash(password, saltBuf, iterations = ITERATIONS) {
  return crypto.pbkdf2Sync(String(password || ""), saltBuf, iterations, 32, "sha256").toString("base64");
}

export function hashPassword(password) {
  const pass = String(password || "");
  if (pass.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  const salt = crypto.randomBytes(16);
  const hash = deriveHash(pass, salt, ITERATIONS);
  return { salt: salt.toString("base64"), hash, iterations: ITERATIONS };
}

export function verifyPassword(user, password) {
  if (!user?.salt || !user?.hash) return false;
  const iterations = Number(user.iterations) || ITERATIONS;
  const candidate = deriveHash(String(password || ""), Buffer.from(user.salt, "base64"), iterations);
  return constantTimeEqual(candidate, user.hash);
}
