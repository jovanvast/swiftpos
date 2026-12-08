// js/panels/settings.js — Settings, auth users, categories, logo, backup, discount rules
import {
  getSuppliers, getProducts,
  getDiscountRules, updateDiscountRule, deleteDiscountRule,
  setSettingApi, exportBackupApi, formatMoney, todayISODate,
  getPaymentConfigStatus,
  getServerUrl, clearServerUrl,
} from "../api-client.js";
import {
  isCurrentUserAdmin, isDefaultPasswordActive, getCurrentUser,
  getAuthUsername, listUsers, removeUser,
} from "../auth.js";
import { requireAdmin } from "../auth-utils.js";
import {
  esc, toast, confirmModal, readFileAsDataURL as readFileAsDataURLBase,
} from "../ui-utils.js";
import {
  settings, loadSettings, currency,
  productCategories, expenseCategories,
} from "../state.js";

// Re-export readFileAsDataURL for logo/product image uploads
export const readFileAsDataURL = readFileAsDataURLBase;

// ── Cross-panel callbacks (set by init) ────────────────────────────────────────
let renderCatTabs, renderCart;

export function init(callbacks) {
  renderCatTabs = callbacks.renderCatTabs;
  renderCart = callbacks.renderCart;
}

// ── Header ─────────────────────────────────────────────────────────────────────
export function renderHeader() {
  const el = document.getElementById("shop-title");
  if (el) el.textContent = settings.shopName || "Swift POS";
  const sloganEl = document.getElementById("shop-slogan");
  if (sloganEl) {
    const slogan = (settings.slogan ?? "Sales & stock").trim();
    sloganEl.textContent = slogan;
    sloganEl.hidden = !slogan;
  }
}

// ── Category select fillers ────────────────────────────────────────────────────
export async function fillCategorySelects() {
  const cats = productCategories();
  const sel  = document.getElementById("pf-category");
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = cats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
  if (prev) sel.value = prev;
}

export async function fillExpenseCategorySelects(prefer) {
  const cats = expenseCategories();
  const sel  = document.getElementById("ef-cat");
  if (!sel) return;
  const prev = prefer ?? sel.value;
  sel.innerHTML = cats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
  if (prev && cats.includes(prev)) sel.value = prev;
}

export async function fillSupplierSelects() {
  const suppliers = await getSuppliers();
  for (const sel of document.querySelectorAll(".supplier-select")) {
    const prev = sel.value;
    sel.innerHTML = `<option value="">— none —</option>` +
      suppliers.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("");
    if (prev) sel.value = prev;
  }
}

