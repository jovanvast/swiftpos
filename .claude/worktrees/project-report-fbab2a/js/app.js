// js/app.js — Vast POS main renderer (async, Dexie-backed)
import {
  db, initDefaults, seedDemoProducts, setSetting, getAllSettings,
  allocateInvoiceNumberTx, exportJson, importJson, formatMoney, todayISODate,
  DEFAULT_CATEGORIES, DEFAULT_EXPENSE_CATEGORIES,
} from "./db.js";
import {
  computeCartTotals, computeReturnRefund, lineTotalAfterDiscount,
  weightedAverageCost, saleTaxRate, localDateISO, clampLineQtyToStock,
  paginate, normalizeUgandaPhone,
} from "./logic.js";
import { renderBarChart, renderHBarChart, renderDonutChart } from "./charts.js";
import {
  isAuthConfigured, isAuthSessionActive, getAuthUsername, getCurrentUser,
  isCurrentUserAdmin, listUsers, addUser, removeUser,
  setupAuth, verifyLogin, changePassword, changeUsername, logout,
  isDefaultPasswordActive, devAutoLogin,
} from "./auth.js";

// BUG-9: Apply theme immediately to prevent flash before first render
(function applyThemeEarly() {
  const t = localStorage.getItem("vast_theme") || "dark";
  document.documentElement.setAttribute("data-theme", t);
}());

// ── Global error visibility (T-003) ──────────────────────────────────────────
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

// ── Toast notifications (replaces alert()) ────────────────────────────────────
function toast(msg, type = "info", duration = 3000) {
  const icons = { success: "✓", error: "✕", info: "ℹ" };
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.innerHTML = `<span>${icons[type] || "ℹ"}</span><span>${esc(msg)}</span>`;
  document.getElementById("toast-container")?.appendChild(el);
  setTimeout(() => el.remove(), duration);
}

// ── Confirm modal (replaces blocking confirm()) ───────────────────────────────
// L8: keep keyboard focus inside the dialog; Escape dismisses via `onEscape`.
function trapModalFocus(overlay, onEscape) {
  const focusables = () =>
    [...overlay.querySelectorAll("button, input, select, textarea, a[href]")].filter(el => !el.disabled);
  const first = focusables()[0];
  if (first) first.focus();
  else overlay.querySelector(".modal-box")?.setAttribute("tabindex", "-1");
  overlay.addEventListener("keydown", e => {
    if (e.key === "Escape") { e.stopPropagation(); onEscape?.(); return; }
    if (e.key !== "Tab") return;
    const els = focusables();
    if (!els.length) return;
    const idx = els.indexOf(document.activeElement);
    if (e.shiftKey && (idx <= 0)) { e.preventDefault(); els[els.length - 1].focus(); }
    else if (!e.shiftKey && idx === els.length - 1) { e.preventDefault(); els[0].focus(); }
  });
}

function confirmModal(message) {
  return new Promise(resolve => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.innerHTML = `
      <div class="modal-box" role="dialog" aria-modal="true">
        <p class="modal-msg">${esc(message)}</p>
        <div class="modal-actions">
          <button class="btn btn-danger" id="modal-ok">Confirm</button>
          <button class="btn btn-ghost" id="modal-cancel">Cancel</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const cleanup = (result) => { overlay.remove(); document.body.classList.remove("modal-open"); resolve(result); };
    document.body.classList.add("modal-open");
    trapModalFocus(overlay, () => cleanup(false));
    overlay.querySelector("#modal-ok").addEventListener("click",     () => cleanup(true));
    overlay.querySelector("#modal-cancel").addEventListener("click", () => cleanup(false));
    overlay.addEventListener("click", e => { if (e.target === overlay) cleanup(false); });
  });
}

// Multi-choice modal (e.g. backup import: merge vs replace). Resolves the
// chosen option's value, or null on cancel/dismiss.
function choiceModal(message, options) {
  return new Promise(resolve => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    const btns = options.map(o =>
      `<button type="button" class="btn ${o.className || ""}" data-choice="${esc(o.value)}">${esc(o.label)}</button>`).join("");
    overlay.innerHTML = `
      <div class="modal-box" role="dialog" aria-modal="true">
        <p class="modal-msg">${esc(message)}</p>
        <div class="modal-actions">
          ${btns}
          <button type="button" class="btn btn-ghost" data-choice="__cancel">Cancel</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    document.body.classList.add("modal-open");
    const cleanup = (result) => { overlay.remove(); document.body.classList.remove("modal-open"); resolve(result); };
    trapModalFocus(overlay, () => cleanup(null));
    overlay.querySelectorAll("[data-choice]").forEach(btn =>
      btn.addEventListener("click", () =>
        cleanup(btn.dataset.choice === "__cancel" ? null : btn.dataset.choice)));
    overlay.addEventListener("click", e => { if (e.target === overlay) cleanup(null); });
  });
}

