// js/app.js — Swift POS orchestrator (auth, catalog, suppliers, events, bootstrap)
import {
  getProducts, getProduct, getProductBySku, getProductByBarcode,
  createProduct as apiCreateProduct, updateProduct as apiUpdateProduct, deleteProduct as apiDeleteProduct,
  getSuppliers, createSupplier, deleteSupplier,
  getExpenses, createExpense, deleteExpense,
  createAdjustment, createPurchaseOrder,
  createDiscountRule,
  setSettingApi, exportBackupApi, importBackupApi, setPaymentConfig,
  formatMoney, todayISODate,
  getServerUrl, setServerUrl, checkServerHealth, onSessionExpired,
  getBrandingApi, getRegisterId,
} from "./api-client.js";
import { localDateISO } from "./logic.js";
import {
  isAuthConfigured, isAuthSessionActive, isCurrentUserAdmin, isCurrentUserDeveloper, getCurrentUser,
  addUser,
  setupAuth, verifyLogin, changePassword, changeUsername, logout,
  isDefaultPasswordActive,
} from "./auth.js";
import { esc, toast, confirmModal, choiceModal, wireCollapsibles, productThumbHtml } from "./ui-utils.js";
import { requireAdmin } from "./auth-utils.js";
import {
  settings, loadSettings, currency, cart, cartCache,
  persistCart, restoreCart,
  getProductFormImage, setProductFormImage,
} from "./state.js";
import * as wsClient from "./ws-client.js";

// Panel modules
import {
  init as initCheckout, renderStatusBarLocal, renderCatTabs,
  renderPosProductList, renderCart, clearCart, completeSale,
  addToCart, refreshCartProduct, renderCashDrawer,
  exportSalesCsv, importProductsCsv,
} from "./panels/checkout.js";
import {
  init as initReturns, findSalesForReturn, renderReturnResults,
  renderRecentReturns,
} from "./panels/returns.js";
import {
  init as initReports, parseRange, renderReports,
  renderReorderReport,
} from "./panels/reports.js";
import {
  init as initSettings, renderHeader, fillCategorySelects,
  fillExpenseCategorySelects, fillSupplierSelects,
  addProductCategory, addExpenseCategory,
  renderAuthUsersSection, renderPaymentSettingsSection,
  renderLogo, readFileAsDataURL,
  renderSettingsForm, renderAutoBackupStatus, runAutoBackup,
  fillProductSelectForRules, renderDiscountRules,
  changeServerConnection,
} from "./panels/settings.js";
import {
  init as initStock, renderStock, renderAdjHistory,
  addPoLine, renderPoHistory,
} from "./panels/stock.js";
import { initOnboarding } from "./panels/onboarding.js";
import {
  renderCustomers, fillCustomerSelect, wireCustomerForm,
} from "./panels/customers.js";
import { renderDeveloperPanel } from "./panels/developer.js";

// ── BUG-9: Apply theme immediately ────────────────────────────────────────────
(function applyThemeEarly() {
  const t = localStorage.getItem("vast_theme") || "dark";
  document.documentElement.setAttribute("data-theme", t);
}());

// ── Global error visibility (T-003) ───────────────────────────────────────────
function reportGlobalError(kind, message, stack) {
  const line = `[${new Date().toISOString()}] ${kind}: ${message}${stack ? "\n" + stack : ""}`;
  try {
    const r = window.electronAPI?.appendErrorLog?.(line);
    if (r && typeof r.catch === "function") r.catch(() => {});
  } catch { /* bridge unavailable */ }
  try { toast(`Unexpected error: ${message}`, "error", 6000); } catch { /* not ready */ }
}
window.addEventListener("error", e => {
  reportGlobalError("error", e.message || "Unknown error", e.error?.stack);
});
window.addEventListener("unhandledrejection", e => {
  const reason = e.reason;
  reportGlobalError("unhandledrejection", reason?.message || String(reason), reason?.stack);
});

// ── Navigation ────────────────────────────────────────────────────────────────
function showNav(panelId) {
  document.querySelectorAll("#nav-tabs button").forEach(btn =>
    btn.classList.toggle("active", btn.dataset.panel === panelId));
  document.querySelectorAll(".panel").forEach(p =>
    p.classList.toggle("active", p.id === `panel-${panelId}`));
}

// ── Role-gated navigation ────────────────────────────────────────────────────
// Staff only see panels where they have something to actually do: Checkout,
// Returns, Products (view-only), Stock Alerts (view-only). Stock In, Suppliers
// and Expenses are 100% admin-only actions with nothing for staff to view, so
// the whole panel is hidden rather than showing an empty/disabled screen; same
// for Reports and Settings. Within the panels staff DO see, individual
// admin-only controls (add/edit/delete product, stock adjustment, add/edit/
// delete customer) are hidden via the "role-staff" body class in css/pos.css
// rather than just being blocked on click — see requireAdmin() in
// auth-utils.js for the server-enforced version of the same restriction.
const STAFF_HIDDEN_PANELS = new Set(["stockin", "suppliers", "expenses", "reports", "settings"]);
function applyRoleGating() {
  const isAdmin = isCurrentUserAdmin();
  document.body.classList.toggle("role-staff", !isAdmin);
  document.querySelectorAll("#nav-tabs button[data-panel]").forEach(btn => {
    if (STAFF_HIDDEN_PANELS.has(btn.dataset.panel)) btn.hidden = !isAdmin;
  });
  // Developer-only nav item — must stay hidden from a plain admin too, unlike
  // everything else gated above (isCurrentUserAdmin() treats developer as
  // admin-plus, so it can't distinguish the two on its own).
  const isDeveloper = isCurrentUserDeveloper();
  document.querySelectorAll(".dev-only").forEach(el => { el.hidden = !isDeveloper; });
  refreshCurrentUserBadge();
}

// Fixed top-right "signed in as" indicator, visible on every panel — lets
// whoever's at the till see at a glance which account (and role) is active
// before deciding what they're allowed to do next.
function refreshCurrentUserBadge() {
  const user = getCurrentUser();
  const nameEl = document.getElementById("current-user-name");
  const roleEl = document.getElementById("current-user-role");
  if (nameEl) nameEl.textContent = user?.username || "";
  if (roleEl) {
    const isAdmin = user?.role === "admin";
    const isDeveloper = user?.role === "developer";
    roleEl.textContent = isDeveloper ? "Developer" : isAdmin ? "Admin" : "Staff";
    roleEl.className = isDeveloper ? "badge badge-ok" : isAdmin ? "badge badge-info" : "badge badge-muted";
  }
  const badgeEl = document.getElementById("current-user-badge");
  if (badgeEl && user?.username) badgeEl.setAttribute("aria-label", `Signed in as ${user.username} — click to log out`);
}

