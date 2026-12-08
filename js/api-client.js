// js/api-client.js — HTTP client for the Swift POS server (server/routes/*.js).
// Replaces js/db.js's role: every function here maps 1:1 to a real server
// endpoint (see .claude/plans/swift-sprouting-wand.md for the ground-truth
// catalog this was built against).
import { localDateISO } from "./logic.js";

const SERVER_URL_KEY = "swift_pos_server_url";
const TOKEN_KEY = "swift_auth_token";
const USER_KEY = "swift_auth_user";
const REGISTER_ID_KEY = "swift_pos_register_id";
let fallbackRegisterId = "";

export const DEFAULT_CATEGORIES = ["General"];
export const DEFAULT_EXPENSE_CATEGORIES = ["Rent", "Utilities", "Transport", "Supplies", "Wages", "Other"];

// ── Server connection ────────────────────────────────────────────────────────
export function getServerUrl() {
  try { return localStorage.getItem(SERVER_URL_KEY) || ""; } catch { return ""; }
}
export function setServerUrl(url) {
  try { localStorage.setItem(SERVER_URL_KEY, String(url || "").trim().replace(/\/+$/, "")); } catch { /* ignore */ }
}
export function clearServerUrl() {
  try { localStorage.removeItem(SERVER_URL_KEY); } catch { /* ignore */ }
}