// Single-line text prompt (e.g. void reason). Resolves string or null.
function promptModal(message, { placeholder = "", maxlength = 200 } = {}) {
  return new Promise(resolve => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.innerHTML = `
      <div class="modal-box" role="dialog" aria-modal="true">
        <p class="modal-msg">${esc(message)}</p>
        <input type="text" id="modal-prompt-input" class="modal-input" placeholder="${esc(placeholder)}" maxlength="${maxlength}" />
        <div class="modal-actions">
          <button type="button" class="btn btn-primary" id="modal-ok">Confirm</button>
          <button type="button" class="btn btn-ghost" id="modal-cancel">Cancel</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    document.body.classList.add("modal-open");
    const input = overlay.querySelector("#modal-prompt-input");
    input.focus();
    const cleanup = (result) => { overlay.remove(); document.body.classList.remove("modal-open"); resolve(result); };
    trapModalFocus(overlay, () => cleanup(null));
    overlay.querySelector("#modal-ok").addEventListener("click", () => cleanup(input.value.trim()));
    overlay.querySelector("#modal-cancel").addEventListener("click", () => cleanup(null));
    input.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); cleanup(input.value.trim()); }
      if (e.key === "Escape") cleanup(null);
    });
    overlay.addEventListener("click", e => { if (e.target === overlay) cleanup(null); });
  });
}

// ── Collapsible cards ─────────────────────────────────────────────────────────
function wireCollapsibles() {
  document.querySelectorAll(".card-header[id$='-toggle']").forEach(header => {
    const bodyId = header.id.replace("-toggle", "-body");
    const body   = document.getElementById(bodyId);
    if (!body) return;
    header.addEventListener("click", () => {
      const collapsed = body.classList.toggle("collapsed");
      header.classList.toggle("collapsed", collapsed);
    });
  });
}

// ── Sidebar status bar ────────────────────────────────────────────────────────
async function renderStatusBar() {
  const today = todayISODate();
  const todaySales = await db.sales.where("createdAtDate").equals(today).toArray();
  const revenue    = todaySales.filter(s => s.status !== "voided").reduce((a, s) => a + s.total, 0);
  const count      = todaySales.filter(s => s.status !== "voided").length;
  const elS = document.getElementById("status-sales");
  const elR = document.getElementById("status-revenue");
  if (elS) elS.textContent = `${count} sale${count !== 1 ? "s" : ""}`;
  if (elR) elR.textContent = formatMoney(revenue, currency());
}

// ── In-memory cart ────────────────────────────────────────────────────────────
// Map<productId, { productId, qty, lineDiscount: { type:'pct'|'fixed'|'none', value:number } }>
const cart = new Map();
// Cache product data to avoid repeated DB reads on every render
const cartCache = new Map(); // Map<productId, product>
/** Active POS category filter (`""` = All) */
let posCategoryFilter = "";
const CART_STORAGE_KEY = "vast_pos_cart";

// L9: pagination page state for capped lists
const paginationState = { adj: 1, po: 1, returns: 1, products: 1 };

function persistCart() {
  try {
    const data = [...cart.values()].map(l => ({
      productId: l.productId,
      qty: l.qty,
      lineDiscount: l.lineDiscount || { type: "none", value: 0 },
    }));
    localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(data));
  } catch (err) {
    console.warn("persistCart failed:", err);
  }
}

async function restoreCart() {
  try {
    const raw = localStorage.getItem(CART_STORAGE_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (!Array.isArray(data)) return;
    for (const line of data) {
      if (!line?.productId) continue;
      const p = await db.products.get(line.productId);
      if (!p || p.quantity <= 0) continue;
      const qty = Math.min(Math.max(1, Math.floor(Number(line.qty)) || 1), p.quantity);
      cartCache.set(line.productId, p);
      cart.set(line.productId, {
        productId: line.productId,
        qty,
        lineDiscount: line.lineDiscount || { type: "none", value: 0 },
      });
    }
  } catch {
    localStorage.removeItem(CART_STORAGE_KEY);
  }
}

// ── Cached settings (refreshed on load and save) ──────────────────────────────
let settings = {};

async function loadSettings() {
  settings = await getAllSettings();
}

function currency() { return settings.currency || "USD"; }
function taxRate()   { const t = Number(settings.taxRate); return Number.isFinite(t) && t >= 0 ? t : 0; }

// ── Escape HTML ───────────────────────────────────────────────────────────────
function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ── Pagination controls (L9) ──────────────────────────────────────────────────
function renderPaginationControls(container, { page, totalPages, total }, onPageChange) {
  if (!container) return;
  container.innerHTML = "";
  if (totalPages <= 1) return;

  const btn = (label, pg, active = false, disabled = false) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    if (active) b.classList.add("pg-active");
    b.disabled = disabled;
    b.addEventListener("click", () => { if (!disabled && pg !== page) onPageChange(pg); });
    return b;
  };

  container.appendChild(btn("«", 1, false, page <= 1));
  container.appendChild(btn("‹", page - 1, false, page <= 1));

  // Show up to 5 page buttons around current page
  const rangeStart = Math.max(1, page - 2);
  const rangeEnd   = Math.min(totalPages, rangeStart + 4);
  for (let i = rangeStart; i <= rangeEnd; i++) {
    container.appendChild(btn(String(i), i, i === page));
  }

  container.appendChild(btn("›", page + 1, false, page >= totalPages));
  container.appendChild(btn("»", totalPages, false, page >= totalPages));

  const info = document.createElement("span");
  info.className = "pg-info";
  info.textContent = `${total} item${total === 1 ? "" : "s"}`;
  container.appendChild(info);
}

// ── Navigation ────────────────────────────────────────────────────────────────
function showNav(panelId) {
  document.querySelectorAll("#nav-tabs button").forEach(btn =>
    btn.classList.toggle("active", btn.dataset.panel === panelId));
  document.querySelectorAll(".panel").forEach(p =>
    p.classList.toggle("active", p.id === `panel-${panelId}`));
}

// ── Role enforcement (H3) ─────────────────────────────────────────────────────
// Matrix: staff may sell, process returns/adjustments and discount carts.
// Everything else — catalog edits, stock-in, suppliers, expenses, reports,
// settings, backups, users — requires an admin.
const STAFF_PANELS = new Set(["pos", "returns", "stock"]);

async function requireAdmin(action = "This action") {
  if (!(await isCurrentUserAdmin())) {
    toast(`${action} requires an admin account.`, "error");
    return false;
  }
  return true;
}

/** Keep the sidebar honest for staff sessions (real enforcement is function-level). */
async function applyRoleUI() {
  const isAdmin = await isCurrentUserAdmin();
  document.querySelectorAll("#nav-tabs button[data-panel]").forEach(btn => {
    btn.hidden = !isAdmin && !STAFF_PANELS.has(btn.dataset.panel);
  });
}

// ── Auth gate ─────────────────────────────────────────────────────────────────
function enterApp() {
  document.getElementById("auth-gate")?.setAttribute("hidden", "");
  document.getElementById("app-shell")?.removeAttribute("hidden");
  void applyRoleUI().then(() => showNav("pos"));
}

function showAuthError(msg) {
  const el = document.getElementById("auth-error");
  if (!el) return;
  if (msg) {
    el.textContent = msg;
    el.removeAttribute("hidden");
  } else {
    el.textContent = "";
    el.setAttribute("hidden", "");
  }
}

async function prepareAuthForm() {
  const configured = await isAuthConfigured();
  const confirmWrap = document.getElementById("auth-confirm-wrap");
  const subtitle = document.getElementById("auth-subtitle");
  const submitLabel = document.getElementById("auth-submit-label");
  const usernameInput = document.getElementById("auth-username");

  if (confirmWrap) confirmWrap.hidden = configured;
  if (subtitle) {
    subtitle.textContent = configured
      ? "Sign in to access shop data"
      : "Create the first login for this shop";
  }
  if (submitLabel) submitLabel.textContent = configured ? "Unlock" : "Create login";
  if (usernameInput) usernameInput.value = configured ? await getAuthUsername() : "admin";

  showAuthError("");
  const pass = document.getElementById("auth-password");
  const confirm = document.getElementById("auth-confirm");
  if (pass) pass.value = "";
  if (confirm) confirm.value = "";
  // H2: never print default credentials on screen.
  const hint = document.getElementById("auth-hint");
  if (hint) {
    hint.textContent = configured
      ? ""
      : "First run: create the administrator login for this shop (password: min 8 characters).";
  }
}

async function lockApp() {
  logout();
  document.getElementById("app-shell")?.setAttribute("hidden", "");
  document.getElementById("auth-gate")?.removeAttribute("hidden");
  await prepareAuthForm();
  document.getElementById("auth-password")?.focus();
}

// H2: the app no longer silently provisions admin/admin. A fresh install shows
// the "Create the first login" form; legacy installs that still have the
// default credential active are forced through a password change on sign-in.
async function initAuthGate() {
  // Dev-only bypass, active only when launched with VASTPOS_DEV_SKIP_LOGIN=1.
  if (window.electronAPI?.devSkipLogin && !isAuthSessionActive()) {
    await devAutoLogin();
    enterApp();
    return;
  }

  await prepareAuthForm();

  if (isAuthSessionActive()) {
    if (await isDefaultPasswordActive()) {
      showForceChange();
      return;
    }
    enterApp();
    return;
  }

  document.getElementById("auth-gate")?.removeAttribute("hidden");
  document.getElementById("app-shell")?.setAttribute("hidden", "");
  document.getElementById("auth-password")?.focus();
}

function showForceChange() {
  document.getElementById("auth-gate")?.removeAttribute("hidden");
  document.getElementById("app-shell")?.setAttribute("hidden", "");
  document.getElementById("auth-form")?.setAttribute("hidden", "");
  const wrap = document.getElementById("force-change-wrap");
  if (wrap) wrap.hidden = false;
  document.getElementById("fc-new")?.focus();
}

function hideForceChange() {
  document.getElementById("auth-form")?.removeAttribute("hidden");
  const wrap = document.getElementById("force-change-wrap");
  if (wrap) wrap.hidden = true;
}

function wireAuthEvents() {
  document.getElementById("auth-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    const username = document.getElementById("auth-username")?.value || "";
    const password = document.getElementById("auth-password")?.value || "";
    const confirm = document.getElementById("auth-confirm")?.value || "";
    const submitBtn = document.getElementById("auth-submit");
    if (submitBtn) submitBtn.disabled = true;
    showAuthError("");

    try {
      const configured = await isAuthConfigured();
      if (!configured) {
        if (password !== confirm) {
          showAuthError("Passwords do not match.");
          return;
        }
        await setupAuth(username, password);
        toast("Login created.", "success");
      } else {
        const ok = await verifyLogin(username, password);
        if (!ok) {
          showAuthError("Incorrect username or password.");
          return;
        }
        // H2: a login that still uses the default credential cannot proceed
        // until a real password is set.
        if (await isDefaultPasswordActive()) {
          showForceChange();
          return;
        }
      }
      enterApp();
      await renderAll();
    } catch (err) {
      showAuthError(err.message || "Could not sign in.");
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  // H2: forced password change for the legacy/default admin account
  document.getElementById("force-change-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    const next    = document.getElementById("fc-new")?.value || "";
    const confirm = document.getElementById("fc-confirm")?.value || "";
    const errEl   = document.getElementById("fc-error");
    const showError = (msg) => {
      if (!errEl) return;
      errEl.textContent = msg;
      errEl.hidden = !msg;
    };
    showError("");
    if (next !== confirm) { showError("Passwords do not match."); return; }
    try {
      await changePassword("admin", next);
      hideForceChange();
      e.target.reset();
      toast("Password updated. Welcome.", "success");
      enterApp();
      await renderAll();
    } catch (err) {
      showError(err.message || "Could not update password.");
    }
  });

  document.getElementById("auth-password-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    const current = document.getElementById("ap-current")?.value || "";
    const next = document.getElementById("ap-new")?.value || "";
    const confirm = document.getElementById("ap-confirm")?.value || "";
    if (next !== confirm) {
      toast("New passwords do not match.", "error");
      return;
    }
    try {
      await changePassword(current, next);
      e.target.reset();
      toast("Password updated.", "success");
    } catch (err) {
      toast(err.message || "Could not update password.", "error");
    }
  });

  document.getElementById("auth-username-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    const next = document.getElementById("au-new")?.value || "";
    const current = document.getElementById("au-current")?.value || "";
    try {
      const username = await changeUsername(next, current);
      e.target.reset();
      toast(`Username updated to “${username}”.`, "success");
      await renderAuthUsersSection();
    } catch (err) {
      toast(err.message || "Could not update username.", "error");
    }
  });

  document.getElementById("auth-add-user-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    const username = document.getElementById("add-user-name")?.value || "";
    const role = document.getElementById("add-user-role")?.value || "staff";
    const password = document.getElementById("add-user-pass")?.value || "";
    const confirm = document.getElementById("add-user-confirm")?.value || "";
    if (password !== confirm) {
      toast("Passwords do not match.", "error");
      return;
    }
    try {
      await addUser(username, password, role);
      e.target.reset();
      toast(`User “${username.trim()}” added.`, "success");
      await renderAuthUsersSection();
    } catch (err) {
      toast(err.message || "Could not add user.", "error");
    }
  });

  document.getElementById("btn-lock-now")?.addEventListener("click", async () => {
    if (!await confirmModal("Lock the app now? You will need your password to unlock.")) return;
    await lockApp();
  });

  // Sidebar "Lock" button (T-010)
  document.getElementById("btn-logout")?.addEventListener("click", async () => {
    if (!await confirmModal("Log out and lock the register? Unfinished carts are kept for this device.")) return;
    await lockApp();
  });

  // Sales CSV export (T-010)
  document.getElementById("btn-export-csv")?.addEventListener("click", exportSalesCsv);

  // Product CSV import (T-010)
  document.getElementById("import-csv-file")?.addEventListener("change", async e => {
    if (!(await requireAdmin("Importing products"))) { e.target.value = ""; return; }
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const { added, updated, skipped } = await importProductsCsv(await file.text());
      await Promise.all([renderCatalog(), renderStock(), renderReports(), renderReorderReport()]);
      toast(`Product import finished: ${added} added, ${updated} updated, ${skipped} skipped.`, "success");
    } catch (err) {
      toast(err.message || "Could not import the CSV.", "error");
    }
    e.target.value = "";
  });
}

// ── Cart totals ───────────────────────────────────────────────────────────────
async function cartTotalsWithRules() {
  const lines = [];
  for (const line of cart.values()) {
    const p = cartCache.get(line.productId);
    if (!p) continue;
    lines.push({ productId: line.productId, qty: line.qty, unitPrice: p.unitPrice, lineDiscount: line.lineDiscount });
  }
  const manualDiscount = {
    type:  document.getElementById("cart-discount-type")?.value || "none",
    value: Number(document.getElementById("cart-discount-value")?.value) || 0,
  };
  const rules = await db.discountRules.where("active").equals(1).toArray();
  return computeCartTotals(lines, manualDiscount, rules, taxRate());
}

// ── Render header ─────────────────────────────────────────────────────────────
function renderHeader() {
  const el = document.getElementById("shop-title");
  if (el) el.textContent = settings.shopName || "Vast POS";
  const sloganEl = document.getElementById("shop-slogan");
  if (sloganEl) {
    const slogan = (settings.slogan ?? "Spare parts · sales & stock").trim();
    sloganEl.textContent = slogan;
    sloganEl.hidden = !slogan;
  }
}

// ── Category helpers ──────────────────────────────────────────────────────────
function productCategories() {
  const cats = settings.categories;
  return Array.isArray(cats) && cats.length ? cats : DEFAULT_CATEGORIES;
}

function expenseCategories() {
  const cats = settings.expenseCategories;
  return Array.isArray(cats) && cats.length ? cats : DEFAULT_EXPENSE_CATEGORIES;
}

async function fillCategorySelects() {
  const cats = productCategories();
  const sel  = document.getElementById("pf-category");
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = cats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
  if (prev) sel.value = prev;
}

async function fillExpenseCategorySelects(prefer) {
  const cats = expenseCategories();
  const sel  = document.getElementById("ef-cat");
  if (!sel) return;
  const prev = prefer ?? sel.value;
  sel.innerHTML = cats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
  if (prev && cats.includes(prev)) sel.value = prev;
}

function renderManagedCategoryList(hostId, cats, removeAttr) {
  const host = document.getElementById(hostId);
  if (!host) return;
  if (!cats.length) {
    host.innerHTML = `<p class="muted m-0">No categories yet.</p>`;
    return;
  }
  host.innerHTML = cats.map((c, i) => `
    <div class="cat-row">
      <span>${esc(c)}</span>
      <button type="button" class="btn-icon danger" ${removeAttr}="${i}" title="Remove">
        <svg class="icon"><use href="#ic-trash"/></svg>
      </button>
    </div>
  `).join("");
}

function renderProductCategoryList() {
  renderManagedCategoryList("cat-list", productCategories(), "data-del-cat");
  document.getElementById("cat-list")?.querySelectorAll("[data-del-cat]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const idx = Number(btn.dataset.delCat);
      const cats = [...productCategories()];
      const name = cats[idx];
      if (!name) return;
      if (!await confirmModal(`Remove product category “${name}”?`)) return;
      cats.splice(idx, 1);
      await setSetting("categories", cats);
      await loadSettings();
      renderCatTabs();
      await fillCategorySelects();
      renderProductCategoryList();
      toast("Category removed.", "success");
    });
  });
}

function renderExpenseCategoryList() {
  renderManagedCategoryList("exp-cat-list", expenseCategories(), "data-del-exp-cat");
  document.getElementById("exp-cat-list")?.querySelectorAll("[data-del-exp-cat]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const idx = Number(btn.dataset.delExpCat);
      const cats = [...expenseCategories()];
      const name = cats[idx];
      if (!name) return;
      if (!await confirmModal(`Remove expense category “${name}”?`)) return;
      cats.splice(idx, 1);
      await setSetting("expenseCategories", cats);
      await loadSettings();
      await fillExpenseCategorySelects();
      renderExpenseCategoryList();
      toast("Expense category removed.", "success");
    });
  });
}

async function addProductCategory(name) {
  const trimmed = String(name || "").trim();
  if (!trimmed) { toast("Enter a category name.", "error"); return null; }
  const cats = [...productCategories()];
  if (cats.some(c => c.toLowerCase() === trimmed.toLowerCase())) {
    toast("That category already exists.", "error");
    return null;
  }
  cats.push(trimmed);
  await setSetting("categories", cats);
  await loadSettings();
  renderCatTabs();
  await fillCategorySelects();
  renderProductCategoryList();
  return trimmed;
}

async function addExpenseCategory(name) {
  const trimmed = String(name || "").trim();
  if (!trimmed) { toast("Enter a category name.", "error"); return null; }
  const cats = [...expenseCategories()];
  if (cats.some(c => c.toLowerCase() === trimmed.toLowerCase())) {
    toast("That category already exists.", "error");
    return null;
  }
  cats.push(trimmed);
  await setSetting("expenseCategories", cats);
  await loadSettings();
  await fillExpenseCategorySelects(trimmed);
  renderExpenseCategoryList();
  return trimmed;
}

// ── Logo ──────────────────────────────────────────────────────────────────────
const LOGO_MAX_BYTES = 512 * 1024; // 512 KB
const PRODUCT_IMAGE_MAX_BYTES = 256 * 1024; // 256 KB
let productFormImage = null;

function safeProductImageSrc(url) {
  return typeof url === "string" && url.startsWith("data:image/") ? url : null;
}

function renderProductImagePreview(dataUrl) {
  const preview = document.getElementById("pf-image-preview");
  if (!preview) return;
  const src = safeProductImageSrc(dataUrl);
  preview.innerHTML = src
    ? `<img src="${src}" alt="Product photo preview" />`
    : `<span class="product-image-placeholder">No photo</span>`;
}

function productThumbHtml(dataUrl, extraClass = "") {
  const src = safeProductImageSrc(dataUrl);
  const cls = ["product-thumb", extraClass].filter(Boolean).join(" ");
  if (!src) {
    return `<div class="${cls} product-thumb-empty" aria-hidden="true"><svg class="icon"><use href="#ic-box"/></svg></div>`;
  }
  return `<img class="${cls}" src="${src}" alt="" loading="lazy" />`;
}

function applyLogoToUI(dataUrl) {
  // H1: the logo can arrive via a crafted backup import — only genuine
  // data:image/ URLs are ever interpolated into HTML.
  const src = safeProductImageSrc(dataUrl);
  const preview = document.getElementById("logo-preview");
  const sidebar = document.getElementById("sidebar-logo");
  if (preview) {
    if (src) {
      preview.innerHTML = `<img src="${src}" alt="Business logo" />`;
    } else {
      preview.innerHTML = `<span class="logo-placeholder">No logo uploaded</span>`;
    }
  }
  if (sidebar) {
    if (src) {
      sidebar.src = src;
      sidebar.hidden = false;
    } else {
      sidebar.removeAttribute("src");
      sidebar.hidden = true;
    }
  }
  if (window.electronAPI?.setWindowIcon) {
    window.electronAPI.setWindowIcon(dataUrl || null).catch?.(() => {});
  }
}

function renderLogo() {
  applyLogoToUI(settings.logo || null);
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Could not read file"));
    reader.readAsDataURL(file);
  });
}

// ── Supplier selects ──────────────────────────────────────────────────────────
async function fillSupplierSelects() {
  const suppliers = await db.suppliers.toArray();
  const opts = suppliers.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("");

  const pfSup = document.getElementById("pf-suppliers");
  if (pfSup) pfSup.innerHTML = opts;

  const poSup = document.getElementById("po-supplier");
  if (poSup) poSup.innerHTML = `<option value="">— none —</option>` + opts;
}


// ── POS category tabs ─────────────────────────────────────────────────────────
function renderCatTabs() {
  const host = document.getElementById("cat-tabs");
  if (!host) return;
  const cats = productCategories();
  host.innerHTML = "";

  const makeTab = (label, value) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cat-tab" + (posCategoryFilter === value ? " active" : "");
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", posCategoryFilter === value ? "true" : "false");
    btn.textContent = label;
    btn.addEventListener("click", async () => {
      posCategoryFilter = value;
      renderCatTabs();
      await renderPosProductList(document.getElementById("pos-search")?.value || "");
    });
    host.appendChild(btn);
  };

  makeTab("All", "");
  for (const c of cats) makeTab(c, c);
}

// ── POS product list ──────────────────────────────────────────────────────────
async function renderPosProductList(filter = "") {
  const host = document.getElementById("pos-product-list");
  if (!host) return;
  const q = filter.trim().toLowerCase();
  let products = await db.products.toArray();

  if (posCategoryFilter) {
    products = products.filter(p => (p.category || "") === posCategoryFilter);
  }
  if (q) {
    products = products.filter(p =>
      (p.name || "").toLowerCase().includes(q) ||
      (p.sku || "").toLowerCase().includes(q) ||
      (p.barcode || "").toLowerCase().includes(q) ||
      (p.category || "").toLowerCase().includes(q));
  }
  products.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  host.innerHTML = "";
  if (!products.length) {
    host.innerHTML = '<div class="empty-state">No products match. Add products in the Products panel.</div>';
    return;
  }
  for (const p of products) {
    const qty = Number(p.quantity) || 0;
    const outOfStock = qty <= 0;
    const lowStock   = !outOfStock && qty <= (Number(p.reorderLevel) || 0);
    const pillClass  = outOfStock ? "out" : lowStock ? "low" : "ok";
    const pillText   = outOfStock ? "Out" : `${qty} left`;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "product-card-g" + (lowStock ? " low-stock" : "");
    btn.disabled = outOfStock;
    btn.setAttribute("aria-label", outOfStock ? `${p.name} — out of stock` : `Add ${p.name} to cart, ${qty} in stock`);
    btn.innerHTML = `
      ${productThumbHtml(p.image, "pcg-photo-img")}
      <div class="pcg-name">${esc(p.name)}</div>
      <div class="pcg-sku">${esc(p.sku)} · ${esc(p.category)}</div>
      <div class="pcg-footer">
        <div class="pcg-price">${formatMoney(p.unitPrice, currency())}</div>
        <span class="pcg-pill ${pillClass}">${pillText}</span>
      </div>`;
    btn.addEventListener("click", () => {
      btn.classList.remove("just-added");
      void btn.offsetWidth;
      btn.classList.add("just-added");
      addToCart(p.id);
    });
    host.appendChild(btn);
  }
}

// ── Cart ──────────────────────────────────────────────────────────────────────
async function addToCart(productId) {
  const p = await db.products.get(productId);
  if (!p || p.quantity <= 0) return;
  cartCache.set(productId, p);
  const existing = cart.get(productId);
  const nextQty  = (existing?.qty || 0) + 1;
  if (nextQty > p.quantity) { toast(`Only ${p.quantity} in stock for ${p.name}.`, "error"); return; }
  cart.set(productId, { productId, qty: nextQty, lineDiscount: existing?.lineDiscount || { type: "none", value: 0 } });
  await renderCart();
}

async function setLineQty(productId, qty) {
  const p = cartCache.get(productId) || await db.products.get(productId);
  if (!p) return;
  cartCache.set(productId, p);
  const n = Math.max(0, Math.floor(Number(qty)) || 0);
  if (n === 0) { cart.delete(productId); cartCache.delete(productId); await renderCart(); return; }
  if (n > p.quantity) { toast(`Max available: ${p.quantity}`, "error"); await renderCart(); return; }
  const existing = cart.get(productId);
  cart.set(productId, { ...existing, productId, qty: n });
  await renderCart();
}

async function renderCart() {
  const linesHost  = document.getElementById("cart-lines");
  const totalsHost = document.getElementById("cart-totals");
  const layout     = document.querySelector(".pos-layout");
  const countBadge = document.getElementById("cart-count");
  const checkoutEl = document.getElementById("checkout-total");
  if (!linesHost || !totalsHost) return;
  linesHost.innerHTML = "";

  // Rehydrate cache from IndexedDB for any missing products
  for (const { productId } of cart.values()) {
    if (!cartCache.has(productId)) {
      const p = await db.products.get(productId);
      if (p) cartCache.set(productId, p);
      else cart.delete(productId);
    }
  }

  const itemCount = [...cart.values()].reduce((n, l) => n + l.qty, 0);

  // Show / hide cart panel (CSS: .pos-right is display:none until .cart-open)
  if (layout) layout.classList.toggle("cart-open", cart.size > 0);

  if (countBadge) {
    countBadge.textContent = String(itemCount);
    countBadge.hidden = itemCount === 0;
  }

  if (cart.size === 0) {
    linesHost.innerHTML = `<div class="cart-empty-state">
      <svg width="40" height="40"><use href="#ic-cart"/></svg>
      <p>Cart is empty</p>
    </div>`;
    totalsHost.innerHTML = "";
    if (checkoutEl) checkoutEl.textContent = "";
    persistCart();
    return;
  }

  for (const { productId, qty, lineDiscount } of cart.values()) {
    const p = cartCache.get(productId);
    if (!p) continue;

    let lineTotal = p.unitPrice * qty;
    if (lineDiscount?.type === "pct")   lineTotal -= lineTotal * ((lineDiscount.value || 0) / 100);
    if (lineDiscount?.type === "fixed") lineTotal -= (lineDiscount.value || 0);
    lineTotal = Math.max(0, lineTotal);

    const row = document.createElement("div");
    row.className = "cart-line";

    const info = document.createElement("div");
    info.className = "cart-line-info";
    info.innerHTML = `${productThumbHtml(p.image, "cart-line-thumb")}
      <div class="cart-line-text">
        <div class="cart-line-name">${esc(p.name)}</div>
        <div class="cart-line-price">${formatMoney(p.unitPrice, currency())} each · ${esc(p.sku)}</div>
      </div>`;

    const stepper = document.createElement("div");
    stepper.className = "qty-stepper";
    const btnMinus = document.createElement("button");
    btnMinus.type = "button"; btnMinus.textContent = "−"; btnMinus.setAttribute("aria-label", "Decrease quantity");
    const inp = document.createElement("input");
    inp.type = "number"; inp.min = "1"; inp.max = String(p.quantity); inp.value = String(qty);
    inp.setAttribute("aria-label", `Quantity for ${p.name}`);
    const btnPlus = document.createElement("button");
    btnPlus.type = "button"; btnPlus.textContent = "+"; btnPlus.setAttribute("aria-label", "Increase quantity");
    btnMinus.addEventListener("click", () => setLineQty(productId, qty - 1));
    btnPlus.addEventListener("click",  () => setLineQty(productId, qty + 1));
    inp.addEventListener("change", () => setLineQty(productId, inp.value));
    stepper.append(btnMinus, inp, btnPlus);

    const totalEl = document.createElement("div");
    totalEl.className = "cart-line-total";
    totalEl.textContent = formatMoney(lineTotal, currency());

    const rm = document.createElement("button");
    rm.className = "cart-remove"; rm.title = "Remove"; rm.textContent = "✕";
    rm.setAttribute("aria-label", `Remove ${p.name}`);
    rm.addEventListener("click", () => { cart.delete(productId); cartCache.delete(productId); renderCart(); });

    const actions = document.createElement("div");
    actions.className = "cart-line-actions";
    actions.append(stepper, totalEl, rm);

    row.append(info, actions);
    linesHost.appendChild(row);
  }

  const { sub, totalDiscount: discount, autoDiscount, appliedRules, tax, total } = await cartTotalsWithRules();
  let html = `<div class="totals-row"><span>Subtotal</span><span>${formatMoney(sub, currency())}</span></div>`;
  if (appliedRules.length) {
    for (const r of appliedRules) {
      html += `<div class="totals-row discount rule-discount"><span><svg class="icon"><use href="#ic-tag"/></svg> ${esc(r.name)}</span><span>−${formatMoney(r.amount, currency())}</span></div>`;
    }
  }
  if (discount > autoDiscount) {
    html += `<div class="totals-row discount"><span>Manual discount</span><span>−${formatMoney(discount - autoDiscount, currency())}</span></div>`;
  } else if (discount > 0 && !appliedRules.length) {
    html += `<div class="totals-row discount"><span>Discount</span><span>−${formatMoney(discount, currency())}</span></div>`;
  }
  if (taxRate() > 0) html += `<div class="totals-row"><span>Tax (${(taxRate()*100).toFixed(1)}%)</span><span>${formatMoney(tax, currency())}</span></div>`;
  html += `<div class="totals-row grand"><span>Total</span><span>${formatMoney(total, currency())}</span></div>`;
  totalsHost.innerHTML = html;
  if (checkoutEl) checkoutEl.textContent = formatMoney(total, currency());
  persistCart();
}

function clearCart() { cart.clear(); cartCache.clear(); renderCart(); }

// H10/M17: sync a product's live DB state into the cart after an external
// change (product edit, stock-in). Updates the cached snapshot so prices,
// names and stepper caps reflect reality, and clamps the line quantity if
// stock shrank below what the cart holds.
async function refreshCartProduct(productId) {
  if (!cart.has(productId) && !cartCache.has(productId)) return;
  const p = await db.products.get(productId);
  if (!p) { cart.delete(productId); cartCache.delete(productId); return; }
  cartCache.set(productId, p);
  const line = cart.get(productId);
  if (!line) return;
  const qty = clampLineQtyToStock(line.qty, p.quantity);
  if (qty === 0) {
    cart.delete(productId);
    toast(`${p.name} is out of stock and was removed from the cart.`, "info");
  } else if (qty !== line.qty) {
    cart.set(productId, { ...line, qty });
    toast(`${p.name}: quantity adjusted to ${qty} — stock changed.`, "info");
  }
}

// ── Complete sale ─────────────────────────────────────────────────────────────
const MOBILE_MONEY_METHODS = { mtn_momo: { provider: "mtn", label: "MTN Mobile Money" },
                                airtel_money: { provider: "airtel", label: "Airtel Money" } };

async function completeSale() {
  if (cart.size === 0) { toast("Cart is empty.", "error"); return; }

  // Pre-check stock so the cashier finds out early; the authoritative re-check
  // happens inside the write transaction below (C4). Note: for mobile money,
  // customer approval can take up to ~90s, during which stock could change
  // again — the transaction's re-check still protects against overselling,
  // but a payment that succeeds right as stock runs out needs a manual refund;
  // there's no stock hold/reservation during the pending-approval window.
  const lines = [];
  for (const { productId, qty, lineDiscount } of cart.values()) {
    const p = await db.products.get(productId);
    if (!p || qty > p.quantity) {
      toast("Stock changed — please review the cart.", "error");
      await renderCart();
      return;
    }
    const lineTotal = lineTotalAfterDiscount(p.unitPrice, qty, lineDiscount);
    lines.push({ productId, sku: p.sku, name: p.name, unitPrice: p.unitPrice,
                 costPrice: p.costPrice || 0, qty, lineDiscount, lineTotal });
  }

  const { sub, totalDiscount: discount, autoDiscount, appliedRules, tax, total } = await cartTotalsWithRules();
  const paymentMethod   = document.getElementById("payment-method")?.value || "cash";
  const discountType    = document.getElementById("cart-discount-type")?.value || "none";
  const discountValue   = Number(document.getElementById("cart-discount-value")?.value) || 0;
  const saleFields = { lines, sub, discount, autoDiscount, appliedRules, tax, total, paymentMethod, discountType, discountValue };

  const mm = MOBILE_MONEY_METHODS[paymentMethod];
  if (mm) {
    const reference = await mobileMoneyModal(mm, total);
    if (!reference) return; // cancelled, declined, or timed out — nothing charged, nothing saved
    await finalizeSale(saleFields, reference);
    return;
  }

  await finalizeSale(saleFields, null);
}

async function finalizeSale(saleFields, paymentReference) {
  const { lines, sub, discount, autoDiscount, appliedRules, tax, total, paymentMethod, discountType, discountValue } = saleFields;
  let savedSale = null;
  try {
    // C3 + C4: invoice allocation, per-line stock re-check, decrement and the
    // sale record all happen in ONE transaction — atomic and race-free.
    await db.transaction("rw", db.products, db.sales, db.settings, async () => {
      const invoiceNumber = await allocateInvoiceNumberTx();

      for (const line of lines) {
        const p = await db.products.get(line.productId);
        if (!p || (Number(p.quantity) || 0) < line.qty) {
          throw new Error(`Stock changed for ${line.name}. Please review the cart and retry.`);
        }
      }
      for (const line of lines) {
        const p = await db.products.get(line.productId);
        await db.products.update(line.productId, { quantity: p.quantity - line.qty });
      }

      const sale = {
        id: crypto.randomUUID(),
        invoiceNumber,
        createdAt: new Date().toISOString(),
        createdAtDate: todayISODate(),
        paymentMethod,
        ...(paymentReference ? { paymentReference } : {}),
        subtotal: sub,
        discount,
        discountType,
        discountValue,
        autoDiscount,
        appliedRules,
        tax,
        taxRate: taxRate(),
        total,
        lines,
        status: "completed",
      };
      await db.sales.add(sale);
      savedSale = sale;
    });
  } catch (err) {
    toast(err.message || "Could not complete the sale.", "error");
    await renderCart();
    return;
  }

  // Reset discount fields
  const dType = document.getElementById("cart-discount-type");
  const dVal  = document.getElementById("cart-discount-value");
  if (dType) dType.value = "none";
  if (dVal)  dVal.value  = "0";

  clearCart();
  await Promise.all([renderPosProductList(document.getElementById("pos-search")?.value || ""), renderCatalog(), renderStock()]);
  await renderStatusBar();
  openReceipt(savedSale);
}

// Prompts for the customer's phone number, sends a Request-to-Pay, then polls
// for their approval. Resolves with the provider's transaction reference on
// success, or null on cancel/decline/failure/timeout — caller must treat null
// as "nothing happened," never partially completing the sale.
function mobileMoneyModal({ provider, label }, total) {
  return new Promise(resolve => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.innerHTML = `
      <div class="modal-box" role="dialog" aria-modal="true">
        <p class="modal-msg">Enter the customer's ${esc(label)} number to request ${esc(formatMoney(total, currency()))}.</p>
        <input type="text" id="mm-phone-input" class="modal-input" placeholder="07XXXXXXXX" inputmode="tel" />
        <p id="mm-status" class="muted" style="margin-top:0.5rem;min-height:1.2em"></p>
        <div class="modal-actions">
          <button type="button" class="btn btn-primary" id="mm-send">Send request</button>
          <button type="button" class="btn btn-ghost" id="mm-cancel">Cancel</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    document.body.classList.add("modal-open");
    const input     = overlay.querySelector("#mm-phone-input");
    const status     = overlay.querySelector("#mm-status");
    const sendBtn    = overlay.querySelector("#mm-send");
    const cancelBtn  = overlay.querySelector("#mm-cancel");
    input.focus();

    let done = false;
    let pollTimer = null;
    const setStatus = (msg, isError) => { status.textContent = msg; status.style.color = isError ? "var(--danger)" : ""; };
    const setBusy = (busy) => { sendBtn.disabled = busy; input.disabled = busy; };

    const cleanup = (result) => {
      if (done) return;
      done = true;
      if (pollTimer) clearTimeout(pollTimer);
      overlay.remove();
      document.body.classList.remove("modal-open");
      resolve(result);
    };
    trapModalFocus(overlay, () => cleanup(null));
    cancelBtn.addEventListener("click", () => cleanup(null));
    overlay.addEventListener("click", e => { if (e.target === overlay) cleanup(null); });

    const poll = async (referenceId, deadline) => {
      if (done) return;
      if (Date.now() > deadline) {
        setStatus("No response from the customer in time. They can try again.", true);
        setBusy(false);
        return;
      }
      const result = await window.electronAPI?.checkPaymentStatus?.(provider, referenceId);
      if (done) return;
      if (!result?.ok) {
        setStatus(result?.error || "Could not check payment status.", true);
        setBusy(false);
        return;
      }
      if (result.status === "SUCCESSFUL") { setStatus("Payment approved."); cleanup(referenceId); return; }
      if (result.status === "FAILED") {
        setStatus("Payment was declined or failed. The customer can try again.", true);
        setBusy(false);
        return;
      }
      pollTimer = setTimeout(() => poll(referenceId, deadline), 3000);
    };

    const send = async () => {
      const phone = normalizeUgandaPhone(input.value);
      if (!phone) { setStatus("Enter a valid Uganda phone number (e.g. 07XXXXXXXX).", true); return; }
      setBusy(true);
      setStatus("Sending payment request…");

      const externalId = crypto.randomUUID();
      const started = await window.electronAPI?.requestToPay?.(provider, phone, total, externalId);
      if (done) return;
      if (!started?.ok) {
        setStatus(started?.error || "Could not start the payment request.", true);
        setBusy(false);
        return;
      }
      setStatus("Waiting for the customer to approve on their phone…");
      pollTimer = setTimeout(() => poll(started.referenceId, Date.now() + 90_000), 3000);
    };

    sendBtn.addEventListener("click", send);
    input.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); send(); }
      if (e.key === "Escape") cleanup(null);
    });
  });
}