// ── Connection-lost banner (no offline mode: block checkout while down) ──────
function setConnectionBannerVisible(visible) {
  let banner = document.getElementById("conn-lost-banner");
  if (visible && !banner) {
    banner = document.createElement("div");
    banner.id = "conn-lost-banner";
    banner.setAttribute("role", "alert");
    banner.style.cssText =
      "position:fixed;top:0;left:0;right:0;z-index:9999;background:#c0392b;color:#fff;" +
      "text-align:center;padding:0.5rem;font-size:0.9rem;";
    banner.textContent = "Connection lost — checkout is paused until this device reconnects to the Swift POS server. Reconnecting…";
    document.body.appendChild(banner);
  } else if (!visible && banner) {
    banner.remove();
  }
}

// ── Server connection ────────────────────────────────────────────────────────
function showServerGate() {
  document.getElementById("server-gate")?.removeAttribute("hidden");
  document.getElementById("auth-gate")?.setAttribute("hidden", "");
  document.getElementById("app-shell")?.setAttribute("hidden", "");
}

function wireServerGate() {
  document.getElementById("server-gate-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    const errEl = document.getElementById("server-gate-error");
    if (errEl) { errEl.hidden = true; errEl.textContent = ""; }
    const input = document.getElementById("server-gate-url");
    const url = (input?.value || "").trim();
    if (!url) return;
    const ok = await checkServerHealth(url);
    if (!ok) {
      if (errEl) { errEl.textContent = "Could not reach that server. Check the address and try again."; errEl.hidden = false; }
      return;
    }
    setServerUrl(url);
    document.getElementById("server-gate")?.setAttribute("hidden", "");
    await initAuthGate();
  });
}

// ── Auth / Users ──────────────────────────────────────────────────────────────
function enterApp() {
  document.getElementById("auth-gate").setAttribute("hidden", "");
  document.getElementById("app-shell").removeAttribute("hidden");
  applyRoleGating();
  // Reset to a panel every role can see. Without this, a staff login after
  // an admin left the app on Reports/Settings (now hidden from staff) lands
  // on a blank panel — the nav button is hidden, but the section left over
  // from before still carries the "active" class from showNav().
  showNav("pos");
  wireWsClient();
  wsClient.connect();
}

// GET /api/settings requires a valid session, so settings can only be loaded
// (and the cart restored, since it looks products up) once we actually have
// one — never during the pre-auth server-connect/onboarding/login flow.
async function enterAppFully() {
  await loadSettings();
  await restoreCart();
  enterApp();
  await renderAll();
  await renderStatusBarLocal();
  await renderCashDrawer();
  runAutoBackup({ force: false }).catch(() => {});
}

let wsWired = false;
function wireWsClient() {
  if (wsWired) return;
  wsWired = true;
  wsClient.onStatusChange(connected => setConnectionBannerVisible(!connected));
  wsClient.on("sale.completed", () => { renderCart(); renderCashDrawer(); renderPosProductList(document.getElementById("pos-search")?.value || ""); renderCatalog(); renderStock(); renderStatusBarLocal(); });
  wsClient.on("sale.returned",  () => { renderCashDrawer(); renderCatalog(); renderStock(); renderStatusBarLocal(); });
  wsClient.on("sale.voided",    () => { renderCatalog(); renderStock(); renderStatusBarLocal(); });
  wsClient.on("stock.updated",  () => { renderPosProductList(document.getElementById("pos-search")?.value || ""); renderCatalog(); renderStock(); });
  wsClient.on("product.created", () => { renderCatalog(); renderPosProductList(document.getElementById("pos-search")?.value || ""); });
  wsClient.on("product.updated", () => { renderCatalog(); renderPosProductList(document.getElementById("pos-search")?.value || ""); });
  wsClient.on("product.deleted", () => { renderCatalog(); renderPosProductList(document.getElementById("pos-search")?.value || ""); });
  wsClient.on("adjustment.created", () => { renderStock(); });
  wsClient.on("purchaseOrder.received", () => { renderStock(); renderCatalog(); });
  wsClient.on("customer.created", () => { renderCustomers(); fillCustomerSelect(); });
  wsClient.on("customer.updated", () => { renderCustomers(); fillCustomerSelect(); });
  wsClient.on("customer.deleted", () => { renderCustomers(); fillCustomerSelect(); });
  wsClient.on("customer.payment", () => { renderCustomers(); fillCustomerSelect(); renderCashDrawer(); });
  wsClient.on("cashShift.updated", payload => {
    if (payload?.registerId === getRegisterId()) renderCashDrawer();
  });
  onSessionExpired(() => { lockApp(); toast("Your session expired — please sign in again.", "info"); });
}

function showAuthError(msg) {
  const el = document.getElementById("auth-error");
  if (el) { el.textContent = msg; el.hidden = !msg; }
}

function showForceChangeError(msg) {
  const el = document.getElementById("fc-error");
  if (el) { el.textContent = msg; el.hidden = !msg; }
}

function prepareAuthForm() {
  isAuthConfigured().then(configured => {
    const title = document.getElementById("auth-title");
    const sub   = document.getElementById("auth-subtitle");
    const uNew  = document.getElementById("auth-username-new");
    const uCfm  = document.getElementById("auth-confirm");
    if (!configured) {
      if (title) title.textContent = "Create Admin Account";
      if (sub)   sub.textContent   = "Set up the first administrator to get started.";
      if (uNew)  uNew.hidden = false;
      if (uCfm)  uCfm.hidden = false;
    } else {
      if (title) title.textContent = "Sign in";
      if (sub)   sub.textContent   = "";
      if (uNew)  uNew.hidden = true;
      if (uCfm)  uCfm.hidden = true;
    }
  });
  // Best-effort: no business logo/name yet on a brand-new server (nothing
  // set up during onboarding), or the request can fail outright while
  // offline — either way the gate still renders fine with its defaults.
  getBrandingApi().then(applyAuthBranding).catch(() => {});
}

function applyAuthBranding(branding) {
  const logoImg  = document.getElementById("auth-logo");
  const lockIcon = document.getElementById("auth-lock-icon");
  const nameEl   = document.getElementById("auth-business-name");
  const hasLogo  = typeof branding?.logo === "string" && branding.logo.startsWith("data:image/");
  if (logoImg) {
    logoImg.src = hasLogo ? branding.logo : "";
    logoImg.hidden = !hasLogo;
  }
  if (lockIcon) lockIcon.hidden = hasLogo;
  if (nameEl) {
    const name = String(branding?.shopName || "").trim();
    nameEl.textContent = name;
    nameEl.hidden = !name;
  }
}

function lockApp() {
  wsClient.disconnect();
  logout();
  document.getElementById("auth-gate").removeAttribute("hidden");
  document.getElementById("app-shell").setAttribute("hidden", "");
  showAuthError("");
  prepareAuthForm();
}