export function getRegisterId() {
  try {
    let registerId = localStorage.getItem(REGISTER_ID_KEY);
    if (!registerId) {
      registerId = globalThis.crypto?.randomUUID?.() || `register-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem(REGISTER_ID_KEY, registerId);
    }
    return registerId;
  } catch {
    if (!fallbackRegisterId) fallbackRegisterId = `register-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return fallbackRegisterId;
  }
}

export async function checkServerHealth(url) {
  const base = String(url || "").trim().replace(/\/+$/, "");
  if (!base) return false;
  try {
    const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return false;
    const body = await res.json().catch(() => null);
    return !!body?.ok;
  } catch {
    return false;
  }
}

// ── Session ───────────────────────────────────────────────────────────────────
export function getToken() {
  try { return localStorage.getItem(TOKEN_KEY) || null; } catch { return null; }
}
export function getStoredUser() {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
export function setSession(token, user) {
  try {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  } catch { /* ignore */ }
}
export function clearSession() {
  try { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(USER_KEY); } catch { /* ignore */ }
}

// Fired on any 401 so app.js can force the login screen. CustomEvent is
// available in the Electron renderer (it's a normal browser window).
const sessionEvents = new EventTarget();
export function onSessionExpired(handler) {
  sessionEvents.addEventListener("session-expired", handler);
}

// ── Core fetch wrapper ───────────────────────────────────────────────────────
async function apiFetch(path, { method = "GET", body } = {}) {
  const base = getServerUrl();
  if (!base) throw new Error("Not connected to a server.");
  const token = getToken();
  let res;
  try {
    res = await fetch(`${base}/api${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    const e = new Error("Could not reach the server. Check the connection and try again.");
    e.cause = err;
    e.offline = true;
    throw e;
  }
  let json = null;
  try { json = await res.json(); } catch { /* no body */ }
  // A 401 from /auth/login (wrong credentials) or /auth/logout (already
  // logged out) is an expected outcome the caller handles directly, not a
  // sign that a previously-valid session died — dispatching session-expired
  // for those would make lockApp() call logout() again, which 401s again,
  // looping forever (each cycle also wiping the login form's error message).
  if (res.status === 401 && path !== "/auth/login" && path !== "/auth/logout") {
    clearSession();
    sessionEvents.dispatchEvent(new CustomEvent("session-expired"));
  }
  if (!res.ok) {
    const err = new Error(json?.error || `Request failed (${res.status}).`);
    err.status = res.status;
    throw err;
  }
  return json;
}

// T-071: renderAll() fires several panels' render functions in parallel, and
// more than one independently asks for the exact same GET (e.g. products, for
// the catalog, POS list, stock panel, suppliers' linked-product count, and the
// discount-rule product picker, all at once on every login). Coalescing
// identical concurrent GETs into one in-flight request cuts that down to a
// single network round trip without every caller needing to know about the
// others. Never applied to writes — those must always run exactly as called.
const inFlightGets = new Map();
function get(path) {
  if (inFlightGets.has(path)) return inFlightGets.get(path);
  const promise = apiFetch(path).finally(() => inFlightGets.delete(path));
  inFlightGets.set(path, promise);
  return promise;
}
const post = (path, body) => apiFetch(path, { method: "POST", body });
const put = (path, body) => apiFetch(path, { method: "PUT", body });
const del = (path) => apiFetch(path, { method: "DELETE" });

function qs(params = {}) {
  const parts = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  }
  return parts.length ? `?${parts.join("&")}` : "";
}

// ── Auth ──────────────────────────────────────────────────────────────────────
export const authConfigStatus = () => get("/auth/config-status");
export const setupAuthApi = (username, password) => post("/auth/setup", { username, password });
export const loginApi = (username, password) => post("/auth/login", { username, password });
export const logoutApi = () => post("/auth/logout");
export const changePasswordApi = (currentPassword, newPassword) =>
  post("/auth/change-password", { currentPassword, newPassword });
export const changeUsernameApi = (newUsername, currentPassword) =>
  post("/auth/change-username", { newUsername, currentPassword });
export const listUsersApi = () => get("/auth/users");
export const addUserApi = (username, password, role) => post("/auth/users", { username, password, role });
export const removeUserApi = (id) => del(`/auth/users/${id}`);
export const resetUserPasswordApi = (id, newPassword) => post(`/auth/users/${id}/reset-password`, { newPassword });

// ── Products ──────────────────────────────────────────────────────────────────
export const getProducts = () => get("/products");
export const getProduct = (id) => get(`/products/${id}`);
export const getProductBySku = (sku) => get(`/products/by-sku/${encodeURIComponent(sku)}`);
export const getProductByBarcode = (code) => get(`/products/by-barcode/${encodeURIComponent(code)}`);
export const bulkGetProducts = (ids) => post("/products/bulk-get", { ids });
export const createProduct = (data) => post("/products", data);
export const updateProduct = (id, data) => put(`/products/${id}`, data);
export const deleteProduct = (id) => del(`/products/${id}`);

// ── Sales ─────────────────────────────────────────────────────────────────────
export const getSales = (filters) => get(`/sales${qs(filters)}`);
export const getRecentSales = (limit) => get(`/sales/recent${qs({ limit })}`);
export const getSale = (id) => get(`/sales/${id}`);
export const bulkGetSales = (ids) => post("/sales/bulk-get", { ids });
export const completeSaleApi = (payload) => post("/sales", {
  ...payload,
  ...(payload.paymentMethod === "cash" ? { registerId: getRegisterId() } : {}),
});
export const processReturnApi = (saleId, payload) => post(`/sales/${saleId}/returns`, { ...payload, registerId: getRegisterId() });
export const voidSaleApi = (saleId, payload) => post(`/sales/${saleId}/void`, payload);

// ── Cash drawer shifts ────────────────────────────────────────────────────────
export const getActiveCashShift = () => get(`/cash-shifts/active${qs({ registerId: getRegisterId() })}`);
export const openCashShiftApi = (openingFloat) => post("/cash-shifts", { registerId: getRegisterId(), openingFloat });
export const closeCashShiftApi = (id, countedCash) => post(`/cash-shifts/${id}/close`, { countedCash });
export const recordCashMovementApi = (id, data) => post(`/cash-shifts/${id}/movements`, data);

// ── Suppliers ─────────────────────────────────────────────────────────────────
export const getSuppliers = () => get("/suppliers");
export const createSupplier = (data) => post("/suppliers", data);
export const updateSupplier = (id, data) => put(`/suppliers/${id}`, data);
export const deleteSupplier = (id) => del(`/suppliers/${id}`);

// ── Customers ─────────────────────────────────────────────────────────────────
export const getCustomers = () => get("/customers");
export const getCustomer = (id) => get(`/customers/${id}`);
export const createCustomer = (data) => post("/customers", data);
export const updateCustomer = (id, data) => put(`/customers/${id}`, data);
export const deleteCustomer = (id) => del(`/customers/${id}`);
export const recordCustomerPayment = (id, data) => post(`/customers/${id}/payments`, {
  ...data,
  ...(String(data?.method || "cash").toLowerCase() === "cash" ? { registerId: getRegisterId() } : {}),
});

// ── Expenses ──────────────────────────────────────────────────────────────────
export const getExpenses = (filters) => get(`/expenses${qs(filters)}`);
export const createExpense = (data) => post("/expenses", data);
export const deleteExpense = (id) => del(`/expenses/${id}`);

// ── Adjustments ───────────────────────────────────────────────────────────────
export const getAdjustments = (limit) => get(`/adjustments${qs({ limit })}`);
export const createAdjustment = (data) => post("/adjustments", data);

// ── Purchase orders ───────────────────────────────────────────────────────────
export const getPurchaseOrders = (limit) => get(`/purchase-orders${qs({ limit })}`);
export const createPurchaseOrder = (data) => post("/purchase-orders", data);

// ── Discount rules ────────────────────────────────────────────────────────────
export const getDiscountRules = (filters) => get(`/discount-rules${qs(filters)}`);
export const createDiscountRule = (data) => post("/discount-rules", data);
export const updateDiscountRule = (id, data) => put(`/discount-rules/${id}`, data);
export const deleteDiscountRule = (id) => del(`/discount-rules/${id}`);

// ── Settings ──────────────────────────────────────────────────────────────────
export const getAllSettingsApi = () => get("/settings");
export const getBrandingApi = () => get("/settings/branding");
export const setSettingApi = (key, value) => put(`/settings/${encodeURIComponent(key)}`, { value });
export const exportBackupApi = () => get("/settings/export");
export const importBackupApi = (data, mode) => post("/settings/import", { data, mode });

// ── Reports ───────────────────────────────────────────────────────────────────
export const getReportSummary = (from, to) => get(`/reports/summary${qs({ from, to })}`);
export const getSalesByCashier = (from, to) => get(`/reports/by-cashier${qs({ from, to })}`);

// ── Payments ──────────────────────────────────────────────────────────────────
export const getPaymentConfigStatus = () => get("/payments/config-status");
export const setPaymentConfig = (provider, fields) => put(`/payments/config/${provider}`, fields);
export const requestToPayApi = (provider, phone, amount, externalId) =>
  post(`/payments/${provider}/request-to-pay`, { phone, amount, externalId });
export const checkPaymentStatusApi = (provider, referenceId) =>
  get(`/payments/${provider}/status/${referenceId}`);

// ── Developer ─────────────────────────────────────────────────────────────────
export const getDeveloperDiagnostics = () => get("/developer/diagnostics");
export const getDeveloperLogs = () => get("/developer/logs");
export const restartServerApi = () => post("/developer/restart");

// ── Misc utilities (parity with the old db.js exports) ──────────────────────────
export function formatMoney(amount, currency = "USD") {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency, minimumFractionDigits: 2 })
      .format(Number(amount) || 0);
  } catch {
    return `${currency} ${(Number(amount) || 0).toFixed(2)}`;
  }
}
export function todayISODate() { return localDateISO(new Date()); }