// ── Managed category lists ─────────────────────────────────────────────────────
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
      <button type="button" class="btn btn-sm btn-danger" ${removeAttr}="${i}" title="Remove">
        <svg class="icon"><use href="#ic-trash"/></svg> Remove
      </button>
    </div>
  `).join("");
}

export function renderProductCategoryList() {
  renderManagedCategoryList("cat-list", productCategories(), "data-del-cat");
  document.getElementById("cat-list")?.querySelectorAll("[data-del-cat]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const idx = Number(btn.dataset.delCat);
      const cats = [...productCategories()];
      const name = cats[idx];
      if (!name) return;
      if (!await confirmModal(`Remove product category "${name}"?`)) return;
      cats.splice(idx, 1);
      await setSettingApi("categories", cats);
      await loadSettings();
      renderCatTabs();
      await fillCategorySelects();
      renderProductCategoryList();
      toast("Category removed.", "success");
    });
  });
}

export function renderExpenseCategoryList() {
  renderManagedCategoryList("exp-cat-list", expenseCategories(), "data-del-exp-cat");
  document.getElementById("exp-cat-list")?.querySelectorAll("[data-del-exp-cat]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const idx = Number(btn.dataset.delExpCat);
      const cats = [...expenseCategories()];
      const name = cats[idx];
      if (!name) return;
      if (!await confirmModal(`Remove expense category "${name}"?`)) return;
      cats.splice(idx, 1);
      await setSettingApi("expenseCategories", cats);
      await loadSettings();
      await fillExpenseCategorySelects();
      renderExpenseCategoryList();
      toast("Expense category removed.", "success");
    });
  });
}

export async function addProductCategory(name) {
  const trimmed = String(name || "").trim();
  if (!trimmed) { toast("Enter a category name.", "error"); return null; }
  const cats = [...productCategories()];
  if (cats.some(c => c.toLowerCase() === trimmed.toLowerCase())) {
    toast("That category already exists.", "error");
    return null;
  }
  cats.push(trimmed);
  await setSettingApi("categories", cats);
  await loadSettings();
  renderCatTabs();
  await fillCategorySelects();
  renderProductCategoryList();
  return trimmed;
}

export async function addExpenseCategory(name) {
  const trimmed = String(name || "").trim();
  if (!trimmed) { toast("Enter a category name.", "error"); return null; }
  const cats = [...expenseCategories()];
  if (cats.some(c => c.toLowerCase() === trimmed.toLowerCase())) {
    toast("That category already exists.", "error");
    return null;
  }
  cats.push(trimmed);
  await setSettingApi("expenseCategories", cats);
  await loadSettings();
  await fillExpenseCategorySelects(trimmed);
  renderExpenseCategoryList();
  return trimmed;
}

// ── Logo ───────────────────────────────────────────────────────────────────────
export function applyLogoToUI(dataUrl) {
  const src = typeof dataUrl === "string" && dataUrl.startsWith("data:image/") ? dataUrl : null;
  const preview = document.getElementById("logo-preview");
  const sidebar = document.getElementById("sidebar-logo");
  if (preview) {
    preview.innerHTML = src
      ? `<img src="${src}" alt="Business logo" />`
      : `<span class="logo-placeholder">No logo uploaded</span>`;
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
}

export function renderLogo() {
  applyLogoToUI(settings.logo || "");
}

// ── Auth users section ─────────────────────────────────────────────────────────
export async function renderAuthUsersSection() {
  const user = await getCurrentUser();
  const userEl = document.getElementById("auth-settings-user");
  const roleEl = document.getElementById("auth-settings-role");
  if (userEl) userEl.textContent = user?.username || await getAuthUsername();
  if (roleEl) roleEl.textContent = user?.role === "developer" ? "developer" : user?.role === "admin" ? "admin" : "staff";

  const adminSection = document.getElementById("auth-users-admin-section");
  const listHost = document.getElementById("auth-users-list");
  const isAdmin = await isCurrentUserAdmin();
  if (adminSection) adminSection.hidden = !isAdmin;
  const defaultWarning = document.getElementById("auth-default-warning");
  if (defaultWarning) defaultWarning.hidden = !(await isDefaultPasswordActive());
  if (!isAdmin || !listHost) return;

  renderServerConnectionInfo();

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
        <span class="muted">${u.role === "developer" ? "Developer" : u.role === "admin" ? "Admin" : "Staff"}${u.id === currentId ? " · you" : ""}</span>
      </div>
      ${u.id === currentId ? "" : `
        <button type="button" class="btn btn-sm btn-danger" data-del-user="${u.id}" title="Remove user">
          <svg class="icon"><use href="#ic-trash"/></svg> Remove
        </button>
      `}
    </div>
  `).join("");

  listHost.querySelectorAll("[data-del-user]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const userId = btn.dataset.delUser;
      const target = users.find(u => u.id === userId);
      if (!target) return;
      if (!await confirmModal(`Remove user "${target.username}"? They will no longer be able to sign in.`)) return;
      try {
        await removeUser(userId);
        toast(`User "${target.username}" removed.`, "success");
        await renderAuthUsersSection();
      } catch (err) {
        toast(err.message || "Could not remove user.", "error");
      }
    });
  });
}

// ── Server connection (admin-only) ────────────────────────────────────────────
export function renderServerConnectionInfo() {
  const el = document.getElementById("server-conn-url");
  if (el) el.textContent = getServerUrl() || "—";
}

/** Clears the stored server URL and reloads so the connect screen reappears. */
export function changeServerConnection() {
  clearServerUrl();
  location.reload();
}