async function initAuthGate() {
  if (!getServerUrl()) {
    showServerGate();
    return;
  }

  // Onboarding runs once per SERVER (not per terminal): the first terminal to
  // connect to a fresh server sees it; every terminal after that just gets a
  // normal sign-in screen, since the server already has an account.
  const configured = await isAuthConfigured();
  if (!configured) {
    // auth-gate has no `hidden` attribute in the static markup, so without
    // this it stays visible underneath the onboarding overlay — the
    // sign-in form and "Welcome, let's get set up" wizard both showing at once.
    document.getElementById("auth-gate")?.setAttribute("hidden", "");
    document.getElementById("app-shell")?.setAttribute("hidden", "");
    initOnboarding({
      onComplete: async () => {
        if (isAuthSessionActive()) {
          await enterAppFully();
        } else {
          await initAuthGate();
        }
      },
    });
    return;
  }
  if (isAuthSessionActive()) {
    await enterAppFully();
    return;
  }
  document.getElementById("auth-gate").removeAttribute("hidden");
  document.getElementById("app-shell").setAttribute("hidden", "");
  prepareAuthForm();
}

function showForceChange() {
  const el = document.getElementById("force-change-wrap");
  if (el) el.hidden = false;
}
function hideForceChange() {
  const el = document.getElementById("force-change-wrap");
  if (el) el.hidden = true;
}

let pendingForceChangePassword = null;

function wireAuthEvents() {
  document.getElementById("auth-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    showAuthError("");
    const configured = await isAuthConfigured();
    const username = (document.getElementById("auth-username")?.value || "").trim();
    const password = document.getElementById("auth-password")?.value || "";
    if (!username || !password) { showAuthError("Enter username and password."); return; }
    if (!configured) {
      const confirm = document.getElementById("auth-confirm")?.value || "";
      if (password !== confirm) { showAuthError("Passwords do not match."); return; }
      try {
        await setupAuth(username, password);
        await enterAppFully();
      } catch (err) { showAuthError(err.message || "Setup failed."); }
    } else {
      try {
        const ok = await verifyLogin(username, password);
        if (!ok) { showAuthError("Incorrect username or password."); return; }
        // Keep the auth gate up (and app-shell hidden) until the forced
        // change is done — force-change-wrap lives inside auth-gate, so
        // hiding auth-gate here would hide it too, no matter what
        // showForceChange() does.
        if (await isDefaultPasswordActive()) {
          pendingForceChangePassword = password;
          showForceChange();
          return;
        }
        await enterAppFully();
      } catch (err) { showAuthError(err.message || "Login failed."); }
    }
  });

  document.getElementById("force-change-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    const newPw  = document.getElementById("fc-new")?.value || "";
    const confirm = document.getElementById("fc-confirm")?.value || "";
    if (newPw !== confirm) { showForceChangeError("Passwords do not match."); return; }
    try {
      await changePassword(pendingForceChangePassword, newPw);
      pendingForceChangePassword = null;
      hideForceChange();
      showForceChangeError("");
      await enterAppFully();
    } catch (err) { showForceChangeError(err.message || "Could not change password."); }
  });

  document.getElementById("auth-password-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!(await requireAdmin("Changing password"))) return;
    const oldPw = document.getElementById("ap-current")?.value || "";
    const newPw = document.getElementById("ap-new")?.value || "";
    const confirm = document.getElementById("ap-confirm")?.value || "";
    if (!oldPw || !newPw) { toast("Fill both password fields.", "error"); return; }
    if (newPw !== confirm) { toast("New passwords do not match.", "error"); return; }
    try { await changePassword(oldPw, newPw); toast("Password changed.", "success"); e.target.reset(); }
    catch (err) { toast(err.message || "Could not change password.", "error"); }
  });

  document.getElementById("auth-username-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!(await requireAdmin("Changing username"))) return;
    const newU = document.getElementById("au-new")?.value?.trim() || "";
    const currentPw = document.getElementById("au-current")?.value || "";
    if (!newU) { toast("Enter a new username.", "error"); return; }
    if (!currentPw) { toast("Enter your current password.", "error"); return; }
    try {
      await changeUsername(newU, currentPw);
      toast("Username changed.", "success");
      e.target.reset();
      refreshCurrentUserBadge();
    } catch (err) { toast(err.message || "Could not change username.", "error"); }
  });

  document.getElementById("auth-add-user-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!(await requireAdmin("Adding a user"))) return;
    const u = document.getElementById("add-user-name")?.value?.trim() || "";
    const p = document.getElementById("add-user-pass")?.value || "";
    const c = document.getElementById("add-user-confirm")?.value || "";
    const r = document.getElementById("add-user-role")?.value || "staff";
    if (!u || !p) { toast("Username and password are required.", "error"); return; }
    if (p !== c) { toast("Passwords do not match.", "error"); return; }
    try { await addUser(u, p, r); toast(`User "${u}" created.`, "success"); e.target.reset(); await renderAuthUsersSection(); }
    catch (err) { toast(err.message || "Could not add user.", "error"); }
  });

  document.getElementById("btn-lock-now")?.addEventListener("click", lockApp);
  document.getElementById("current-user-badge")?.addEventListener("click", lockApp);
  document.getElementById("btn-export-csv")?.addEventListener("click", exportSalesCsv);
  document.getElementById("import-csv-file")?.addEventListener("change", async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const result = await importProductsCsv(text);
      toast(`Imported ${result.added} new, updated ${result.updated}, skipped ${result.skipped}.`, "success");
      await Promise.all([renderCatalog(), renderPosProductList(""), renderStock()]);
    } catch (err) {
      toast(err.message || "Could not import the CSV.", "error");
    }
    e.target.value = "";
  });
}