// ── Receipt modal ─────────────────────────────────────────────────────────────
function buildReceiptHTML(sale) {
  const address = (settings.receiptAddress || "").trim();
  const footer  = (settings.receiptFooter  || "Thank you for your business.").trim();
  const slogan  = (settings.slogan || "").trim();
  const logo = safeProductImageSrc(settings.logo) || ""; // H1: never interpolate unvalidated sources
  const rows = sale.lines.map(l =>
    `<tr><td>${esc(l.name)} × ${l.qty}</td><td class="r">${formatMoney(l.lineTotal, currency())}</td></tr>`
  ).join("");
  const ruleRows = (sale.appliedRules || []).map(r =>
    `<tr class="disc"><td><svg class="icon"><use href="#ic-tag"/></svg> ${esc(r.name)}</td><td class="r">−${formatMoney(r.amount, currency())}</td></tr>`
  ).join("");
  return `
    <div class="receipt-inner">
      ${logo ? `<img class="receipt-logo" src="${logo}" alt="" />` : ""}
      <h2>${esc(settings.shopName || "Vast POS")}</h2>
      ${slogan ? `<p class="slogan">${esc(slogan)}</p>` : ""}
      ${address ? `<p class="addr">${esc(address).replace(/\n/g,"<br>")}</p>` : ""}
      <p class="meta">${esc(sale.invoiceNumber)} · ${new Date(sale.createdAt).toLocaleString()}</p>
      <hr>
      <table>${rows}</table>
      <hr>
      <table class="totals">
        <tr><td>Subtotal</td><td class="r">${formatMoney(sale.subtotal, currency())}</td></tr>
        ${ruleRows}
        ${sale.discount > 0 ? `<tr class="disc"><td>Discount</td><td class="r">−${formatMoney(sale.discount, currency())}</td></tr>` : ""}
        ${sale.tax > 0 ? `<tr><td>Tax</td><td class="r">${formatMoney(sale.tax, currency())}</td></tr>` : ""}
        <tr class="grand"><td><strong>Total</strong></td><td class="r"><strong>${formatMoney(sale.total, currency())}</strong></td></tr>
        <tr><td>Payment</td><td class="r">${esc(sale.paymentMethod)}</td></tr>
      </table>
      <hr>
      <p class="footer">${esc(footer)}</p>
    </div>`;
}

