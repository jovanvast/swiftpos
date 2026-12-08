// js/auth.js — thin wrapper over the server's /api/auth/* endpoints.
// Same exported function names as the old Dexie/PBKDF2-local version so
// callers throughout the app change as little as possible; the actual
// hashing/session logic now lives entirely on the server (server/lib/auth-pbkdf2.js,
// server/lib/sessions.js).
import {
  authConfigStatus, setupAuthApi, loginApi, logoutApi,
  changePasswordApi, changeUsernameApi, listUsersApi, addUserApi, removeUserApi,
  resetUserPasswordApi,
  getToken, getStoredUser, setSession, clearSession,
} from "./api-client.js";

export function isAuthSessionActive() {
  return !!(getToken() && getStoredUser());
}

export function getCurrentUserId() {
  return getStoredUser()?.id || null;
}

export async function isAuthConfigured() {
  const { configured } = await authConfigStatus();
  return configured;
}

export async function listUsers() {
  return listUsersApi();
}

export function getCurrentUser() {
  return getStoredUser();
}

export function getAuthUsername() {
  return getStoredUser()?.username || "admin";
}

// 'developer' is treated as admin-plus everywhere this is checked (nav
// gating, settings sub-sections, reports, the requireAdmin() action guard) —
// see isCurrentUserDeveloper() below for the one place that must stay
// developer-only: showing the developer panel itself.
export function isCurrentUserAdmin() {
  const role = getStoredUser()?.role;
  return role === "admin" || role === "developer";
}

export function isCurrentUserDeveloper() {
  return getStoredUser()?.role === "developer";
}

/** True when the signed-in account still needs to change its password (H2). */
export function isDefaultPasswordActive() {
  return !!getStoredUser()?.mustChangePassword;
}

export async function setupAuth(username, password) {
  const { token, user } = await setupAuthApi(username, password);
  setSession(token, user);
  return user.username;
}

/** Returns true/false rather than throwing on bad credentials. */
export async function verifyLogin(username, password) {
  try {
    const { token, user } = await loginApi(username, password);
    setSession(token, user);
    return true;
  } catch (err) {
    if (err.status === 401) return false;
    throw err;
  }
}

export async function changePassword(currentPassword, newPassword) {
  await changePasswordApi(currentPassword, newPassword);
  const user = getStoredUser();
  if (user) setSession(getToken(), { ...user, mustChangePassword: false });
}

export async function changeUsername(newUsername, currentPassword) {
  const { username } = await changeUsernameApi(newUsername, currentPassword);
  const user = getStoredUser();
  if (user) setSession(getToken(), { ...user, username });
  return username;
}

export async function addUser(username, password, role = "staff") {
  return addUserApi(username, password, role);
}

export async function removeUser(userId) {
  const { username } = await removeUserApi(userId);
  return username;
}

export async function resetUserPassword(userId, newPassword) {
  const { username } = await resetUserPasswordApi(userId, newPassword);
  return username;
}

export async function logout() {
  try { await logoutApi(); } catch { /* token already invalid/unreachable — clear locally anyway */ }
  clearSession();
}
