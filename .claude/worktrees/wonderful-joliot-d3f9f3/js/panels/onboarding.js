// js/panels/onboarding.js — 5-step first-run wizard
import { setSettingApi, createProduct } from "../api-client.js";
import { setupAuth } from "../auth.js";

// Seeds the same 5 sample products the old Dexie-based seedDemoProducts did,
// via the server API instead of a local bulk write.
async function seedDemoProducts() {
  const samples = [
    { sku: "FIL-OIL-01", name: "Engine oil filter (universal)", category: "Filters & fluids",       unitPrice: 8.99,  costPrice: 4.50,  quantity: 48, reorderLevel: 12 },
    { sku: "BRK-PAD-F",  name: "Front brake pads (set)",        category: "Brakes & suspension",    unitPrice: 42.5,  costPrice: 22.00, quantity: 10, reorderLevel: 4 },
    { sku: "DRV-BELT-A", name: "Alternator / serpentine belt",  category: "Engine & drivetrain",    unitPrice: 24.0,  costPrice: 11.00, quantity: 18, reorderLevel: 6 },
    { sku: "ELG-SPK-4",  name: "Spark plugs (set of 4)",        category: "Engine & drivetrain",    unitPrice: 28.75, costPrice: 14.00, quantity: 15, reorderLevel: 5 },
    { sku: "BAT-12V-60", name: "12V battery 60Ah",              category: "Electrical & batteries", unitPrice: 119.0, costPrice: 72.00, quantity: 4,  reorderLevel: 2 },
  ];
  for (const s of samples) await createProduct(s);
  return samples.length;
}

const TOTAL = 5;
let step = 1;
let onCompleteCb = null;
// Steps 2-3 collect settings before the account exists (step 4), and every
// /settings server route requires a session token — so we hold these in
// memory and only persist them in finish(), once setupAuth() has one.
let collected = {};

export function initOnboarding(callbacks) {
  onCompleteCb = callbacks.onComplete;
  step = 1;
  collected = {};
  render();
  bindNav();
  document.getElementById("onboarding-wizard").hidden = false;
}

function hide() {
  document.getElementById("onboarding-wizard").hidden = true;
}

// ── Render ───────────────────────────────────────────────────────────────────
function render() {
  document.querySelectorAll(".ob-step").forEach(el => {
    el.classList.toggle("active", +el.dataset.step === step);
  });
  const pct = ((step - 1) / (TOTAL - 1)) * 100;
  const bar = document.querySelector(".ob-progress-fill");
  if (bar) bar.style.width = pct + "%";
  document.querySelectorAll(".ob-dot").forEach((d, i) => {
    d.classList.toggle("done", i < step - 1);
    d.classList.toggle("current", i === step - 1);
  });
  if (step === 2) {
    const shopEl = document.getElementById("ob-shop-name");
    if (shopEl && !shopEl.dataset.touched) shopEl.value = "My Shop";
  }
}

// ── Navigation ───────────────────────────────────────────────────────────────
function bindNav() {
  document.getElementById("onboarding-wizard").addEventListener("click", async e => {
    const btn = e.target.closest("[data-ob]");
    if (!btn) return;
    const action = btn.dataset.ob;
    if (action === "next" && validate()) { await save(); step++; render(); }
    else if (action === "prev") { step--; render(); }
    else if (action === "finish" && validate()) { await save(); await finish(); }
  });

  ["ob-shop-name", "ob-currency"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("input", () => { el.dataset.touched = "1"; });
  });
}

// ── Validation ───────────────────────────────────────────────────────────────
function validate() {
  clearErrors();
  switch (step) {
    case 2: {
      const name = val("ob-shop-name");
      if (!name) return err("ob-shop-name", "Shop name is required");
      if (name.length > 100) return err("ob-shop-name", "Max 100 characters");
      return true;
    }
    case 3: {
      const cur = val("ob-currency").toUpperCase();
      if (!/^[A-Z]{3}$/.test(cur)) return err("ob-currency", "Enter a 3-letter code (e.g. USD)");
      const tax = parseFloat(val("ob-tax-rate"));
      if (isNaN(tax) || tax < 0 || tax > 1) return err("ob-tax-rate", "Tax rate must be 0 \u2013 1 (e.g. 0.15 for 15%)");
      return true;
    }
    case 4: {
      const u = val("ob-username");
      const p = val("ob-password");
      const c = val("ob-confirm");
      if (!u || u.length < 3) return err("ob-username", "Username must be at least 3 characters");
      if (!p || p.length < 8) return err("ob-password", "Password must be at least 8 characters");
      if (p !== c) return err("ob-confirm", "Passwords do not match");
      return true;
    }
    default: return true;
  }
}

// ── Collect step data (no session exists yet, so this stays in memory) ──────
function save() {
  switch (step) {
    case 2:
      collected.shopName = val("ob-shop-name").trim();
      collected.slogan = val("ob-slogan").trim();
      collected.receiptAddress = val("ob-address").trim();
      break;
    case 3:
      collected.currency = val("ob-currency").trim().toUpperCase();
      collected.taxRate = parseFloat(val("ob-tax-rate")) || 0;
      break;
  }
}

// ── Finish ───────────────────────────────────────────────────────────────────
async function finish() {
  const username = val("ob-username").trim();
  const password = val("ob-password");
  try {
    await setupAuth(username, password);
  } catch (e) {
    // An account already exists (e.g. left behind by the dev-login bypass, or a
    // prior run that created the account but never got here to record onboarding
    // as done). There's nothing left to set up — stop treating this as first-run
    // so the app falls through to the normal sign-in screen instead of getting
    // stuck re-showing this wizard forever.
    if (String(e.message || "").includes("Login already exists")) {
      hide();
      if (onCompleteCb) onCompleteCb();
      return;
    }
    throw e;
  }
  // Only now do we have a session token, so only now can /settings calls succeed.
  await setSettingApi("shopName", collected.shopName || "");
  await setSettingApi("slogan", collected.slogan || "");
  await setSettingApi("receiptAddress", collected.receiptAddress || "");
  await setSettingApi("currency", collected.currency || "");
  await setSettingApi("taxRate", collected.taxRate || 0);
  const loadDemo = document.getElementById("ob-demo")?.checked;
  if (loadDemo) await seedDemoProducts();
  hide();
  if (onCompleteCb) onCompleteCb();
}

// ── Helpers ──────────────────────────────────────────────────────────────────
function val(id) { return (document.getElementById(id)?.value || "").trim(); }
function clearErrors() { document.querySelectorAll(".ob-error").forEach(e => { e.textContent = ""; e.hidden = true; }); }
function err(id, msg) {
  const el = document.getElementById(id);
  const errEl = el?.closest(".ob-field")?.querySelector(".ob-error");
  if (errEl) { errEl.textContent = msg; errEl.hidden = false; }
  if (el) el.focus();
  return false;
}