// ── Catalog panel ──────────────────────────────────────────────────────────────
async function renderCatalog() {
  const body = document.getElementById("catalog-body");
  if (!body) return;
  const q = (document.getElementById("catalog-search")?.value || "").trim().toLowerCase();
  let products = await getProducts();
  if (q) {
    products = products.filter(p =>
      (p.name || "").toLowerCase().includes(q) ||
      (p.sku || "").toLowerCase().includes(q) ||
      (p.category || "").toLowerCase().includes(q));
  }
  products.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  body.innerHTML = "";
  if (!products.length) {
    body.innerHTML = '<tr><td colspan="10" class="empty-state">No products found.</td></tr>';
    return;
  }
  for (const p of products) {
    const qty = Number(p.quantity) || 0;
    const outOfStock = qty <= 0;
    const lowStock   = !outOfStock && qty <= (Number(p.reorderLevel) || 0);
    const margin = p.unitPrice > 0
      ? `${(((p.unitPrice - (p.costPrice || 0)) / p.unitPrice) * 100).toFixed(1)}%`
      : "—";
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td class="col-photo">${productThumbHtml(p.image, "catalog-thumb")}</td>
      <td>${esc(p.sku)}</td>
      <td>${esc(p.name)}</td>
      <td>${esc(p.category)}</td>
      <td class="num">${formatMoney(p.unitPrice, currency())}</td>
      <td class="num">${formatMoney(p.costPrice || 0, currency())}</td>
      <td class="num">${margin}</td>
      <td class="num ${outOfStock ? "text-danger" : lowStock ? "text-warning" : ""}">${qty}</td>
      <td class="num">${Number(p.reorderLevel) || 0}</td>
      <td class="col-actions">
        <div class="table-actions">
          <button class="btn btn-sm" data-edit="${p.id}" title="Edit">
            <svg class="icon"><use href="#ic-edit"/></svg> Edit
          </button>
          <button class="btn btn-sm btn-danger" data-del="${p.id}" title="Delete">
            <svg class="icon"><use href="#ic-trash"/></svg> Delete
          </button>
        </div>
      </td>`;
    tr.querySelector("[data-edit]")?.addEventListener("click", () => editProduct(p.id));
    tr.querySelector("[data-del]")?.addEventListener("click", () => deleteProduct(p.id));
    body.appendChild(tr);
  }
}

async function editProduct(id) {
  const p = await getProduct(id).catch(() => null);
  if (!p) return;
  document.getElementById("product-edit-id").value = p.id;
  document.getElementById("pf-sku").value     = p.sku || "";
  document.getElementById("pf-name").value    = p.name || "";
  document.getElementById("pf-price").value   = p.unitPrice ?? "";
  document.getElementById("pf-cost").value    = p.costPrice ?? "";
  document.getElementById("pf-qty").value     = p.quantity ?? "";
  document.getElementById("pf-reorder").value = p.reorderLevel ?? "";
  document.getElementById("pf-barcode").value = p.barcode || "";
  await fillCategorySelects();
  document.getElementById("pf-category").value = p.category || "";
  await fillSupplierSelects();
  const supSel = document.getElementById("pf-suppliers");
  if (supSel && p.supplierIds) {
    [...supSel.options].forEach(o => { o.selected = p.supplierIds.includes(o.value); });
  }
  setProductFormImage(p.image || null);
  renderProductImagePreview(getProductFormImage());
  showNav("products");
  document.getElementById("pf-sku")?.focus();
}

function resetProductForm() {
  document.getElementById("product-edit-id").value = "";
  document.getElementById("product-form").reset();
  setProductFormImage(null);
  renderProductImagePreview(null);
}

async function deleteProduct(id) {
  if (!(await requireAdmin("Deleting products"))) return;
  const p = await getProduct(id).catch(() => null);
  if (!p) return;
  if (!await confirmModal(`Delete "${p.name}"? This cannot be undone.`)) return;
  await apiDeleteProduct(id);
  refreshCartProduct(id).catch(() => {});
  toast("Product deleted.", "success");
  await Promise.all([renderCatalog(), renderPosProductList(""), renderStock()]);
}

function renderProductImagePreview(dataUrl) {
  const preview = document.getElementById("pf-image-preview");
  if (!preview) return;
  const src = typeof dataUrl === "string" && dataUrl.startsWith("data:image/") ? dataUrl : null;
  preview.innerHTML = src
    ? `<img class="product-image-preview-img" src="${src}" alt="Product photo preview" />`
    : `<span class="product-image-placeholder">No photo</span>`;
}

// ── Suppliers ──────────────────────────────────────────────────────────────────
async function renderSuppliers() {
  const body = document.getElementById("suppliers-body");
  if (!body) return;
  const suppliers = await getSuppliers();
  const products  = await getProducts();
  body.innerHTML = "";
  if (!suppliers.length) {
    body.innerHTML = '<tr><td colspan="4" class="empty-state">No suppliers yet.</td></tr>';
    return;
  }
  for (const s of suppliers) {
    const count = products.filter(p => (p.supplierIds || []).includes(s.id)).length;
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${esc(s.name)}</td>
      <td>${esc(s.phone || "—")}</td>
      <td class="num">${count}</td>
      <td class="col-actions">
        <div class="table-actions">
          <button class="btn btn-sm btn-danger" data-del-sup="${s.id}" title="Delete supplier">
            <svg class="icon"><use href="#ic-trash"/></svg> Delete
          </button>
        </div>
      </td>`;
    tr.querySelector("[data-del-sup]")?.addEventListener("click", async () => {
      if (!(await requireAdmin("Deleting suppliers"))) return;
      if (!await confirmModal(`Delete supplier "${s.name}"?`)) return;
      try {
        await deleteSupplier(s.id);
      } catch (err) {
        toast(err.message || "Could not delete supplier.", "error");
        return;
      }
      await Promise.all([renderSuppliers(), fillSupplierSelects()]);
      toast("Supplier deleted.", "success");
    });
    body.appendChild(tr);
  }
}