function openReceipt(sale) {
  const modal   = document.getElementById("receipt-modal");
  const content = document.getElementById("receipt-content");
  const printRoot = document.getElementById("print-root");
  if (!modal || !content) return;

  const html = buildReceiptHTML(sale);
  content.innerHTML = html;
  if (printRoot) printRoot.innerHTML = html;

  modal.hidden = false;
  document.body.classList.add("modal-open"); // scroll-lock

  function closeModal() {
    modal.hidden = true;
    document.body.classList.remove("modal-open");
  }

  // L8: same focus trap + Escape handling as the other modals
  trapModalFocus(modal, closeModal);

  // Close on overlay click (not on the box itself)
  modal.onclick = e => { if (e.target === modal) closeModal(); };

  document.getElementById("receipt-btn-close").onclick = closeModal;

  document.getElementById("receipt-btn-print").onclick = async () => {
    if (window.electronAPI?.printReceipt) {
      // Electron: hide modal so only #print-root is used by webContents.print()
      modal.hidden = true;
      const result = await window.electronAPI.printReceipt({ silent: false });
      modal.hidden = false;
      if (!result?.success) toast("Print failed: " + (result?.errorType || "unknown"), "error");
    } else {
      // Browser fallback: window.print() uses @media print which shows only #print-root
      window.print();
    }
  };
}

// ── Catalog ───────────────────────────────────────────────────────────────────
async function renderCatalog() {
  const body = document.getElementById("catalog-body");
  if (!body) return;
  const q = (document.getElementById("catalog-search")?.value || "").trim().toLowerCase();
  let products = await db.products.toArray();
  if (q) products = products.filter(p => `${p.sku} ${p.name} ${p.category}`.toLowerCase().includes(q));
  products.sort((a, b) => a.sku.localeCompare(b.sku));
  body.innerHTML = "";
  for (const p of products) {
    // L16: a zero sell price would make the ratio infinite — show a dash instead
    const margin = p.unitPrice > 0 && p.costPrice > 0 ? (((p.unitPrice - p.costPrice) / p.unitPrice) * 100).toFixed(1) + "%" : "—";
    const st = p.quantity <= 0 ? "out" : p.quantity <= p.reorderLevel ? "low" : "ok";
    const badge = `<span class="badge badge-${st}">${st === "out" ? "Out" : st === "low" ? "Low" : "OK"}</span>`;
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td class="col-photo">${productThumbHtml(p.image)}</td>
      <td>${esc(p.sku)}</td>
      <td>${esc(p.name)}</td>
      <td>${esc(p.category)}</td>
      <td class="num">${formatMoney(p.unitPrice, currency())}</td>
      <td class="num">${p.costPrice > 0 ? formatMoney(p.costPrice, currency()) : "—"}</td>
      <td class="num">${margin}</td>
      <td class="num stock-cell">${p.quantity} ${badge}</td>
      <td class="num">${p.reorderLevel}</td>
      <td class="col-actions">
        <div class="table-actions">
          <button class="btn-icon" data-edit="${p.id}" title="Edit">
            <svg class="icon"><use href="#ic-edit"/></svg>
          </button>
          <button class="btn-icon danger" data-del="${p.id}" title="Delete">
            <svg class="icon"><use href="#ic-trash"/></svg>
          </button>
        </div>
      </td>`;
    body.appendChild(tr);
  }
  body.querySelectorAll("[data-edit]").forEach(btn => btn.addEventListener("click", () => editProduct(btn.dataset.edit)));
  body.querySelectorAll("[data-del]").forEach(btn  => btn.addEventListener("click", () => deleteProduct(btn.dataset.del)));
}

async function editProduct(id) {
  const p = await db.products.get(id);
  if (!p) return;
  document.getElementById("product-edit-id").value  = p.id;
  document.getElementById("pf-sku").value            = p.sku;
  document.getElementById("pf-name").value           = p.name;
  document.getElementById("pf-category").value       = p.category;
  document.getElementById("pf-price").value          = String(p.unitPrice);
  document.getElementById("pf-cost").value           = String(p.costPrice || 0);
  document.getElementById("pf-qty").value            = String(p.quantity);
  document.getElementById("pf-reorder").value        = String(p.reorderLevel);
  document.getElementById("pf-barcode").value        = p.barcode || "";
  productFormImage = p.image || null;
  renderProductImagePreview(productFormImage);
  // BUG-7: set only the text node, preserving the SVG icon
  const submitBtn = document.getElementById("pf-submit");
  submitBtn.childNodes[submitBtn.childNodes.length - 1].textContent = " Update product";
  // Set supplier multi-select
  const sel = document.getElementById("pf-suppliers");
  if (sel && p.supplierIds) {
    for (const opt of sel.options) opt.selected = p.supplierIds.includes(opt.value);
  }
  showNav("products");
  // GAP-10/BUG-11: expand the form card if collapsed
  const body = document.getElementById("product-form-body");
  const header = document.getElementById("product-form-toggle");
  if (body?.classList.contains("collapsed")) {
    body.classList.remove("collapsed");
    header?.classList.remove("collapsed");
  }
  document.getElementById("product-form-card")?.scrollIntoView({ behavior: "smooth" });
}

function resetProductForm() {
  document.getElementById("product-edit-id").value = "";
  ["pf-sku","pf-name","pf-price","pf-cost","pf-qty","pf-barcode"].forEach(id => { document.getElementById(id).value = ""; });
  document.getElementById("pf-reorder").value = "5";
  // BUG-8: reset category to first option
  const cat = document.getElementById("pf-category");
  if (cat) cat.selectedIndex = 0;
  // BUG-7: restore submit button text without losing SVG icon
  const submitBtn = document.getElementById("pf-submit");
  if (submitBtn) submitBtn.childNodes[submitBtn.childNodes.length - 1].textContent = " Save product";
  const sel = document.getElementById("pf-suppliers");
  if (sel) for (const opt of sel.options) opt.selected = false;
  productFormImage = null;
  renderProductImagePreview(null);
}

async function deleteProduct(id) {
  if (!(await requireAdmin("Deleting a product"))) return;
  if (!await confirmModal("Delete this product? This cannot be undone.")) return;
  await db.products.delete(id);
  cart.delete(id);
  cartCache.delete(id);
  await Promise.all([renderCatalog(), renderPosProductList(""), renderCart(), renderStock()]);
}

// ── Stock alerts + adjustments ────────────────────────────────────────────────
async function renderStock() {
  const body = document.getElementById("stock-body");
  if (!body) return;
  const products = await db.products.toArray();
  const alerts   = products.filter(p => p.quantity <= p.reorderLevel).sort((a, b) => a.quantity - b.quantity);
  body.innerHTML = "";
  if (!alerts.length) {
    body.innerHTML = '<tr><td colspan="7" class="empty-state">No stock alerts.</td></tr>';
    return;
  }
  for (const p of alerts) {
    const badge = p.quantity <= 0 ? '<span class="badge badge-out">Out</span>' : '<span class="badge badge-low">Low</span>';
    const tr = document.createElement("tr");
    tr.innerHTML = `<td class="col-photo">${productThumbHtml(p.image)}</td><td>${esc(p.sku)}</td><td>${esc(p.name)}</td>
      <td class="num">${p.quantity}</td><td class="num">${p.reorderLevel}</td>
      <td>${badge}</td>
      <td class="col-actions">
        <button class="btn-icon" data-adj="${p.id}" title="Adjust stock">
          <svg class="icon"><use href="#ic-adjust"/></svg>
        </button>
      </td>`;
    body.appendChild(tr);
  }
  body.querySelectorAll("[data-adj]").forEach(btn => btn.addEventListener("click", () => openAdjForm(btn.dataset.adj)));
}

async function openAdjForm(productId) {
  const p = await db.products.get(productId);
  if (!p) return;
  document.getElementById("adj-product-id").value   = productId;
  document.getElementById("adj-product-name").textContent = `${p.name} — current qty: ${p.quantity}`;
  document.getElementById("adj-delta").value         = "";
  document.getElementById("adj-note").value          = "";
  document.getElementById("adj-card").hidden         = false;
  document.getElementById("adj-card").scrollIntoView({ behavior: "smooth" });
}

async function renderAdjHistory(page = 1) {
  const body = document.getElementById("adj-history-body");
  if (!body) return;
  if (page != null) paginationState.adj = page;
  const allAdjs = await db.adjustments.orderBy("createdAt").reverse().toArray();
  if (!allAdjs.length) {
    body.innerHTML = '<tr><td colspan="6" class="empty-state">No adjustments recorded.</td></tr>';
    renderPaginationControls(document.getElementById("adj-history-pagination"), { page: 1, totalPages: 1, total: 0 });
    return;
  }
  // Batch-load product names
  const productIds = [...new Set(allAdjs.map(a => a.productId))];
  const products   = await db.products.bulkGet(productIds);
  const nameMap    = Object.fromEntries(products.filter(Boolean).map(p => [p.id, p.name]));
  const reasonLabels = {
    count_correction: "Count correction", damage: "Damage / write-off",
    theft: "Theft / shrinkage", return_to_supplier: "Return to supplier", other: "Other",
  };
  const { items: adjs, ...pg } = paginate(allAdjs, paginationState.adj, 20);
  body.innerHTML = "";
  for (const a of adjs) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${new Date(a.createdAt).toLocaleString()}</td>
      <td>${esc(nameMap[a.productId] || a.productId)}</td>
      <td class="num">${a.oldQty}</td>
      <td class="num ${a.delta >= 0 ? "adj-pos" : "adj-neg"}">${a.delta >= 0 ? "+" : ""}${a.delta}</td>
      <td class="num">${a.newQty}</td>
      <td>${esc(reasonLabels[a.reason] || a.reason || "—")}${a.note ? ` — ${esc(a.note)}` : ""}</td>`;
    body.appendChild(tr);
  }
  renderPaginationControls(document.getElementById("adj-history-pagination"), pg, p => renderAdjHistory(p));
}

// ── Suppliers ─────────────────────────────────────────────────────────────────
async function renderSuppliers() {
  const body = document.getElementById("suppliers-body");
  if (!body) return;
  const suppliers = await db.suppliers.toArray();
  body.innerHTML = "";
  if (!suppliers.length) {
    body.innerHTML = '<tr><td colspan="4" class="empty-state">No suppliers yet.</td></tr>';
    return;
  }
  for (const s of suppliers) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${esc(s.name)}</td><td>${esc(s.phone||"—")}</td><td>${esc(s.notes||"—")}</td>
      <td class="col-actions">
        <button class="btn-icon danger" data-sid="${s.id}" title="Remove">
          <svg class="icon"><use href="#ic-trash"/></svg>
        </button>
      </td>`;
    body.appendChild(tr);
  }
  body.querySelectorAll("[data-sid]").forEach(btn => btn.addEventListener("click", async () => {
    if (!(await requireAdmin("Removing a supplier"))) return;
    await db.suppliers.delete(btn.dataset.sid);
    await Promise.all([renderSuppliers(), fillSupplierSelects()]);
  }));
}

// ── Expenses ──────────────────────────────────────────────────────────────────
async function renderExpenses() {
  const body = document.getElementById("expenses-body");
  if (!body) return;
  const expenses = await db.expenses.orderBy("date").reverse().toArray();
  body.innerHTML = "";
  if (!expenses.length) {
    body.innerHTML = '<tr><td colspan="5" class="empty-state">No expenses recorded.</td></tr>';
    return;
  }
  for (const e of expenses) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${esc(e.date)}</td><td>${esc(e.category)}</td><td>${esc(e.description||"—")}</td>
      <td class="num">${formatMoney(e.amount, currency())}</td>
      <td class="col-actions">
        <button class="btn-icon danger" data-eid="${e.id}" title="Remove">
          <svg class="icon"><use href="#ic-trash"/></svg>
        </button>
      </td>`;
    body.appendChild(tr);
  }
  body.querySelectorAll("[data-eid]").forEach(btn => btn.addEventListener("click", async () => {
    if (!(await requireAdmin("Removing an expense"))) return;
    await db.expenses.delete(btn.dataset.eid);
    await Promise.all([renderExpenses(), renderReports()]);
  }));
}


// ── Reports ───────────────────────────────────────────────────────────────────
// Snapshot of the last rendered report — used by the CSV export button.
let lastReportSales = [];
let lastReportRange  = { from: null, to: null };