// ── Settings form ──────────────────────────────────────────────────────────────
export async function renderSettingsForm() {
  document.getElementById("st-name").value     = settings.shopName || "";
  document.getElementById("st-slogan").value   = settings.slogan ?? "Sales & stock";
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
export async function renderPaymentSettingsSection() {
  const adminSection = document.getElementById("payments-admin-section");
  const staffNote = document.getElementById("payments-staff-note");
  const isAdmin = await isCurrentUserAdmin();
  if (adminSection) adminSection.hidden = !isAdmin;
  if (staffNote) staffNote.hidden = isAdmin;
  if (!isAdmin) return;

  const status = await getPaymentConfigStatus();
  const mtnStatus = document.getElementById("pay-mtn-status");
  const airtelStatus = document.getElementById("pay-airtel-status");
  const mtnEnv = document.getElementById("pay-mtn-env");
  const airtelEnv = document.getElementById("pay-airtel-env");
  if (mtnStatus) {
    mtnStatus.textContent = status.mtn ? "Configured" : "Not configured";
    mtnStatus.className = status.mtn ? "badge badge-ok" : "muted";
  }
  if (airtelStatus) {
    airtelStatus.textContent = status.airtel ? "Configured" : "Not configured";
    airtelStatus.className = status.airtel ? "badge badge-ok" : "muted";
  }
  // Restore the saved environment so a reset()/re-render never silently
  // reverts a "production" integration back to the select's default option.
  if (mtnEnv) mtnEnv.value = status.mtnEnvironment || "sandbox";
  if (airtelEnv) airtelEnv.value = status.airtelEnvironment || "sandbox";
}

// ── Auto-backup ────────────────────────────────────────────────────────────────
export async function renderAutoBackupStatus() {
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

export async function runAutoBackup({ force = false } = {}) {
  if (!window.electronAPI?.autoSaveBackup || !window.electronAPI?.getAutoBackupFolder) {
    return null;
  }
  const folder = await window.electronAPI.getAutoBackupFolder();
  if (!folder) return { success: false, error: "No folder configured" };

  if (!force) {
    try {
      const last = JSON.parse(localStorage.getItem("vast_autobackup_last") || "null");
      const today = todayISODate();
      if (last?.success && last?.day === today) return { success: true, skipped: true };
    } catch { /* continue */ }
  }

  try {
    const json = JSON.stringify(await exportBackupApi());
    try {
      if (json.length < 4_000_000) localStorage.setItem("swift_pos_local_backup", json);
    } catch { /* quota exceeded */ }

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

// ── Discount rules ─────────────────────────────────────────────────────────────
export async function fillProductSelectForRules() {
  const sel = document.getElementById("dr-product");
  if (!sel) return;
  const products = await getProducts();
  sel.innerHTML = `<option value="">— any product —</option>` +
    products.map(p => `<option value="${esc(p.id)}">${esc(p.sku)} — ${esc(p.name)}</option>`).join("");
}

export async function renderDiscountRules() {
  const body = document.getElementById("discount-rules-body");
  if (!body) return;
  const rules = await getDiscountRules();
  body.innerHTML = "";
  if (!rules.length) {
    body.innerHTML = '<tr><td colspan="6" class="empty-state">No discount rules yet.</td></tr>';
    return;
  }
  const products = await getProducts();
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
          <button class="btn btn-sm" data-toggle-rule="${r.id}" title="${r.active ? "Disable" : "Enable"}">
            <svg class="icon"><use href="#ic-check"/></svg> ${r.active ? "Disable" : "Enable"}
          </button>
          <button class="btn btn-sm btn-danger" data-del-rule="${r.id}" title="Delete">
            <svg class="icon"><use href="#ic-trash"/></svg> Delete
          </button>
        </div>
      </td>`;
    body.appendChild(tr);
  }

  body.querySelectorAll("[data-toggle-rule]").forEach(btn => btn.addEventListener("click", async () => {
    if (!(await requireAdmin("Managing discount rules"))) return;
    const rule = rules.find(r => r.id === btn.dataset.toggleRule);
    if (rule) { await updateDiscountRule(rule.id, { active: rule.active ? 0 : 1 }); }
    await renderDiscountRules();
    await renderCart();
  }));
  body.querySelectorAll("[data-del-rule]").forEach(btn => btn.addEventListener("click", async () => {
    if (!(await requireAdmin("Managing discount rules"))) return;
    if (!await confirmModal("Delete this discount rule?")) return;
    await deleteDiscountRule(btn.dataset.delRule);
    await renderDiscountRules();
    await renderCart();
  }));
}