// ── Expenses ───────────────────────────────────────────────────────────────────
async function renderExpenses() {
  const body = document.getElementById("expenses-body");
  if (!body) return;
  const expenses = await getExpenses();
  body.innerHTML = "";
  if (!expenses.length) {
    body.innerHTML = '<tr><td colspan="5" class="empty-state">No expenses yet.</td></tr>';
    return;
  }
  for (const e of expenses) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${esc(e.date)}</td>
      <td>${esc(e.category)}</td>
      <td>${esc(e.description || "—")}</td>
      <td class="num">${formatMoney(e.amount, currency())}</td>
      <td class="col-actions">
        <div class="table-actions">
          <button class="btn btn-sm btn-danger" data-del-exp="${e.id}" title="Delete expense">
            <svg class="icon"><use href="#ic-trash"/></svg> Delete
          </button>
        </div>
      </td>`;
    tr.querySelector("[data-del-exp]")?.addEventListener("click", async () => {
      if (!(await requireAdmin("Deleting expenses"))) return;
      if (!await confirmModal("Delete this expense?")) return;
      await deleteExpense(e.id);
      await renderExpenses();
      toast("Expense deleted.", "success");
    });
    body.appendChild(tr);
  }
}

// ── Sidebar live clock ───────────────────────────────────────────────────────
function updateSidebarClock() {
  const now = new Date();
  const timeEl = document.getElementById("sidebar-clock-time");
  const dateEl = document.getElementById("sidebar-clock-date");
  if (timeEl) timeEl.textContent = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  if (dateEl) dateEl.textContent = now.toLocaleDateString([], { weekday: "long", year: "numeric", month: "long", day: "numeric" });
}
updateSidebarClock();
setInterval(updateSidebarClock, 1000);

// ── Wire cross-panel dependencies ──────────────────────────────────────────────
initCheckout({ renderStock, renderCatalog, renderStatusBar: renderStatusBarLocal });
initReturns({ renderStock, renderCatalog, renderReports, renderStatusBar: renderStatusBarLocal });
initReports({ renderStatusBar: renderStatusBarLocal, renderCatalog, renderStock });
initSettings({ renderCatTabs, renderCart, renderCatalog, renderPosProductList, renderStock });
initStock();

// ── Wire all events ───────────────────────────────────────────────────────────
function wireEvents() {
  wireAuthEvents();

  const themeToggle = document.getElementById("theme-toggle");
  const applyTheme = (t) => {
    document.documentElement.setAttribute("data-theme", t);
    localStorage.setItem("vast_theme", t);
  };
  themeToggle?.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applyTheme(next);
  });

  document.getElementById("nav-tabs")?.addEventListener("click", async e => {
    const btn = e.target.closest("button[data-panel]");
    if (!btn) return;
    const panelId = btn.dataset.panel;
    showNav(panelId);
    try {
      if (panelId === "pos") {
        await renderPosProductList(document.getElementById("pos-search")?.value || "");
        await renderCart();
      }
      if (panelId === "returns")  await renderRecentReturns();
      if (panelId === "reports")   await renderReports();
      if (panelId === "stockin")   await renderPoHistory();
      if (panelId === "suppliers") await renderSuppliers();
      if (panelId === "customers") await renderCustomers();
      if (panelId === "stock") {
        await renderAdjHistory();
        await renderReorderReport();
      }
      if (panelId === "settings")  {
        await renderSettingsForm();
        await renderDiscountRules();
        await fillProductSelectForRules();
      }
      if (panelId === "developer") await renderDeveloperPanel();
    } catch (err) {
      console.error(err);
      toast("Failed to load panel: " + (err.message || err), "error");
    }
  });

  const posSearchEl = document.getElementById("pos-search");
  if (posSearchEl) {
    let posSearchTimer = null;
    posSearchEl.addEventListener("input", e => {
      clearTimeout(posSearchTimer);
      posSearchTimer = setTimeout(() => renderPosProductList(e.target.value), 150);
    });
  }

  document.getElementById("cart-discount-type")?.addEventListener("change",  () => renderCart());
  document.getElementById("cart-discount-value")?.addEventListener("change", () => renderCart());
  document.getElementById("cart-discount-value")?.addEventListener("input",  () => renderCart());

  document.getElementById("btn-toggle-discount")?.addEventListener("click", () => {
    const row = document.getElementById("discount-row");
    const btn = document.getElementById("btn-toggle-discount");
    if (!row || !btn) return;
    const open = row.hidden;
    row.hidden = !open;
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    btn.classList.toggle("open", open);
    btn.textContent = open ? "− Hide discount" : "+ Add discount";
  });

  document.querySelectorAll(".payment-btn[data-method]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const method = btn.dataset.method;
      const hidden = document.getElementById("payment-method");
      if (hidden) hidden.value = method;
      document.querySelectorAll(".payment-btn[data-method]").forEach(b => {
        const on = b.dataset.method === method;
        b.classList.toggle("active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
      const customerField = document.getElementById("checkout-customer-field");
      if (customerField) {
        customerField.hidden = method !== "credit";
        if (method === "credit") await fillCustomerSelect();
      }
      const cashChangeRow = document.getElementById("cash-change-row");
      if (cashChangeRow) cashChangeRow.hidden = method !== "cash";
    });
  });

  document.getElementById("btn-clear-cart")?.addEventListener("click", clearCart);
  document.getElementById("btn-checkout")?.addEventListener("click",   completeSale);

  document.getElementById("product-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!(await requireAdmin("Adding or editing products"))) return;
    const editId     = document.getElementById("product-edit-id").value;
    const sku        = document.getElementById("pf-sku").value.trim();
    const name       = document.getElementById("pf-name").value.trim();
    const category   = document.getElementById("pf-category").value;
    const unitPrice  = Number(document.getElementById("pf-price").value);
    const costPrice  = Number(document.getElementById("pf-cost").value) || 0;
    const quantity   = Math.max(0, Math.floor(Number(document.getElementById("pf-qty").value)));
    const reorderLevel = Math.max(0, Math.floor(Number(document.getElementById("pf-reorder").value)));
    const supplierSel  = document.getElementById("pf-suppliers");
    const supplierIds  = supplierSel ? [...supplierSel.selectedOptions].map(o => o.value) : [];
    const barcode      = (document.getElementById("pf-barcode")?.value || "").trim();

    if (!sku || !name || !Number.isFinite(unitPrice)) { toast("Fill SKU, name, and valid price.", "error"); return; }
    if (unitPrice < 0 || costPrice < 0) { toast("Sell price and cost price cannot be negative.", "error"); return; }

    const payload = { sku, name, category, unitPrice, costPrice, quantity, reorderLevel, supplierIds, barcode, image: getProductFormImage() };
    try {
      if (editId) {
        await apiUpdateProduct(editId, payload);
        await refreshCartProduct(editId);
        toast("Product updated.", "success");
      } else {
        const created = await apiCreateProduct(payload);
        await refreshCartProduct(created.id);
        toast("Product saved.", "success");
      }
    } catch (err) {
      toast(err.message || "Could not save the product.", "error");
      return;
    }
    resetProductForm();
    await Promise.all([renderCatalog(), renderPosProductList(""), renderStock(), renderCart()]);
  });

  document.getElementById("pf-reset")?.addEventListener("click", resetProductForm);
  document.getElementById("catalog-search")?.addEventListener("input", () => renderCatalog());

  document.getElementById("pf-image-input")?.addEventListener("change", async e => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) { toast("Please choose an image file.", "error"); return; }
    if (file.size > 256 * 1024) { toast("Product photo must be under 256 KB.", "error"); return; }
    try {
      setProductFormImage(await readFileAsDataURL(file));
      renderProductImagePreview(getProductFormImage());
    } catch (err) {
      toast("Could not load photo: " + (err.message || err), "error");
    }
  });
  document.getElementById("pf-image-remove")?.addEventListener("click", () => {
    setProductFormImage(null);
    renderProductImagePreview(null);
  });

  document.getElementById("supplier-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!(await requireAdmin("Managing suppliers"))) return;
    const name  = document.getElementById("sf-name").value.trim();
    const phone = document.getElementById("sf-phone").value.trim();
    const notes = document.getElementById("sf-notes").value.trim();
    if (!name) return;
    await createSupplier({ name, phone, notes });
    e.target.reset();
    await Promise.all([renderSuppliers(), fillSupplierSelects()]);
  });

  document.getElementById("expense-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!(await requireAdmin("Recording expenses"))) return;
    const date        = document.getElementById("ef-date").value;
    const amount      = Number(document.getElementById("ef-amount").value);
    const category    = document.getElementById("ef-cat").value;
    const description = document.getElementById("ef-desc").value.trim();
    if (!date || !Number.isFinite(amount)) return;
    await createExpense({ date, amount, category, description });
    e.target.reset();
    document.getElementById("ef-date").value = todayISODate();
    await Promise.all([renderExpenses(), renderReports()]);
  });

  document.getElementById("settings-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!(await requireAdmin("Changing shop settings"))) return;
    const tr = Number(document.getElementById("st-tax").value);
    if (document.getElementById("st-tax").value !== "" && (!Number.isFinite(tr) || tr < 0 || tr > 1)) {
      toast("Tax rate must be a number between 0 and 1 (e.g. 0.08 = 8%). Nothing was saved.", "error");
      return;
    }
    const currencyIn = (document.getElementById("st-currency").value || "USD").trim().toUpperCase().slice(0, 3);
    if (currencyIn.length !== 3) {
      toast("Currency code must be 3 letters (e.g. USD). Nothing was saved.", "error");
      return;
    }
    await setSettingApi("shopName", document.getElementById("st-name").value.trim() || "Swift POS");
    await setSettingApi("slogan", document.getElementById("st-slogan").value.trim());
    await setSettingApi("currency", currencyIn);
    await setSettingApi("taxRate", document.getElementById("st-tax").value === "" ? 0 : tr);
    await setSettingApi("receiptAddress", document.getElementById("st-address").value.trim());
    await setSettingApi("receiptFooter",  document.getElementById("st-footer").value.trim());
    await loadSettings();
    renderHeader();
    await Promise.all([renderCatalog(), renderCart(), renderReports()]);
    toast("Settings saved.", "success");
  });

  // Payment integrations — MTN Mobile Money (credentials are now centralized
  // on the server, not stored per-machine — see server/routes/payments.js)
  document.getElementById("pay-mtn-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!(await requireAdmin("Configuring payment integrations"))) return;
    try {
      await setPaymentConfig("mtn", {
        environment:     document.getElementById("pay-mtn-env").value,
        subscriptionKey: document.getElementById("pay-mtn-subkey").value.trim(),
        apiUser:         document.getElementById("pay-mtn-user").value.trim(),
        apiKey:          document.getElementById("pay-mtn-key").value.trim(),
      });
    } catch (err) {
      toast(err.message || "Could not save MTN settings.", "error");
      return;
    }
    e.target.reset();
    await renderPaymentSettingsSection();
    toast("MTN Mobile Money settings saved.", "success");
  });

  // Payment integrations — Airtel Money
  document.getElementById("pay-airtel-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!(await requireAdmin("Configuring payment integrations"))) return;
    try {
      await setPaymentConfig("airtel", {
        environment:  document.getElementById("pay-airtel-env").value,
        clientId:     document.getElementById("pay-airtel-clientid").value.trim(),
        clientSecret: document.getElementById("pay-airtel-secret").value.trim(),
      });
    } catch (err) {
      toast(err.message || "Could not save Airtel settings.", "error");
      return;
    }
    e.target.reset();
    await renderPaymentSettingsSection();
    toast("Airtel Money settings saved.", "success");
  });

  document.getElementById("btn-server-conn-change")?.addEventListener("click", async () => {
    if (!(await requireAdmin("Changing the server connection"))) return;
    if (!await confirmModal("Disconnect from this server? You'll need to enter a server address again to continue.")) return;
    changeServerConnection();
  });

  document.getElementById("btn-autobackup-choose")?.addEventListener("click", async () => {
    if (!(await requireAdmin("Configuring auto-backup"))) return;
    if (!window.electronAPI?.setAutoBackupFolder) { toast("Auto-backup requires the desktop app.", "error"); return; }
    const folder = await window.electronAPI.setAutoBackupFolder();
    if (!folder) return;
    await renderAutoBackupStatus();
    const result = await runAutoBackup({ force: true });
    if (result?.success) toast("Auto-backup folder set. Backup saved.", "success");
    else toast("Folder set, but backup failed: " + (result?.error || "unknown"), "error");
  });
  document.getElementById("btn-autobackup-clear")?.addEventListener("click", async () => {
    if (!(await requireAdmin("Configuring auto-backup"))) return;
    if (!window.electronAPI?.clearAutoBackupFolder) { toast("Auto-backup requires the desktop app.", "error"); return; }
    await window.electronAPI.clearAutoBackupFolder();
    localStorage.removeItem("vast_autobackup_last");
    await renderAutoBackupStatus();
    toast("Auto-backup disabled.", "success");
  });
  document.getElementById("btn-autobackup-backup-now")?.addEventListener("click", async () => {
    if (!(await requireAdmin("Running a backup"))) return;
    const result = await runAutoBackup({ force: true });
    if (!result) { toast("Choose a backup folder first (desktop app).", "error"); return; }
    if (result.success) toast("Backup saved to local folder.", "success");
    else toast("Backup failed: " + (result.error || "unknown"), "error");
  });

  document.getElementById("btn-cat-add")?.addEventListener("click", async () => {
    if (!(await requireAdmin("Managing product categories"))) return;
    const input = document.getElementById("cat-new-name");
    const added = await addProductCategory(input?.value);
    if (added && input) input.value = "";
    if (added) toast("Category added.", "success");
  });
  document.getElementById("cat-new-name")?.addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); document.getElementById("btn-cat-add")?.click(); }
  });

  document.getElementById("btn-exp-cat-add")?.addEventListener("click", async () => {
    if (!(await requireAdmin("Managing expense categories"))) return;
    const input = document.getElementById("exp-cat-new");
    const added = await addExpenseCategory(input?.value);
    if (added && input) input.value = "";
    if (added) toast("Expense category added.", "success");
  });
  document.getElementById("exp-cat-new")?.addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); document.getElementById("btn-exp-cat-add")?.click(); }
  });

  document.getElementById("btn-ef-add-cat")?.addEventListener("click", () => {
    const row = document.getElementById("ef-add-cat-row");
    if (!row) return;
    row.hidden = false;
    document.getElementById("ef-cat-new-inline")?.focus();
  });
  document.getElementById("btn-ef-cat-cancel")?.addEventListener("click", () => {
    const row = document.getElementById("ef-add-cat-row");
    const input = document.getElementById("ef-cat-new-inline");
    if (row) row.hidden = true;
    if (input) input.value = "";
  });
  document.getElementById("btn-ef-cat-confirm")?.addEventListener("click", async () => {
    if (!(await requireAdmin("Managing expense categories"))) return;
    const input = document.getElementById("ef-cat-new-inline");
    const added = await addExpenseCategory(input?.value);
    if (!added) return;
    if (input) input.value = "";
    const row = document.getElementById("ef-add-cat-row");
    if (row) row.hidden = true;
    toast("Expense category added.", "success");
  });

  document.getElementById("logo-file-input")?.addEventListener("change", async e => {
    const file = e.target.files?.[0];
    if (!(await requireAdmin("Changing the business logo"))) { e.target.value = ""; return; }
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) { toast("Please choose an image file.", "error"); return; }
    if (file.size > 512 * 1024) { toast("Logo must be under 512 KB.", "error"); return; }
    try {
      const dataUrl = await readFileAsDataURL(file);
      await setSettingApi("logo", dataUrl);
      await loadSettings();
      renderLogo();
      toast("Logo uploaded.", "success");
    } catch (err) {
      toast("Could not upload logo: " + (err.message || err), "error");
    }
  });
  document.getElementById("btn-logo-remove")?.addEventListener("click", async () => {
    if (!(await requireAdmin("Changing the business logo"))) return;
    if (!settings.logo) { toast("No logo to remove.", "info"); return; }
    if (!await confirmModal("Remove the business logo?")) return;
    await setSettingApi("logo", null);
    await loadSettings();
    renderLogo();
    toast("Logo removed.", "success");
  });

  document.getElementById("btn-load-demo")?.addEventListener("click", async () => {
    if (!(await requireAdmin("Loading demo data"))) return;
    if (!await confirmModal("Add 5 demo products to the catalog? Existing products are not touched.")) return;
    try {
      await seedDemoProducts();
      await Promise.all([renderCatalog(), renderPosProductList(""), renderStock(), renderReports(), renderReorderReport()]);
      toast("Demo products loaded.", "success");
    } catch (err) {
      toast(err.message || "Could not load demo data.", "error");
    }
  });

  async function seedDemoProducts() {
    const samples = [
      { sku: "SKU-001", name: "Sample product A", category: "General", unitPrice: 8.99,  costPrice: 4.50,  quantity: 48, reorderLevel: 12 },
      { sku: "SKU-002", name: "Sample product B", category: "General", unitPrice: 42.5,  costPrice: 22.00, quantity: 10, reorderLevel: 4 },
      { sku: "SKU-003", name: "Sample product C", category: "General", unitPrice: 24.0,  costPrice: 11.00, quantity: 18, reorderLevel: 6 },
      { sku: "SKU-004", name: "Sample product D", category: "General", unitPrice: 28.75, costPrice: 14.00, quantity: 15, reorderLevel: 5 },
      { sku: "SKU-005", name: "Sample product E", category: "General", unitPrice: 119.0, costPrice: 72.00, quantity: 4,  reorderLevel: 2 },
    ];
    for (const s of samples) await apiCreateProduct(s);
    return samples.length;
  }

  document.getElementById("discount-rule-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!(await requireAdmin("Managing discount rules"))) return;
    const name      = document.getElementById("dr-name").value.trim();
    const type      = document.getElementById("dr-type").value;
    const value     = Number(document.getElementById("dr-value").value);
    const scope     = document.getElementById("dr-scope").value;
    const productId = document.getElementById("dr-product").value || null;
    const minQty    = Number(document.getElementById("dr-minqty").value) || 0;
    const minAmount = Number(document.getElementById("dr-minamount").value) || 0;
    if (!name || !value) { toast("Name and value are required.", "error"); return; }
    await createDiscountRule({
      name, type, value, scope,
      productId: scope === "product" ? productId : null,
      minQty:    scope === "product" ? minQty : 0,
      minAmount: scope === "cart"    ? minAmount : 0,
    });
    e.target.reset();
    await renderDiscountRules();
    await renderCart();
    toast("Discount rule added.", "success");
  });

  document.getElementById("dr-scope")?.addEventListener("change", e => {
    const isProduct = e.target.value === "product";
    document.getElementById("dr-product-row").hidden  = !isProduct;
    document.getElementById("dr-minqty-row").hidden   = !isProduct;
    document.getElementById("dr-minamount-row").hidden = isProduct;
  });

  document.getElementById("btn-export")?.addEventListener("click", async () => {
    if (!(await requireAdmin("Exporting a backup"))) return;
    const backup = await exportBackupApi();
    const json = JSON.stringify(backup, null, 2);
    const name = `swift-pos-backup-${todayISODate()}.json`;
    if (window.electronAPI) {
      const filePath = await window.electronAPI.showSaveDialog({
        defaultPath: name, filters: [{ name: "JSON", extensions: ["json"] }]
      });
      if (filePath) { await window.electronAPI.saveFile(filePath, json); toast("Backup saved.", "success"); }
    } else {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
      a.download = name; a.click(); URL.revokeObjectURL(a.href);
    }
  });

  document.getElementById("import-file")?.addEventListener("change", async e => {
    if (!(await requireAdmin("Importing a backup"))) { e.target.value = ""; return; }
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const mode = await choiceModal(
        `Import "${file.name}" — how should existing data be handled?`,
        [
          { label: "Merge (add / update)", value: "merge", cls: "btn-primary" },
          { label: "Replace everything",   value: "replace", cls: "btn-danger" },
        ]
      );
      if (!mode) { e.target.value = ""; return; }

      if (mode === "replace" && !await confirmModal(
        "REPLACE will delete ALL current products, sales and settings before importing the backup. " +
        "Users and passwords are kept. This cannot be undone. Continue?"
      )) { e.target.value = ""; return; }

      const text   = await file.text();
      const parsed = JSON.parse(text);
      const results = await importBackupApi(parsed, mode);

      if (mode === "replace") {
        cart.clear();
        cartCache.clear();
        await persistCart();
      }
      await loadSettings();
      await renderAll();
      toast(`Import complete (${mode}). ${results.imported} records imported, ${results.skipped} skipped.`, "success");
    } catch (err) {
      toast("Invalid backup file: " + err.message, "error");
    }
    e.target.value = "";
  });

  document.getElementById("rep-apply")?.addEventListener("click", renderReports);

  document.getElementById("rep-clear")?.addEventListener("click", () => {
    const fromEl = document.getElementById("rep-from");
    const toEl   = document.getElementById("rep-to");
    if (fromEl) fromEl.value = "";
    if (toEl)   toEl.value   = "";
    renderReports();
  });

  document.getElementById("rep-presets")?.addEventListener("click", e => {
    const btn = e.target.closest("button[data-range]");
    if (!btn) return;
    const today = new Date();
    const fmt = localDateISO;
    let from, to = fmt(today);
    switch (btn.dataset.range) {
      case "today": from = fmt(today); break;
      case "week": { const d = new Date(today); d.setDate(d.getDate() - d.getDay()); from = fmt(d); break; }
      case "month": from = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,"0")}-01`; break;
      case "lastmonth": {
        const d = new Date(today.getFullYear(), today.getMonth() - 1, 1);
        from = fmt(d);
        to   = fmt(new Date(today.getFullYear(), today.getMonth(), 0));
        break;
      }
    }
    const fromEl = document.getElementById("rep-from");
    const toEl   = document.getElementById("rep-to");
    if (fromEl) fromEl.value = from;
    if (toEl)   toEl.value   = to;
    renderReports();
  });

  document.getElementById("adj-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!(await requireAdmin("Adjusting stock"))) return;
    const productId = document.getElementById("adj-product-id").value;
    const delta     = Math.floor(Number(document.getElementById("adj-delta").value));
    const reason    = document.getElementById("adj-reason").value;
    const note      = document.getElementById("adj-note").value.trim();
    if (!productId || !delta) return;
    try {
      await createAdjustment({ productId, delta, reason, note });
    } catch (err) {
      toast(err.message || "Could not adjust stock.", "error");
      return;
    }
    await refreshCartProduct(productId);
    document.getElementById("adj-card").hidden = true;
    await renderStock();
    await renderCatalog();
    await renderAdjHistory();
  });

  document.getElementById("adj-cancel")?.addEventListener("click", () => {
    document.getElementById("adj-card").hidden = true;
  });

  document.getElementById("po-add-line")?.addEventListener("click", addPoLine);
  document.getElementById("po-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!(await requireAdmin("Receiving stock"))) return;
    const supplierId = document.getElementById("po-supplier").value;
    const date       = document.getElementById("po-date").value;
    const ref        = document.getElementById("po-ref").value.trim();

    const lines = [...document.querySelectorAll("#po-lines .po-line")].map(row => ({
      productId: row.querySelector(".po-product").value,
      qty:       Number(row.querySelector(".po-qty").value) || 0,
      costPrice: Number(row.querySelector(".po-cost").value) || 0,
    })).filter(l => l.productId && l.qty > 0);

    if (!date || !lines.length) { toast("Add at least one product line.", "error"); return; }

    try {
      await createPurchaseOrder({ supplierId, date, ref, lines });
    } catch (err) {
      toast(err.message || "Could not receive stock.", "error");
      return;
    }

    document.getElementById("po-lines").innerHTML = "";
    e.target.reset();
    document.getElementById("po-date").value = todayISODate();
    for (const id of [...new Set(lines.map(l => l.productId))]) await refreshCartProduct(id);
    await Promise.all([renderPoHistory(), renderStock(), renderCatalog(), renderCart()]);
    toast("Stock received.", "success");
  });

  const runReturnSearch = async (q) => {
    const host = document.getElementById("ret-results");
    if (!q.trim()) { if (host) host.innerHTML = ""; return; }
    const sales = await findSalesForReturn(q);
    await renderReturnResults(sales);
  };
  document.getElementById("ret-find")?.addEventListener("click", async () => {
    await runReturnSearch(document.getElementById("ret-search")?.value || "");
  });
  let retSearchTimer = null;
  document.getElementById("ret-search")?.addEventListener("input", e => {
    clearTimeout(retSearchTimer);
    retSearchTimer = setTimeout(() => runReturnSearch(e.target.value), 180);
  });
  document.getElementById("ret-search")?.addEventListener("keydown", async e => {
    if (e.key === "Enter") {
      e.preventDefault();
      clearTimeout(retSearchTimer);
      await runReturnSearch(e.target.value);
    }
  });
}