function parseRange() {
  const fromEl = document.getElementById("rep-from");
  const toEl   = document.getElementById("rep-to");
  let from = fromEl?.value, to = toEl?.value;
  if (!from || !to) {
    // M1: local calendar dates — sales are keyed by local createdAtDate
    const end = new Date(), start = new Date();
    start.setDate(start.getDate() - 30);
    from = from || localDateISO(start);
    to   = to   || localDateISO(end);
    if (fromEl) fromEl.value = from;
    if (toEl)   toEl.value   = to;
  }
  return { from, to };
}

async function renderReports() {
  const { from, to } = parseRange();
  const sales = (await db.sales.where("createdAtDate").between(from, to, true, true).toArray())
    .filter(s => s.status !== "voided");
  lastReportSales = sales;
  lastReportRange  = { from, to };
  // Completed sales only for progress charts (exclude returns)
  const completed = sales.filter(s => s.status !== "return" && (s.status === "completed" || !s.status));

  const revenue    = sales.reduce((a, s) => a + s.total, 0);
  const allExp     = await db.expenses.where("date").between(from, to, true, true).toArray();
  const expenseSum = allExp.reduce((a, e) => a + e.amount, 0);

  // COGS from completed sales (positive qty lines)
  let cogs = 0;
  for (const s of completed) for (const l of s.lines) cogs += (l.costPrice || 0) * Math.max(0, l.qty);
  const chartRevenue = completed.reduce((a, s) => a + s.total, 0);
  const grossProfit = chartRevenue - cogs;
  const netProfit   = grossProfit - expenseSum;

  // Stats still use full non-voided set (includes returns as negative totals)
  let statsCogs = 0;
  for (const s of sales) for (const l of s.lines) statsCogs += (l.costPrice || 0) * l.qty;
  const statsGross = revenue - statsCogs;
  const statsNet   = statsGross - expenseSum;

  const stats = document.getElementById("rep-stats");
  if (stats) stats.innerHTML = `
    <div class="stat"><div class="val">${completed.length}</div><div class="lbl">Sales</div></div>
    <div class="stat"><div class="val">${formatMoney(revenue, currency())}</div><div class="lbl">Revenue</div></div>
    <div class="stat"><div class="val">${formatMoney(statsCogs, currency())}</div><div class="lbl">COGS</div></div>
    <div class="stat"><div class="val">${formatMoney(statsGross, currency())}</div><div class="lbl">Gross profit</div></div>
    <div class="stat"><div class="val">${formatMoney(expenseSum, currency())}</div><div class="lbl">Expenses</div></div>
    <div class="stat"><div class="val">${formatMoney(statsNet, currency())}</div><div class="lbl">Net profit</div></div>`;

  // ── Charts ────────────────────────────────────────────────────────────────
  const money = (v) => formatMoney(v, currency());

  // Daily revenue bars — fill every day in range
  const dayMap = new Map();
  {
    const [fy, fm, fd] = from.split("-").map(Number);
    const [ty, tm, td] = to.split("-").map(Number);
    const cur = new Date(fy, fm - 1, fd);
    const end = new Date(ty, tm - 1, td);
    while (cur <= end) {
      const key = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, "0")}-${String(cur.getDate()).padStart(2, "0")}`;
      dayMap.set(key, 0);
      cur.setDate(cur.getDate() + 1);
    }
  }
  for (const s of completed) {
    const key = s.createdAtDate || (s.createdAt || "").slice(0, 10);
    if (dayMap.has(key)) dayMap.set(key, dayMap.get(key) + s.total);
  }
  const dailyItems = [...dayMap.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, value]) => ({
    label: date,
    short: date.slice(5), // MM-DD
    value,
  }));
  renderBarChart(document.getElementById("chart-revenue"), dailyItems, { formatValue: money });

  // Profit mix donut
  const profitSlices = [
    { label: "COGS", value: Math.max(0, cogs), color: getComputedStyle(document.documentElement).getPropertyValue("--warning").trim() || "#f5a623" },
    { label: "Expenses", value: Math.max(0, expenseSum), color: getComputedStyle(document.documentElement).getPropertyValue("--danger").trim() || "#f25656" },
    { label: "Net profit", value: Math.max(0, netProfit), color: getComputedStyle(document.documentElement).getPropertyValue("--success").trim() || "#3dd68c" },
  ];
  // If net is negative, show COGS + Expenses against revenue instead
  const mixSlices = netProfit >= 0
    ? profitSlices
    : [
        { label: "Revenue", value: Math.max(0, chartRevenue), color: getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#4fa8ff" },
        { label: "COGS", value: Math.max(0, cogs), color: getComputedStyle(document.documentElement).getPropertyValue("--warning").trim() || "#f5a623" },
        { label: "Expenses", value: Math.max(0, expenseSum), color: getComputedStyle(document.documentElement).getPropertyValue("--danger").trim() || "#f25656" },
      ];
  renderDonutChart(document.getElementById("chart-profit"), mixSlices, {
    formatValue: money,
    centerLabel: money(netProfit),
    centerSub: "Net profit",
  });

  // Top products horizontal bars
  const map = new Map();
  for (const s of completed) {
    for (const l of s.lines) {
      if (l.qty <= 0) continue;
      const cur = map.get(l.productId) || { name: l.name, qty: 0, rev: 0, cogs: 0 };
      cur.qty  += l.qty;
      cur.rev  += l.lineTotal;
      cur.cogs += (l.costPrice || 0) * l.qty;
      map.set(l.productId, cur);
    }
  }
  const ranked = [...map.values()].sort((a, b) => b.rev - a.rev);
  renderHBarChart(
    document.getElementById("chart-top"),
    ranked.slice(0, 8).map(r => ({ label: r.name, value: r.rev })),
    { formatValue: money }
  );

  // Payment methods donut
  const payMap = new Map();
  for (const s of completed) {
    const m = (s.paymentMethod || "other").toLowerCase();
    payMap.set(m, (payMap.get(m) || 0) + s.total);
  }
  const payLabels = { cash: "Cash", card: "Card", mtn_momo: "MTN Mobile Money", airtel_money: "Airtel Money", mobile: "Mobile", other: "Other" };
  const paySlices = [...payMap.entries()]
    .map(([k, value]) => ({ label: payLabels[k] || k, value }))
    .sort((a, b) => b.value - a.value);
  renderDonutChart(document.getElementById("chart-payments"), paySlices, {
    formatValue: money,
    centerLabel: money(chartRevenue),
    centerSub: "Revenue",
  });

  // ── Tables ────────────────────────────────────────────────────────────────
  const salesBody = document.getElementById("rep-sales-body");
  if (salesBody) {
    salesBody.innerHTML = "";
    const slice = sales.slice(0, 50);
    if (!slice.length) {
      salesBody.innerHTML = '<tr><td colspan="5" class="empty-state">No sales in range.</td></tr>';
    } else {
      for (const s of slice) {
        const tr = document.createElement("tr");
        tr.className = "sale-row";
        tr.dataset.saleId = s.id;
        tr.title = "Click to view details";
        tr.innerHTML = `<td>${esc(s.invoiceNumber || s.id.slice(-8).toUpperCase())}</td>
          <td>${new Date(s.createdAt).toLocaleString()}</td>
          <td>${formatMoney(s.total, currency())}</td>
          <td>${esc(s.paymentMethod)}${s.status === "return" ? ' <span class="badge badge-low">Return</span>' : ""}</td>
          <td></td>`;
        tr.addEventListener("click", () => showSaleDetail(s.id));
        salesBody.appendChild(tr);
      }
      if (sales.length > 50) {
        const tr = document.createElement("tr");
        tr.innerHTML = `<td colspan="5" class="muted text-center-sm">
          Showing 50 of ${sales.length} — narrow date range</td>`;
        salesBody.appendChild(tr);
      }
    }
  }

  const topBody = document.getElementById("rep-top-body");
  if (topBody) {
    topBody.innerHTML = "";
    const topRows = ranked.slice(0, 15);
    if (!topRows.length) {
      topBody.innerHTML = '<tr><td colspan="5" class="empty-state">No data.</td></tr>';
    } else {
      for (const r of topRows) {
        const margin = r.rev > 0 ? (((r.rev - r.cogs) / r.rev) * 100).toFixed(1) + "%" : "—";
        const tr = document.createElement("tr");
        tr.innerHTML = `<td>${esc(r.name)}</td><td class="num">${r.qty}</td>
          <td class="num">${formatMoney(r.rev, currency())}</td>
          <td class="num">${formatMoney(r.cogs, currency())}</td>
          <td class="num">${margin}</td>`;
        topBody.appendChild(tr);
      }
    }
  }
}

// ── Reorder report by supplier (T-010 / P2-14) ───────────────────────────────
async function renderReorderReport() {
  const body = document.getElementById("reorder-body");
  if (!body) return;
  const products = await db.products.toArray();
  const low = products
    .filter(p => Number(p.quantity || 0) <= Number(p.reorderLevel || 0))
    .sort((a, b) => a.name.localeCompare(b.name));
  const suppliers = await db.suppliers.toArray();
  const supMap = Object.fromEntries(suppliers.map(s => [s.id, s.name]));

  body.innerHTML = "";
  if (!low.length) {
    body.innerHTML = '<tr><td colspan="5" class="empty-state">Nothing is at or below reorder level.</td></tr>';
    return;
  }

  // Group low-stock items by supplier (products with no supplier go last)
  const groups = new Map();
  for (const p of low) {
    const names = (p.supplierIds || []).map(id => supMap[id]).filter(Boolean);
    const key = names.length ? [...new Set(names)].join(", ") : "No supplier assigned";
    if (!groups.has(key)) groups.set(key, []);
    const suggest = Math.max(Number(p.reorderLevel || 0) * 2 - Number(p.quantity || 0), 1);
    groups.get(key).push({ p, suggest });
  }
  const keys = [...groups.keys()].sort((a, b) =>
    a === "No supplier assigned" ? 1 : b === "No supplier assigned" ? -1 : a.localeCompare(b));
  for (const key of keys) {
    const trh = document.createElement("tr");
    trh.className = "reorder-supplier-row";
    trh.innerHTML = `<td colspan="5">${esc(key)}</td>`;
    body.appendChild(trh);
    for (const { p, suggest } of groups.get(key)) {
      const tr = document.createElement("tr");
      tr.innerHTML = `<td>${esc(p.sku)}</td><td>${esc(p.name)}</td>
        <td class="num">${p.quantity}</td>
        <td class="num">${p.reorderLevel}</td>
        <td class="num"><strong>${suggest}</strong></td>`;
      body.appendChild(tr);
    }
  }
}

// ── CSV export / import (T-010 / P2-12 / P2-13) ──────────────────────────────
function csvEscape(v) {
  const s = String(v ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function parseCsvLine(line) {
  const out = [];
  let cur = "", inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else inQ = false;
      } else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out.map(s => s.trim());
}

async function exportSalesCsv() {
  const { from, to } = lastReportRange;
  const rows = [["Invoice", "DateTime", "Date", "Payment", "Subtotal", "Discount", "Tax", "Total", "Status", "Items"]];
  for (const s of lastReportSales) {
    rows.push([
      s.invoiceNumber || s.id,
      new Date(s.createdAt).toISOString(),
      s.createdAtDate || "",
      s.paymentMethod || "",
      Number(s.subtotal ?? 0).toFixed(2),
      Number(s.discount ?? 0).toFixed(2),
      Number(s.tax ?? 0).toFixed(2),
      Number(s.total ?? 0).toFixed(2),
      s.status || "completed",
      (s.lines || []).length,
    ]);
  }
  const csv = "\uFEFF" + rows.map(r => r.map(csvEscape).join(",")).join("\r\n");
  const name = `vast-pos-sales-${from || "start"}_to_${to || todayISODate()}.csv`;
  if (window.electronAPI?.showSaveDialog) {
    const filePath = await window.electronAPI.showSaveDialog({
      defaultPath: name, filters: [{ name: "CSV", extensions: ["csv"] }]
    });
    if (filePath && await window.electronAPI.saveFile(filePath, csv)) toast("CSV exported.", "success");
  } else {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = name; a.click(); URL.revokeObjectURL(a.href);
  }
}

async function importProductsCsv(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter(l => l.trim() !== "");
  if (lines.length < 2) throw new Error("The file has no data rows.");
  const header = parseCsvLine(lines[0]).map(h => h.toLowerCase());
  const col = (...names) => header.findIndex(h => names.includes(h));
  const iSku  = col("sku");
  const iName = col("name");
  const iCat  = col("category");
  const iSell = col("sellprice", "sell price", "price");
  const iCost = col("costprice", "cost price", "cost");
  const iQty  = col("qty", "quantity");
  const iReo  = col("reorderlevel", "reorder level", "reorder");
  const iBar  = col("barcode");
  if (iSku < 0 || iName < 0 || iSell < 0) throw new Error("Columns must include SKU, Name and SellPrice.");

  let added = 0, updated = 0, skipped = 0;
  const touchedIds = [];
  await db.transaction("rw", db.products, async () => {
    for (const raw of lines.slice(1)) {
      const cells = parseCsvLine(raw);
      const sku       = (cells[iSku]  || "").trim();
      const name      = (cells[iName] || "").trim();
      const unitPrice = Number(cells[iSell]);
      const costPrice = iCost >= 0 ? (Number(cells[iCost]) || 0) : 0;
      if (!sku || !name || !Number.isFinite(unitPrice) || unitPrice < 0 || costPrice < 0) { skipped++; continue; }
      const quantity     = Math.max(0, Math.floor(Number(cells[iQty]) || 0));
      const reorderLevel = Math.max(0, Math.floor(Number(cells[iReo]) || 0));
      const barcode      = iBar >= 0 ? (cells[iBar] || "").trim() : "";
      const category     = iCat >= 0 ? ((cells[iCat] || "").trim() || "General") : "General";

      const existing = await db.products.where("sku").equals(sku).first();
      if (existing) {
        await db.products.update(existing.id, { name, category, unitPrice, costPrice, quantity, reorderLevel, barcode });
        touchedIds.push(existing.id);
        updated++;
      } else {
        const newId = crypto.randomUUID();
        await db.products.add({ id: newId, sku, name, category, unitPrice, costPrice, quantity, reorderLevel, barcode, supplierIds: [] });
        touchedIds.push(newId);
        added++;
      }
    }
  });
  // H10: refreshed rows may be sitting in the cart with stale snapshots
  for (const id of touchedIds) await refreshCartProduct(id);
  return { added, updated, skipped };
}

// ── Stock In / Purchase Orders ────────────────────────────────────────────────

async function addPoLine() {
  const products = await db.products.toArray();
  const host = document.getElementById("po-lines");
  const row  = document.createElement("div");
  row.className = "po-line";
  row.innerHTML = `
    <div class="po-main">
      <label>Product</label>
      <select class="po-product">
        <option value="">— select —</option>
        ${products.map(p => `<option value="${esc(p.id)}">${esc(p.sku)} — ${esc(p.name)}</option>`).join("")}
      </select>
    </div>
    <div><label>Qty</label><input type="number" class="po-qty" min="1" step="1" value="1" /></div>
    <div><label>Cost price</label><input type="number" class="po-cost" min="0" step="0.01" value="0" /></div>
    <div class="po-remove">
      <button type="button" class="btn btn-danger po-remove-line">✕</button>
    </div>`;
  row.querySelector(".po-remove-line").addEventListener("click", () => row.remove());
  host.appendChild(row);
}

async function renderPoHistory(page = 1) {
  const body = document.getElementById("po-history-body");
  if (!body) return;
  if (page != null) paginationState.po = page;
  const allPos    = await db.purchaseOrders.orderBy("createdAt").reverse().toArray();
  const suppliers = await db.suppliers.toArray();
  const supMap    = Object.fromEntries(suppliers.map(s => [s.id, s.name]));
  body.innerHTML  = "";
  if (!allPos.length) {
    body.innerHTML = '<tr><td colspan="5" class="empty-state">No stock-ins yet.</td></tr>';
    renderPaginationControls(document.getElementById("po-history-pagination"), { page: 1, totalPages: 1, total: 0 });
    return;
  }
  const { items: pos, ...pg } = paginate(allPos, paginationState.po, 20);
  for (const po of pos) {
    const totalCost = (po.lines || []).reduce((a, l) => a + l.costPrice * l.qty, 0);
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${esc(po.date)}</td><td>${esc(po.ref||"—")}</td>
      <td>${esc(supMap[po.supplierId] || "—")}</td>
      <td class="num">${(po.lines||[]).length}</td>
      <td class="num">${formatMoney(totalCost, currency())}</td>`;
    body.appendChild(tr);
  }
  renderPaginationControls(document.getElementById("po-history-pagination"), pg, p => renderPoHistory(p));
}

