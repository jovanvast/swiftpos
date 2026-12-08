// js/auth.js — multi-user login (PBKDF2 hashes in IndexedDB settings)
import { getSetting, setSetting } from "./db.js";

const SESSION_KEY = "vast_auth_session";
const SESSION_USER_KEY = "vast_auth_user_id";
const USERS_KEY = "authUsers";
const ITERATIONS = 120_000;
const LEGACY_AUTH_KEYS = ["authUsername", "authSalt", "authHash", "authIterations"];
// H2: passwords must be at least 8 characters.
const MIN_PASSWORD_LENGTH = 8;
const DEFAULT_USERNAME = "admin";
const DEFAULT_PASSWORD = "admin";

function toBase64(buf) {
  const bytes = buf instanceof ArrayBuffer ? new Uint8Array(buf) : buf;
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function fromBase64(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveHash(password, saltBytes, iterations = ITERATIONS) {
  const enc = new TextEncoder();
  const material = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: saltBytes, iterations, hash: "SHA-256" },
    material,
    256
  );
  return toBase64(bits);
}

async function hashPassword(password) {
  const pass = String(password || "");
  if (pass.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await deriveHash(pass, salt, ITERATIONS);
  return { salt: toBase64(salt), hash, iterations: ITERATIONS };
}

function normalizeUsername(username) {
  return String(username || "").trim();
}

function usernameTaken(users, username, exceptId = null) {
  const name = normalizeUsername(username).toLowerCase();
  return users.some(u =>
    u.id !== exceptId && String(u.username || "").trim().toLowerCase() === name
  );
}

async function loadUsersRaw() {
  await migrateLegacyAuth();
  const users = await getSetting(USERS_KEY, []);
  return Array.isArray(users) ? users : [];
}

async function saveUsers(users) {
  await setSetting(USERS_KEY, users);
}

async function migrateLegacyAuth() {
  const users = await getSetting(USERS_KEY, null);
  if (Array.isArray(users) && users.length) return;

  const hash = await getSetting("authHash", null);
  const salt = await getSetting("authSalt", null);
  if (typeof hash !== "string" || !hash || typeof salt !== "string" || !salt) return;

  const legacyUser = {
    id: crypto.randomUUID(),
    username: (await getSetting("authUsername", "admin")) || "admin",
    salt,
    hash,
    iterations: Number(await getSetting("authIterations", ITERATIONS)) || ITERATIONS,
    role: "admin",
    createdAt: new Date().toISOString(),
  };
  await saveUsers([legacyUser]);
  for (const key of LEGACY_AUTH_KEYS) {
    try { await setSetting(key, null); } catch { /* ignore */ }
  }
}

export function isAuthSessionActive() {
  try {
    return sessionStorage.getItem(SESSION_KEY) === "1" && !!sessionStorage.getItem(SESSION_USER_KEY);
  } catch {
    return false;
  }
}

export function setAuthSession(active, userId = null) {
  try {
    if (active && userId) {
      sessionStorage.setItem(SESSION_KEY, "1");
      sessionStorage.setItem(SESSION_USER_KEY, userId);
    } else {
      sessionStorage.removeItem(SESSION_KEY);
      sessionStorage.removeItem(SESSION_USER_KEY);
    }
  } catch { /* private mode */ }
}

export function getCurrentUserId() {
  try {
    return sessionStorage.getItem(SESSION_USER_KEY);
  } catch {
    return null;
  }
}

export async function isAuthConfigured() {
  const users = await loadUsersRaw();
  return users.length > 0;
}

export async function listUsers() {
  const users = await loadUsersRaw();
  return users.map(({ id, username, role, createdAt }) => ({
    id,
    username,
    role: role || "staff",
    createdAt,
  }));
}

export async function getCurrentUser() {
  const id = getCurrentUserId();
  if (!id) return null;
  const users = await loadUsersRaw();
  return users.find(u => u.id === id) || null;
}

export async function getAuthUsername() {
  const user = await getCurrentUser();
  if (user) return user.username;
  const users = await loadUsersRaw();
  return users[0]?.username || "admin";
}

export async function isCurrentUserAdmin() {
  const user = await getCurrentUser();
  return user?.role === "admin";
}

/**
 * H2: true when the signed-in account still uses the well-known default
 * credential — either because it was auto-provisioned with the flag set, or
 * because it's a legacy install whose "admin" account "admin" still unlocks.
 */
export async function isDefaultPasswordActive() {
  const user = await getCurrentUser();
  if (!user) return false;
  if (user.mustChangePassword) return true;
  if (String(user.username || "").trim().toLowerCase() !== DEFAULT_USERNAME) return false;
  try {
    return await verifyUserPassword(user, DEFAULT_PASSWORD);
  } catch {
    return false;
  }
}

async function verifyUserPassword(user, password) {
  if (!user?.salt || !user?.hash) return false;
  const iterations = Number(user.iterations) || ITERATIONS;
  const candidate = await deriveHash(String(password || ""), fromBase64(user.salt), iterations);
  return candidate === user.hash;
}

export async function setupAuth(username, password) {
  const users = await loadUsersRaw();
  if (users.length) throw new Error("Login already exists. Sign in instead.");
  const user = normalizeUsername(username) || "admin";
  const creds = await hashPassword(password);
  const record = {
    id: crypto.randomUUID(),
    username: user,
    ...creds,
    role: "admin",
    createdAt: new Date().toISOString(),
  };
  await saveUsers([record]);
  setAuthSession(true, record.id);
  return user;
}

export async function verifyLogin(username, password) {
  const users = await loadUsersRaw();
  if (!users.length) return false;

  const name = normalizeUsername(username).toLowerCase();
  const user = users.find(u => String(u.username || "").trim().toLowerCase() === name);
  if (!user) {
    await deriveHash(String(password || ""), crypto.getRandomValues(new Uint8Array(16)), ITERATIONS);
    return false;
  }

  const ok = await verifyUserPassword(user, password);
  if (!ok) return false;
  setAuthSession(true, user.id);
  return true;
}

export async function changePassword(currentPassword, newPassword) {
  const user = await getCurrentUser();
  if (!user) throw new Error("Not signed in.");
  const ok = await verifyUserPassword(user, currentPassword);
  if (!ok) throw new Error("Current password is incorrect.");

  const creds = await hashPassword(newPassword);
  const users = await loadUsersRaw();
  const idx = users.findIndex(u => u.id === user.id);
  if (idx < 0) throw new Error("User account not found.");
  // Clear the default-credential flag — the account is now secured (H2).
  users[idx] = { ...users[idx], ...creds, mustChangePassword: false };
  await saveUsers(users);
}

export async function changeUsername(newUsername, currentPassword) {
  const user = await getCurrentUser();
  if (!user) throw new Error("Not signed in.");
  const next = normalizeUsername(newUsername);
  if (!next) throw new Error("Username is required.");
  if (next.length < 2) throw new Error("Username must be at least 2 characters.");

  const ok = await verifyUserPassword(user, currentPassword);
  if (!ok) throw new Error("Current password is incorrect.");

  const users = await loadUsersRaw();
  if (usernameTaken(users, next, user.id)) throw new Error("That username is already taken.");

  const idx = users.findIndex(u => u.id === user.id);
  if (idx < 0) throw new Error("User account not found.");
  users[idx] = { ...users[idx], username: next };
  await saveUsers(users);
  return next;
}

export async function addUser(username, password, role = "staff") {
  if (!(await isCurrentUserAdmin())) throw new Error("Only an admin can add users.");

  const name = normalizeUsername(username);
  if (!name) throw new Error("Username is required.");
  if (name.length < 2) throw new Error("Username must be at least 2 characters.");

  const users = await loadUsersRaw();
  if (usernameTaken(users, name)) throw new Error("That username is already taken.");

  const creds = await hashPassword(password);
  const record = {
    id: crypto.randomUUID(),
    username: name,
    ...creds,
    role: role === "admin" ? "admin" : "staff",
    createdAt: new Date().toISOString(),
  };
  users.push(record);
  await saveUsers(users);
  return record;
}

export async function removeUser(userId) {
  if (!(await isCurrentUserAdmin())) throw new Error("Only an admin can remove users.");

  const currentId = getCurrentUserId();
  if (userId === currentId) throw new Error("You cannot remove your own account while signed in.");

  const users = await loadUsersRaw();
  const target = users.find(u => u.id === userId);
  if (!target) throw new Error("User not found.");

  const admins = users.filter(u => u.role === "admin");
  if (target.role === "admin" && admins.length <= 1) {
    throw new Error("At least one admin account must remain.");
  }

  await saveUsers(users.filter(u => u.id !== userId));
  return target.username;
}

export function logout() {
  setAuthSession(false);
}

/**
 * Dev-only bypass — signs straight in without a password when the caller has
 * already confirmed `window.electronAPI.devSkipLogin` is true (set only via
 * VASTPOS_DEV_SKIP_LOGIN=1 in the launching environment). Always uses a
 * dedicated dev-admin account: creates it if missing (never touches or signs
 * into any other existing account, even if one is already configured), or
 * signs into it directly if it already exists. Never called from the normal
 * login/setup UI paths.
 */
export async function devAutoLogin() {
  const DEV_USERNAME = "dev-admin";
  const DEV_PASSWORD = "dev-admin-skip-login";

  const users = await loadUsersRaw();
  let devUser = users.find(u => normalizeUsername(u.username).toLowerCase() === DEV_USERNAME);

  if (!devUser) {
    const creds = await hashPassword(DEV_PASSWORD);
    devUser = {
      id: crypto.randomUUID(),
      username: DEV_USERNAME,
      ...creds,
      role: "admin",
      createdAt: new Date().toISOString(),
    };
    users.push(devUser);
    await saveUsers(users);
  }

  setAuthSession(true, devUser.id);
  return devUser.username;
}

/** Strip auth secrets from a settings object (e.g. before sharing a backup). */
export function stripAuthFromSettings(settings) {
  if (!settings || typeof settings !== "object") return settings;
  const out = { ...settings };
  delete out[USERS_KEY];
  for (const k of LEGACY_AUTH_KEYS) delete out[k];
  return out;
}