// ── Keyboard shortcuts ────────────────────────────────────────────────────────
function wireKeyboard() {
  document.addEventListener("keydown", async e => {
    const posActive = document.getElementById("panel-pos")?.classList.contains("active");

    if (e.key === "F2") {
      e.preventDefault();
      document.getElementById("pos-search")?.focus();
    }
    if (e.key === "F10" && posActive) {
      e.preventDefault();
      await completeSale();
    }
    if (e.key === "Escape" && posActive && cart.size > 0) {
      e.preventDefault();
      if (await confirmModal("Clear the entire cart?")) clearCart();
    }
    if (e.key === "Enter" && document.activeElement?.id === "pos-search") {
      e.preventDefault();
      const first = document.querySelector("#pos-product-list button:not(:disabled)");
      if (first) first.click();
    }
  });

  let barcodeBuffer = "";
  let barcodeTimer  = null;
  document.addEventListener("keypress", async e => {
    if (document.activeElement?.tagName === "INPUT" || document.activeElement?.tagName === "TEXTAREA") return;
    const posActive = document.getElementById("panel-pos")?.classList.contains("active");
    if (!posActive) return;
    clearTimeout(barcodeTimer);
    if (e.key === "Enter") {
      const code = barcodeBuffer.trim();
      barcodeBuffer = "";
      if (code.length >= 3) {
        const p = await getProductBySku(code).catch(() => null)
               || await getProductByBarcode(code).catch(() => null);
        if (p) await addToCart(p.id);
        else {
          const search = document.getElementById("pos-search");
          if (search) { search.value = code; await renderPosProductList(code); }
        }
      }
    } else {
      barcodeBuffer += e.key;
      barcodeTimer   = setTimeout(() => { barcodeBuffer = ""; }, 50);
    }
  });
}