// ── Returns ───────────────────────────────────────────────────────────────────
// H4: a sale line's returnable quantity = sold qty − already-returned qty.
function remainingOnLine(l) {
  return Math.max(0, (l.qty || 0) - (l.returnedQty || 0));
}

function fullyReturned(s) {
  return Array.isArray(s.lines) && s.lines.length > 0 &&
         s.lines.every(l => remainingOnLine(l) <= 0);
}

function isReturnableSale(s) {
  return s && s.status !== "voided" && s.status !== "return" && !fullyReturned(s);
}

async function findSalesForReturn(query) {
  const q = query.trim();
  if (!q) return [];

  let sales;

  // Exact calendar date → use createdAtDate index
  if (/^\d{4}-\d{2}-\d{2}$/.test(q)) {
    sales = await db.sales.where("createdAtDate").equals(q).toArray();
  } else {
    // Invoice lookup via invoiceNumber index (exact, then prefix)
    const upper = q.toUpperCase();
    sales = await db.sales.where("invoiceNumber").equals(upper).toArray();

    if (!sales.length) {
      sales = await db.sales.where("invoiceNumber").startsWithIgnoreCase(q).limit(20).toArray();
    }

    // Digits only → try INV-##### / INV- prefix
    if (!sales.length && /^\d+$/.test(q)) {
      const padded = `INV-${q.padStart(5, "0")}`;
      sales = await db.sales.where("invoiceNumber").equals(padded).toArray();
      if (!sales.length) {
        sales = await db.sales.where("invoiceNumber").startsWithIgnoreCase(`INV-${q}`).limit(20).toArray();
      }
    }
  }

  return sales
    .filter(isReturnableSale)
    .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
    .slice(0, 10);
}

async function renderRecentReturns(page = 1) {
  const body = document.getElementById("recent-returns-tbody");
  if (!body) return;
  if (page != null) paginationState.returns = page;

  let allReturns;
  try {
    allReturns = await db.sales.where("status").equals("return").toArray();
  } catch {
    // Fallback if status index not ready
    allReturns = (await db.sales.orderBy("createdAt").reverse().toArray())
      .filter(s => s.status === "return");
  }
  allReturns.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));

  body.innerHTML = "";
  if (!allReturns.length) {
    body.innerHTML = '<tr><td colspan="6" class="empty-state">No returns yet.</td></tr>';
    renderPaginationControls(document.getElementById("recent-returns-pagination"), { page: 1, totalPages: 1, total: 0 });
    return;
  }

  const { items: returns, ...pg } = paginate(allReturns, paginationState.returns, 20);

  // Resolve original invoice numbers for the current page only
  const origIds = [...new Set(returns.map(r => r.originalSaleId).filter(Boolean))];
  const originals = origIds.length ? await db.sales.bulkGet(origIds) : [];
  const origMap = Object.fromEntries(
    originals.filter(Boolean).map(s => [s.id, s.invoiceNumber || s.id.slice(-8)])
  );

  for (const r of returns) {
    const tr = document.createElement("tr");
    const itemCount = (r.lines || []).reduce((n, l) => n + Math.abs(l.qty || 0), 0);
    tr.innerHTML = `
      <td>${esc(r.invoiceNumber || "—")}</td>
      <td>${esc(origMap[r.originalSaleId] || "—")}</td>
      <td>${esc(new Date(r.createdAt).toLocaleString())}</td>
      <td class="num">${formatMoney(Math.abs(r.total || 0), currency())}</td>
      <td>${esc(r.reason || "—")}</td>
      <td>${itemCount}</td>`;
    body.appendChild(tr);
  }
  renderPaginationControls(document.getElementById("recent-returns-pagination"), pg, p => renderRecentReturns(p));
}

async function renderReturnResults(sales) {
  const host = document.getElementById("ret-results");
  if (!host) return;
  host.innerHTML = "";
  if (!sales.length) { host.innerHTML = '<p class="muted">No matching sales found.</p>'; return; }
  for (const s of sales) {
    const card = document.createElement("div");
    card.className = "card";
    card.style.marginBottom = "0.5rem";
    // H4: per-line quantity inputs capped at the remaining returnable amount
    const rows = s.lines.map((l, i) => {
      const rem = remainingOnLine(l);
      if (rem <= 0) {
        return `<tr><td></td><td>${esc(l.name)}</td><td class="muted">sold ${l.qty} · fully returned</td><td></td></tr>`;
      }
      return `<tr>
        <td><input type="number" class="ret-line-qty" data-idx="${i}" min="0" max="${rem}" step="1" value="${rem}"
             aria-label="Quantity to return for ${esc(l.name)}" /></td>
        <td>${esc(l.name)}</td>
        <td>sold ${l.qty} · returnable ${rem}</td>
        <td>${formatMoney(l.lineTotal, currency())}</td>
      </tr>`;
    }).join("");
    card.innerHTML = `
      <p class="detail-note"><strong>${esc(s.invoiceNumber || s.id.slice(-8))}</strong>
        · ${new Date(s.createdAt).toLocaleString()} · ${formatMoney(s.total, currency())}</p>
      <div class="table-wrap">
      <table class="data-table"><thead><tr><th>Return qty</th><th>Item</th><th>Sold</th><th>Line total</th></tr></thead>
        <tbody>${rows}</tbody></table>
      </div>
      <button class="btn btn-danger mt-half" data-sale-id="${s.id}">Process return</button>`;
    card.querySelector("[data-sale-id]").addEventListener("click", async () => {
      // Collect selections; processReturn re-validates against the live record.
      const selections = [...card.querySelectorAll(".ret-line-qty")]
        .map(inp => ({ index: Number(inp.dataset.idx), qty: Math.floor(Number(inp.value) || 0) }))
        .filter(sel => sel.qty > 0);
      if (!selections.length) { toast("Select at least one line to return.", "error"); return; }
      for (const sel of selections) {
        const line = s.lines[sel.index];
        if (sel.qty > remainingOnLine(line)) {
          toast(`Only ${remainingOnLine(line)} unit(s) of ${line.name} can be returned.`, "error");
          return;
        }
      }

      const rate = saleTaxRate(s);
      const { refundTotal } = computeReturnRefund(s.lines, selections, rate);
      const itemCount = selections.reduce((n, x) => n + x.qty, 0);
      if (!await confirmModal(`Process return of ${itemCount} item(s) for ${formatMoney(refundTotal, currency())} and restock them?`)) return;
      const refund = await processReturn(s, selections);
      if (refund === null) return;
      host.innerHTML = `<div class="card" style="padding:1rem">
        <p class="detail-ok">Return processed.</p>
        <p class="detail-amount">Refund: ${formatMoney(refund, currency())}</p>
        <p class="muted detail-muted">Restocked items are back in inventory. The original invoice now reflects the returned quantities.</p>
      </div>`;
      await renderRecentReturns();
    });
    host.appendChild(card);
  }
}

async function processReturn(sale, selections) {
  // M13: refund is always computed at the ORIGINAL sale's tax rate.
  const rate = saleTaxRate(sale);

  try {
    await db.transaction("rw", db.products, db.sales, db.settings, async () => {
      // H4: the authoritative returned-quantities live on the original record.
      const original = await db.sales.get(sale.id);
      if (!original || !Array.isArray(original.lines)) throw new Error("Original sale not found.");
      if (original.status === "voided") throw new Error("A voided sale cannot be returned.");

      for (const sel of selections) {
        const line = original.lines[sel.index];
        if (!line) throw new Error("Invalid return selection.");
        const remaining = remainingOnLine(line);
        if (sel.qty > remaining) {
          throw new Error(`Only ${remaining} unit(s) of ${line.name} remain returnable.`);
        }
      }

      const invoiceNumber = await allocateInvoiceNumberTx();

      // Record returned quantities on the ORIGINAL sale (the returns ledger)
      const updatedLines = original.lines.map((l, i) => {
        const hit = selections.find(x => x.index === i);
        return hit ? { ...l, returnedQty: (l.returnedQty || 0) + hit.qty } : l;
      });
      await db.sales.update(original.id, { lines: updatedLines });

      // Restock + create the negative return record
      const returnLines = [];
      for (const sel of selections) {
        const src = original.lines[sel.index];
        if (!src || !(sel.qty > 0)) continue;
        const unit = src.qty > 0 ? src.lineTotal / src.qty : 0;
        returnLines.push({ ...src, qty: -sel.qty, lineTotal: -unit * sel.qty });
        const p = await db.products.get(src.productId);
        if (p) await db.products.update(src.productId, { quantity: (Number(p.quantity) || 0) + sel.qty });
      }

      const refundSubtotal = returnLines.reduce((a, l) => a + (-l.lineTotal), 0);
      const refundWithTax = refundSubtotal * (1 + rate);
      const returnSale = {
        id: crypto.randomUUID(),
        invoiceNumber,
        createdAt: new Date().toISOString(),
        createdAtDate: todayISODate(),
        paymentMethod: original.paymentMethod,
        subtotal: -refundSubtotal,
        discount: 0, discountType: "none", discountValue: 0,
        tax: -(refundSubtotal * rate),
        taxRate: rate,
        total: -refundWithTax,
        lines: returnLines,
        status: "return",
        originalSaleId: original.id,
        reason: "Customer return",
      };
      await db.sales.add(returnSale);
      return refundWithTax;
    });
  } catch (err) {
    toast(err.message || "Could not process the return.", "error");
    return null;
  }

  // M14: a return changes today's revenue — refresh the sidebar stats too
  await Promise.all([renderStock(), renderCatalog(), renderReports(), renderRecentReturns(), renderStatusBar()]);
  const refund = computeReturnRefund(sale.lines, selections, rate).refundTotal;
  toast(`Return processed. Refund: ${formatMoney(refund, currency())}`, "success");
  return refund;
}



// ── Settings form ─────────────────────────────────────────────────────────────
async function renderAuthUsersSection() {
  const user = await getCurrentUser();
  const userEl = document.getElementById("auth-settings-user");
  const roleEl = document.getElementById("auth-settings-role");
  if (userEl) userEl.textContent = user?.username || await getAuthUsername();
  if (roleEl) roleEl.textContent = user?.role === "admin" ? "admin" : "staff";

  const adminSection = document.getElementById("auth-users-admin-section");
  const listHost = document.getElementById("auth-users-list");
  const isAdmin = await isCurrentUserAdmin();
  if (adminSection) adminSection.hidden = !isAdmin;
  // H2: persistent warning while the default credential is still active
  const defaultWarning = document.getElementById("auth-default-warning");
  if (defaultWarning) defaultWarning.hidden = !(await isDefaultPasswordActive());
  if (!isAdmin || !listHost) return;

  const users = await listUsers();
  const currentId = user?.id;
  if (!users.length) {
    listHost.innerHTML = `<p class="muted m-0">No users yet.</p>`;
    return;
  }

  listHost.innerHTML = users.map(u => `
    <div class="auth-user-row">
      <div class="auth-user-meta">
        <strong>${esc(u.username)}</strong>
        <span class="muted">${u.role === "admin" ? "Admin" : "Staff"}${u.id === currentId ? " · you" : ""}</span>
      </div>
      ${u.id === currentId ? "" : `
        <button type="button" class="btn-icon danger" data-del-user="${u.id}" title="Remove user">
          <svg class="icon"><use href="#ic-trash"/></svg>
        </button>
      `}
    </div>
  `).join("");

  listHost.querySelectorAll("[data-del-user]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const userId = btn.dataset.delUser;
      const target = users.find(u => u.id === userId);
      if (!target) return;
      if (!await confirmModal(`Remove user “${target.username}”? They will no longer be able to sign in.`)) return;
      try {
        await removeUser(userId);
        toast(`User “${target.username}” removed.`, "success");
        await renderAuthUsersSection();
      } catch (err) {
        toast(err.message || "Could not remove user.", "error");
      }
    });
  });
}

async function renderSettingsForm() {
  document.getElementById("st-name").value     = settings.shopName || "";
  document.getElementById("st-slogan").value   = settings.slogan ?? "Spare parts · sales & stock";
  document.getElementById("st-currency").value = settings.currency || "USD";
  document.getElementById("st-tax").value      = String(settings.taxRate ?? 0);
  document.getElementById("st-address").value  = settings.receiptAddress || "";
  document.getElementById("st-footer").value   = settings.receiptFooter  || "";
  await renderAuthUsersSection();
  await renderPaymentSettingsSection();
  renderLogo();
  renderProductCategoryList();
  renderExpenseCategoryList();
  await renderAutoBackupStatus();
}

// ── Payment integrations (MTN Mobile Money / Airtel Money) ───────────────────
async function renderPaymentSettingsSection() {
  const adminSection = document.getElementById("payments-admin-section");
  const staffNote = document.getElementById("payments-staff-note");
  const isAdmin = await isCurrentUserAdmin();
  if (adminSection) adminSection.hidden = !isAdmin;
  if (staffNote) staffNote.hidden = isAdmin;
  if (!isAdmin || !window.electronAPI?.getPaymentConfigStatus) return;

  const status = await window.electronAPI.getPaymentConfigStatus();
  const mtnStatus = document.getElementById("pay-mtn-status");
  const airtelStatus = document.getElementById("pay-airtel-status");
  if (mtnStatus) {
    mtnStatus.textContent = status.mtn ? "Configured" : "Not configured";
    mtnStatus.className = status.mtn ? "badge badge-ok" : "muted";
  }
  if (airtelStatus) {
    airtelStatus.textContent = status.airtel ? "Configured" : "Not configured";
    airtelStatus.className = status.airtel ? "badge badge-ok" : "muted";
  }
}

// ── Auto-backup (local folder via Electron) ───────────────────────────────────
async function renderAutoBackupStatus() {
  const pathEl = document.getElementById("autobackup-path");
  const statusEl = document.getElementById("autobackup-status");
  if (!pathEl) return;

  let folder = null;
  if (window.electronAPI?.getAutoBackupFolder) {
    try { folder = await window.electronAPI.getAutoBackupFolder(); } catch { folder = null; }
  }

  if (folder) {
    pathEl.textContent = folder;
  } else if (!window.electronAPI) {
    pathEl.textContent = "Desktop app required";
  } else {
    pathEl.textContent = "Not configured";
  }

  if (statusEl) {
    try {
      const last = JSON.parse(localStorage.getItem("vast_autobackup_last") || "null");
      if (last?.at) {
        const when = new Date(last.at).toLocaleString();
        statusEl.textContent = last.success
          ? `Last backup: ${when}${last.filePath ? ` · ${last.filePath}` : ""}`
          : `Last backup failed: ${last.error || "unknown"} (${when})`;
      } else {
        statusEl.textContent = folder ? "No backup run yet this device." : "";
      }
    } catch {
      statusEl.textContent = "";
    }
  }
}

async function runAutoBackup({ force = false } = {}) {
  if (!window.electronAPI?.autoSaveBackup || !window.electronAPI?.getAutoBackupFolder) {
    return null;
  }
  const folder = await window.electronAPI.getAutoBackupFolder();
  if (!folder) return { success: false, error: "No folder configured" };

  // One backup per calendar day unless forced
  if (!force) {
    try {
      const last = JSON.parse(localStorage.getItem("vast_autobackup_last") || "null");
      const today = todayISODate();
      if (last?.success && last?.day === today) return { success: true, skipped: true };
    } catch { /* continue */ }
  }

  try {
    const json = await exportJson();
    // Also keep a copy in browser localStorage (best-effort, may fail if too large)
    try {
      if (json.length < 4_000_000) localStorage.setItem("vast_pos_local_backup", json);
    } catch { /* quota exceeded — folder backup is the source of truth */ }

    const result = await window.electronAPI.autoSaveBackup(json);
    localStorage.setItem("vast_autobackup_last", JSON.stringify({
      at: new Date().toISOString(),
      day: todayISODate(),
      success: !!result?.success,
      filePath: result?.filePath || null,
      error: result?.error || null,
    }));
    await renderAutoBackupStatus();
    return result;
  } catch (err) {
    localStorage.setItem("vast_autobackup_last", JSON.stringify({
      at: new Date().toISOString(),
      day: todayISODate(),
      success: false,
      error: err.message || String(err),
    }));
    await renderAutoBackupStatus();
    return { success: false, error: err.message || String(err) };
  }
}

// ── Discount rules ────────────────────────────────────────────────────────────
async function fillProductSelectForRules() {
  const sel = document.getElementById("dr-product");
  if (!sel) return;
  const products = await db.products.toArray();
  sel.innerHTML = `<option value="">— any product —</option>` +
    products.map(p => `<option value="${esc(p.id)}">${esc(p.sku)} — ${esc(p.name)}</option>`).join("");
}