// ── Render all ────────────────────────────────────────────────────────────────
async function renderAll() {
  renderHeader();
  renderCatTabs();
  renderLogo();
  await Promise.all([
    fillCategorySelects(),
    fillExpenseCategorySelects(),
    fillSupplierSelects(),
    fillCustomerSelect(),
    fillProductSelectForRules(),
    renderPosProductList(""),
    renderCart(),
    renderCatalog(),
    renderStock(),
    renderSuppliers(),
    renderCustomers(),
    renderExpenses(),
    renderReports(),
    renderSettingsForm(),
    renderDiscountRules(),
    renderStatusBarLocal(),
  ]);
}

// Re-export requireAdmin for settings panel dynamic usage
export { requireAdmin };

// ── Bootstrap ─────────────────────────────────────────────────────────────────
(async () => {
  try {
    document.getElementById("ef-date").value  = todayISODate();
    document.getElementById("po-date").value  = todayISODate();
    parseRange();
    wireCollapsibles();
    wireEvents();
    wireKeyboard();
    wireServerGate();
    wireCustomerForm();

    if (getServerUrl()) {
      await initAuthGate();
    } else {
      showServerGate();
    }
  } catch (err) {
    console.error("Fatal bootstrap error:", err);
    document.body.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:center;height:100vh;font-family:system-ui,sans-serif;background:#1a1a2e;color:#e0e0e0;padding:2rem;">
        <div style="max-width:480px;text-align:center;">
          <svg style="width:48px;height:48px;margin-bottom:1rem;" viewBox="0 0 24 24" fill="none" stroke="#ff6b6b" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
          <h2 style="margin:0 0 0.5rem;">Swift POS failed to start</h2>
          <p style="margin:0 0 1rem;color:#aaa;">${esc(err?.message || "Unknown error")}</p>
          <pre style="background:#111;padding:1rem;border-radius:6px;overflow-x:auto;font-size:0.75rem;color:#ff6b6b;text-align:left;max-height:200px;overflow-y:auto;">${esc(err?.stack || "")}</pre>
          <button onclick="location.reload()" style="margin-top:1rem;padding:0.5rem 1.5rem;background:#ff6b6b;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:0.9rem;">Reload</button>
        </div>
      </div>`;
  }
})();