async function renderDiscountRules() {
  const body = document.getElementById("discount-rules-body");
  if (!body) return;
  const rules = await db.discountRules.toArray();
  body.innerHTML = "";
  if (!rules.length) {
    body.innerHTML = '<tr><td colspan="6" class="empty-state">No discount rules yet.</td></tr>';
    return;
  }
  const products = await db.products.toArray();
  const nameMap  = Object.fromEntries(products.map(p => [p.id, p.name]));
  for (const r of rules) {
    const scopeLabel = r.scope === "product"
      ? `Product: ${esc(nameMap[r.productId] || r.productId || "Any")}`
      : "Cart total";
    const condLabel = [
      r.minQty    ? `min qty ${r.minQty}`       : "",
      r.minAmount ? `min ${formatMoney(r.minAmount, currency())}` : "",
    ].filter(Boolean).join(", ") || "—";
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${esc(r.name)}</td>
      <td>${r.type === "pct" ? `${r.value}%` : formatMoney(r.value, currency())}</td>
      <td>${scopeLabel}</td>
      <td>${condLabel}</td>
      <td><span class="badge ${r.active ? "badge-ok" : "badge-out"}">${r.active ? "Active" : "Off"}</span></td>
      <td class="col-actions">
        <div class="table-actions">
          <button class="btn-icon" data-toggle-rule="${r.id}" title="${r.active ? "Disable" : "Enable"}">
            <svg class="icon"><use href="#ic-check"/></svg>
          </button>
          <button class="btn-icon danger" data-del-rule="${r.id}" title="Delete">
            <svg class="icon"><use href="#ic-trash"/></svg>
          </button>
        </div>
      </td>`;
    body.appendChild(tr);
  }
  body.querySelectorAll("[data-toggle-rule]").forEach(btn => btn.addEventListener("click", async () => {
    if (!(await requireAdmin("Managing discount rules"))) return;
    const rule = await db.discountRules.get(btn.dataset.toggleRule);
    if (rule) { await db.discountRules.update(rule.id, { active: rule.active ? 0 : 1 }); }
    await renderDiscountRules();
    await renderCart();
  }));
  body.querySelectorAll("[data-del-rule]").forEach(btn => btn.addEventListener("click", async () => {
    if (!(await requireAdmin("Managing discount rules"))) return;
    if (!await confirmModal("Delete this discount rule?")) return;
    await db.discountRules.delete(btn.dataset.delRule);
    await renderDiscountRules();
    await renderCart();
  }));
}

// ── Sale detail view + void sale (T-010 / P2-4 / P2-5) ───────────────────────
function saleStatusBadge(s) {
  const labels = { completed: "Completed", return: "Return", voided: "Voided" };
  const cls    = { completed: "badge-ok", return: "badge-low", voided: "badge-out" };
  const key = s.status || "completed";
  return `<span class="badge ${cls[key] || "badge-ok"}">${esc(labels[key] || key)}</span>`;
}

async function showSaleDetail(saleId) {
  const s = await db.sales.get(saleId);
  if (!s) return;

  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  const lineRows = (s.lines || []).map(l => `
      <tr>
        <td>${esc(l.name)}</td>
        <td class="num">${l.qty}</td>
        <td class="num">${formatMoney(l.unitPrice, currency())}</td>
        ${(l.returnedQty || 0) > 0 ? `<td class="num muted">${l.returnedQty} returned</td>` : "<td></td>"}
        <td class="num">${formatMoney(l.lineTotal, currency())}</td>
      </tr>`).join("");
  const voidedNote = s.status === "voided"
    ? `<p class="muted mt-half">Voided ${s.voidedAt ? new Date(s.voidedAt).toLocaleString() : ""}${s.voidReason ? ` — reason: ${esc(s.voidReason)}` : ""}</p>`
    : "";
  // A sale with any returned units must not be voided: those items were already
  // refunded to the customer and restocked — voiding would restock them again.
  const hasReturned = (s.lines || []).some(l => (l.returnedQty || 0) > 0);

  overlay.innerHTML = `
    <div class="modal-box wide" role="dialog" aria-modal="true" aria-label="Sale detail">
      <p class="sale-total">
        ${esc(s.invoiceNumber || s.id.slice(-8).toUpperCase())} ${saleStatusBadge(s)}
      </p>
      <p class="muted m-0">
        ${new Date(s.createdAt).toLocaleString()} · ${esc(s.paymentMethod)} payment</p>
      <div class="table-wrap sale-detail-wrap">
        <table class="data-table">
          <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Unit</th><th></th><th class="num">Total</th></tr></thead>
          <tbody>${lineRows}</tbody>
        </table>
      </div>
      <div class="totals">
        <div class="totals-row"><span>Subtotal</span><span>${formatMoney(s.subtotal, currency())}</span></div>
        ${s.discount > 0 ? `<div class="totals-row discount"><span>Discount</span><span>−${formatMoney(s.discount, currency())}</span></div>` : ""}
        ${s.tax > 0 ? `<div class="totals-row"><span>Tax</span><span>${formatMoney(s.tax, currency())}</span></div>` : ""}
        <div class="totals-row grand"><span>Total</span><span>${formatMoney(s.total, currency())}</span></div>
      </div>
      ${voidedNote}
      <div class="modal-actions sale-detail-actions">
        ${s.status === "completed" && !hasReturned ? `<button type="button" class="btn btn-danger" id="sale-detail-void">Void sale</button>` : ""}
        ${s.status === "completed" && hasReturned ? `<p class="muted m-0">This sale has returned items, so it can no longer be voided.</p>` : ""}
        <button type="button" class="btn btn-ghost" id="sale-detail-close">Close</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  document.body.classList.add("modal-open");
  const cleanup = () => { overlay.remove(); document.body.classList.remove("modal-open"); };
  trapModalFocus(overlay, cleanup);
  overlay.querySelector("#sale-detail-close").addEventListener("click", cleanup);
  overlay.addEventListener("click", e => { if (e.target === overlay) cleanup(); });
  overlay.querySelector("#sale-detail-void")?.addEventListener("click", async () => {
    if (!(await requireAdmin("Voiding a sale"))) return;
    const reason = await promptModal(`Reason for voiding ${s.invoiceNumber || "this sale"}?`, { placeholder: "e.g. cashier error, customer cancelled…" });
    if (!reason) return;
    if (!await confirmModal(`Void ${s.invoiceNumber || "this sale"}? Stock will be restored and the sale excluded from reports.`)) return;
    try {
      await voidSale(s.id, reason);
      cleanup();
    } catch (err) {
      toast(err.message || "Could not void the sale.", "error");
    }
  });
}

async function voidSale(saleId, reason) {
  await db.transaction("rw", db.products, db.sales, async () => {
    const s = await db.sales.get(saleId);
    if (!s) throw new Error("Sale not found.");
    if (s.status !== "completed") throw new Error("Only completed sales can be voided.");
    // Function-level guard: returned items were already refunded and restocked.
    if ((s.lines || []).some(l => (l.returnedQty || 0) > 0)) {
      throw new Error("A sale with returned items cannot be voided.");
    }
    for (const l of s.lines || []) {
      if (!(l.qty > 0)) continue;
      const p = await db.products.get(l.productId);
      if (p) await db.products.update(p.id, { quantity: (Number(p.quantity) || 0) + l.qty });
    }
    await db.sales.update(saleId, {
      status: "voided",
      voidedAt: new Date().toISOString(),
      voidReason: String(reason || "").slice(0, 200),
    });
  });
  toast("Sale voided. Stock restored.", "success");
  await Promise.all([renderReports(), renderStatusBar(), renderCatalog(), renderStock()]);
}

// ── Wire all events ───────────────────────────────────────────────────────────
function wireEvents() {
  wireAuthEvents();

  // Theme toggle
  const themeToggle = document.getElementById("theme-toggle");
  const applyTheme = (t) => {
    document.documentElement.setAttribute("data-theme", t);
    localStorage.setItem("vast_theme", t);
  };
  themeToggle?.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applyTheme(next);
  });

  // Navigation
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
      if (panelId === "stock") {
        await renderAdjHistory();
        await renderReorderReport();
      }
      if (panelId === "settings")  {
        await renderSettingsForm();
        await renderDiscountRules();
        await fillProductSelectForRules();
      }
    } catch (err) {
      console.error(err);
      toast("Failed to load panel: " + (err.message || err), "error");
    }
  });

  // POS search — debounced 150ms
  const posSearchEl = document.getElementById("pos-search");
  if (posSearchEl) {
    let posSearchTimer = null;
    posSearchEl.addEventListener("input", e => {
      clearTimeout(posSearchTimer);
      posSearchTimer = setTimeout(() => renderPosProductList(e.target.value), 150);
    });
  }

  // Cart discount re-render
  document.getElementById("cart-discount-type")?.addEventListener("change",  () => renderCart());
  document.getElementById("cart-discount-value")?.addEventListener("change", () => renderCart());
  document.getElementById("cart-discount-value")?.addEventListener("input",  () => renderCart());

  // Discount row toggle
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

  // Payment method buttons
  document.querySelectorAll(".payment-btn[data-method]").forEach(btn => {
    btn.addEventListener("click", () => {
      const method = btn.dataset.method;
      const hidden = document.getElementById("payment-method");
      if (hidden) hidden.value = method;
      document.querySelectorAll(".payment-btn[data-method]").forEach(b => {
        const on = b.dataset.method === method;
        b.classList.toggle("active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
    });
  });

  // Cart actions
  document.getElementById("btn-clear-cart")?.addEventListener("click", clearCart);
  document.getElementById("btn-checkout")?.addEventListener("click",   completeSale);

  // Product form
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

    // H9: reject negative prices at the form level (HTML min="0" alone is not
    // enough — values can arrive via console or programmatic fills).
    if (!sku || !name || !Number.isFinite(unitPrice)) { toast("Fill SKU, name, and valid price.", "error"); return; }
    if (unitPrice < 0 || costPrice < 0) { toast("Sell price and cost price cannot be negative.", "error"); return; }

    if (editId) {
      const taken = await db.products.where("sku").equals(sku).first();
      if (taken && taken.id !== editId) { toast("SKU already in use.", "error"); return; }
      await db.products.update(editId, { sku, name, category, unitPrice, costPrice, quantity, reorderLevel, supplierIds, barcode, image: productFormImage });
      // H10: a product sitting in the cart must not keep its stale snapshot
      await refreshCartProduct(editId);
      toast("Product updated.", "success");
    } else {
      const taken = await db.products.where("sku").equals(sku).first();
      if (taken) { toast("SKU already exists.", "error"); return; }
      const newId = crypto.randomUUID();
      await db.products.add({ id: newId, sku, name, category, unitPrice, costPrice, quantity, reorderLevel, supplierIds, barcode, image: productFormImage });
      await refreshCartProduct(newId);
      toast("Product saved.", "success");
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
    if (!file.type.startsWith("image/")) {
      toast("Please choose an image file.", "error");
      return;
    }
    if (file.size > PRODUCT_IMAGE_MAX_BYTES) {
      toast("Product photo must be under 256 KB.", "error");
      return;
    }
    try {
      productFormImage = await readFileAsDataURL(file);
      renderProductImagePreview(productFormImage);
    } catch (err) {
      toast("Could not load photo: " + (err.message || err), "error");
    }
  });
  document.getElementById("pf-image-remove")?.addEventListener("click", () => {
    productFormImage = null;
    renderProductImagePreview(null);
  });

  // Supplier form
  document.getElementById("supplier-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!(await requireAdmin("Managing suppliers"))) return;
    const name  = document.getElementById("sf-name").value.trim();
    const phone = document.getElementById("sf-phone").value.trim();
    const notes = document.getElementById("sf-notes").value.trim();
    if (!name) return;
    await db.suppliers.add({ id: crypto.randomUUID(), name, phone, notes });
    e.target.reset();
    await Promise.all([renderSuppliers(), fillSupplierSelects()]);
  });

  // Expense form
  document.getElementById("expense-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!(await requireAdmin("Recording expenses"))) return;
    const date        = document.getElementById("ef-date").value;
    const amount      = Number(document.getElementById("ef-amount").value);
    const category    = document.getElementById("ef-cat").value;
    const description = document.getElementById("ef-desc").value.trim();
    if (!date || !Number.isFinite(amount)) return;
    await db.expenses.add({ id: crypto.randomUUID(), date, amount, category, description });
    e.target.reset();
    document.getElementById("ef-date").value = todayISODate();
    await Promise.all([renderExpenses(), renderReports()]);
  });

  // Settings form
  document.getElementById("settings-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!(await requireAdmin("Changing shop settings"))) return;
    // H8: validate every field BEFORE writing anything — an out-of-range tax
    // rate must be rejected loudly, never silently coerced to 0.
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
    await setSetting("shopName", document.getElementById("st-name").value.trim() || "Vast POS");
    await setSetting("slogan", document.getElementById("st-slogan").value.trim());
    await setSetting("currency", currencyIn);
    await setSetting("taxRate", document.getElementById("st-tax").value === "" ? 0 : tr);
    await setSetting("receiptAddress", document.getElementById("st-address").value.trim());
    await setSetting("receiptFooter",  document.getElementById("st-footer").value.trim());
    await loadSettings();
    renderHeader();
    await Promise.all([renderCatalog(), renderCart(), renderReports()]);
    toast("Settings saved.", "success");
  });

  // Payment integrations — MTN Mobile Money
  document.getElementById("pay-mtn-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!(await requireAdmin("Configuring payment integrations"))) return;
    if (!window.electronAPI?.setPaymentConfig) {
      toast("Payment integrations require the desktop app.", "error");
      return;
    }
    await window.electronAPI.setPaymentConfig("mtn", {
      environment:     document.getElementById("pay-mtn-env").value,
      subscriptionKey: document.getElementById("pay-mtn-subkey").value.trim(),
      apiUser:         document.getElementById("pay-mtn-user").value.trim(),
      apiKey:          document.getElementById("pay-mtn-key").value.trim(),
    });
    e.target.reset();
    await renderPaymentSettingsSection();
    toast("MTN Mobile Money settings saved.", "success");
  });

  // Payment integrations — Airtel Money
  document.getElementById("pay-airtel-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!(await requireAdmin("Configuring payment integrations"))) return;
    if (!window.electronAPI?.setPaymentConfig) {
      toast("Payment integrations require the desktop app.", "error");
      return;
    }
    await window.electronAPI.setPaymentConfig("airtel", {
      environment:  document.getElementById("pay-airtel-env").value,
      clientId:     document.getElementById("pay-airtel-clientid").value.trim(),
      clientSecret: document.getElementById("pay-airtel-secret").value.trim(),
    });
    e.target.reset();
    await renderPaymentSettingsSection();
    toast("Airtel Money settings saved.", "success");
  });

  // Auto-backup
  document.getElementById("btn-autobackup-choose")?.addEventListener("click", async () => {
    if (!(await requireAdmin("Configuring auto-backup"))) return;
    if (!window.electronAPI?.setAutoBackupFolder) {
      toast("Auto-backup requires the desktop app.", "error");
      return;
    }
    const folder = await window.electronAPI.setAutoBackupFolder();
    if (!folder) return;
    await renderAutoBackupStatus();
    const result = await runAutoBackup({ force: true });
    if (result?.success) toast("Auto-backup folder set. Backup saved.", "success");
    else toast("Folder set, but backup failed: " + (result?.error || "unknown"), "error");
  });
  document.getElementById("btn-autobackup-clear")?.addEventListener("click", async () => {
    if (!(await requireAdmin("Configuring auto-backup"))) return;
    if (!window.electronAPI?.clearAutoBackupFolder) {
      toast("Auto-backup requires the desktop app.", "error");
      return;
    }
    await window.electronAPI.clearAutoBackupFolder();
    localStorage.removeItem("vast_autobackup_last");
    await renderAutoBackupStatus();
    toast("Auto-backup disabled.", "success");
  });
  document.getElementById("btn-autobackup-backup-now")?.addEventListener("click", async () => {
    if (!(await requireAdmin("Running a backup"))) return;
    const result = await runAutoBackup({ force: true });
    if (!result) {
      toast("Choose a backup folder first (desktop app).", "error");
      return;
    }
    if (result.success) toast("Backup saved to local folder.", "success");
    else toast("Backup failed: " + (result.error || "unknown"), "error");
  });

  // Product categories (Settings)
  document.getElementById("btn-cat-add")?.addEventListener("click", async () => {
    if (!(await requireAdmin("Managing product categories"))) return;
    const input = document.getElementById("cat-new-name");
    const added = await addProductCategory(input?.value);
    if (added && input) input.value = "";
    if (added) toast("Category added.", "success");
  });
  document.getElementById("cat-new-name")?.addEventListener("keydown", e => {
    if (e.key === "Enter") {
      e.preventDefault();
      document.getElementById("btn-cat-add")?.click();
    }
  });

  // Expense categories (Settings)
  document.getElementById("btn-exp-cat-add")?.addEventListener("click", async () => {
    if (!(await requireAdmin("Managing expense categories"))) return;
    const input = document.getElementById("exp-cat-new");
    const added = await addExpenseCategory(input?.value);
    if (added && input) input.value = "";
    if (added) toast("Expense category added.", "success");
  });
  document.getElementById("exp-cat-new")?.addEventListener("keydown", e => {
    if (e.key === "Enter") {
      e.preventDefault();
      document.getElementById("btn-exp-cat-add")?.click();
    }
  });

  // Inline expense category add (Expenses panel)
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

  // Logo upload / remove
  document.getElementById("logo-file-input")?.addEventListener("change", async e => {
    const file = e.target.files?.[0];
    if (!(await requireAdmin("Changing the business logo"))) { e.target.value = ""; return; }
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast("Please choose an image file.", "error");
      return;
    }
    if (file.size > LOGO_MAX_BYTES) {
      toast("Logo must be under 512 KB.", "error");
      return;
    }
    try {
      const dataUrl = await readFileAsDataURL(file);
      await setSetting("logo", dataUrl);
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
    await setSetting("logo", null);
    await loadSettings();
    renderLogo();
    toast("Logo removed.", "success");
  });

  // Demo data (M4) — explicit, admin-only sample seeding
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

  // Discount rule form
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
    await db.discountRules.add({
      id: crypto.randomUUID(), name, type, value, scope,
      productId: scope === "product" ? productId : null,
      minQty:    scope === "product" ? minQty : 0,
      minAmount: scope === "cart"    ? minAmount : 0,
      active: 1,
    });
    e.target.reset();
    await renderDiscountRules();
    await renderCart();
    toast("Discount rule added.", "success");
  });

  // Show/hide product fields based on scope
  document.getElementById("dr-scope")?.addEventListener("change", e => {
    const isProduct = e.target.value === "product";
    document.getElementById("dr-product-row").hidden  = !isProduct;
    document.getElementById("dr-minqty-row").hidden   = !isProduct;
    document.getElementById("dr-minamount-row").hidden = isProduct;
  });

  // Export
  document.getElementById("btn-export")?.addEventListener("click", async () => {
    if (!(await requireAdmin("Exporting a backup"))) return;
    const json = await exportJson();
    const name = `vast-pos-backup-${todayISODate()}.json`;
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

  // Import — M3: always ask whether to merge or replace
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

      const text    = await file.text();
      const results = await importJson(text, { mode });

      if (mode === "replace") {
        cart.clear();
        cartCache.clear();
        await persistCart();               // cart may reference deleted products
      }
      await loadSettings();
      await renderAll();
      toast(`Import complete (${mode}). ${results.imported} records imported, ${results.skipped} skipped.`, "success");
    } catch (err) {
      toast("Invalid backup file: " + err.message, "error");
    }
    e.target.value = "";
  });

  // Reports date range
  document.getElementById("rep-apply")?.addEventListener("click", renderReports);

  // Preset date range buttons
  document.getElementById("rep-presets")?.addEventListener("click", e => {
    const btn = e.target.closest("button[data-range]");
    if (!btn) return;
    const today = new Date();
    // M1: local calendar dates for the presets, matching createdAtDate keys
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

  // Stock adjustment form
  document.getElementById("adj-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    const productId = document.getElementById("adj-product-id").value;
    const delta     = Math.floor(Number(document.getElementById("adj-delta").value));
    const reason    = document.getElementById("adj-reason").value;
    const note      = document.getElementById("adj-note").value.trim();
    if (!productId || !delta) return;
    const p = await db.products.get(productId);
    if (!p) return;
    const newQty = p.quantity + delta;
    if (newQty < 0) { toast("Quantity cannot go below 0.", "error"); return; }
    await db.transaction("rw", db.products, db.adjustments, async () => {
      await db.products.update(productId, { quantity: newQty });
      await db.adjustments.add({
        id: crypto.randomUUID(), productId, delta,
        oldQty: p.quantity, newQty, reason, note,
        createdAt: new Date().toISOString(),
      });
    });
    document.getElementById("adj-card").hidden = true;
    await renderStock();
    await renderCatalog();
    await renderAdjHistory();
  });

  document.getElementById("adj-cancel")?.addEventListener("click", () => {
    document.getElementById("adj-card").hidden = true;
  });

  // Purchase order form
  document.getElementById("po-add-line")?.addEventListener("click", addPoLine);
  document.getElementById("po-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!(await requireAdmin("Receiving stock"))) return;
    const supplierId = document.getElementById("po-supplier").value;
    const date       = document.getElementById("po-date").value;
    const ref        = document.getElementById("po-ref").value.trim();

    // Read lines directly from DOM — no captured-index bug
    const lines = [...document.querySelectorAll("#po-lines .po-line")].map(row => ({
      productId: row.querySelector(".po-product").value,
      qty:       Number(row.querySelector(".po-qty").value) || 0,
      costPrice: Number(row.querySelector(".po-cost").value) || 0,
    })).filter(l => l.productId && l.qty > 0);

    if (!date || !lines.length) { toast("Add at least one product line.", "error"); return; }

    await db.transaction("rw", db.products, db.purchaseOrders, async () => {
      for (const l of lines) {
        const p = await db.products.get(l.productId);
        if (!p) continue;
        // Weighted average cost (shared with tests via logic.js)
        const newCost = weightedAverageCost(p.quantity, p.costPrice || 0, l.qty, l.costPrice);
        await db.products.update(l.productId, { quantity: p.quantity + l.qty, costPrice: newCost });
      }
      await db.purchaseOrders.add({
        id: crypto.randomUUID(), supplierId, date, ref, lines,
        createdAt: new Date().toISOString(), status: "received",
      });
    });

    document.getElementById("po-lines").innerHTML = "";
    e.target.reset();
    document.getElementById("po-date").value = todayISODate();
    // M17: steppers must cap against the new stock, not the cached snapshot
    for (const id of [...new Set(lines.map(l => l.productId))]) await refreshCartProduct(id);
    await Promise.all([renderPoHistory(), renderStock(), renderCatalog(), renderCart()]);
    toast("Stock received.", "success");
  });

  // Returns — Find button + as-you-type (debounced) + Enter
  const runReturnSearch = async (q) => {
    const host = document.getElementById("ret-results");
    if (!q.trim()) {
      if (host) host.innerHTML = "";
      return;
    }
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
    // Only act when POS panel is active
    const posActive = document.getElementById("panel-pos")?.classList.contains("active");

    if (e.key === "F2") {
      e.preventDefault();
      document.getElementById("pos-search")?.focus();
    }

    if (e.key === "F10" && posActive) {
      e.preventDefault();
      await completeSale();
    }

    // M2: never wipe a loaded cart on a stray Escape — ask first
    if (e.key === "Escape" && posActive && cart.size > 0) {
      e.preventDefault();
      if (await confirmModal("Clear the entire cart?")) clearCart();
    }

    // Enter on search = add top result to cart
    if (e.key === "Enter" && document.activeElement?.id === "pos-search") {
      e.preventDefault();
      const first = document.querySelector("#pos-product-list button:not(:disabled)");
      if (first) first.click();
    }
  });

  // Barcode scanner: rapid keystrokes ending in Enter while search is NOT focused
  // Buffer characters typed quickly (< 50ms gap) and treat as barcode scan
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
        // M5: indexed lookups — no full table scan on every scan
        const p = await db.products.where("sku").equals(code).first()
               || await db.products.where("barcode").equals(code).first();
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
    fillProductSelectForRules(),
    renderPosProductList(""),
    renderCart(),
    renderCatalog(),
    renderStock(),
    renderSuppliers(),
    renderExpenses(),
    renderReports(),
    renderSettingsForm(),
    renderDiscountRules(),
    renderStatusBar(),
  ]);
}

// ── Bootstrap ─────────────────────────────────────────────────────────────────
(async () => {
  await initDefaults();
  await loadSettings();
  await restoreCart();
  document.getElementById("ef-date").value  = todayISODate();
  document.getElementById("po-date").value  = todayISODate();
  parseRange();
  wireCollapsibles();
  wireEvents();
  wireKeyboard();
  await initAuthGate();
  if (isAuthSessionActive()) await renderAll();
  await renderStatusBar();
  // Silent daily backup to the configured local folder (desktop app)
  runAutoBackup({ force: false }).catch(() => {});
})();
