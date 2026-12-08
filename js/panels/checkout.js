// js/panels/checkout.js — POS product grid, cart, checkout, receipt, CSV, status bar
import {
  getProducts, getProduct, getProductBySku,
  createProduct, updateProduct,
  getSales, getDiscountRules, completeSaleApi,
  requestToPayApi, checkPaymentStatusApi,
  getActiveCashShift, openCashShiftApi, closeCashShiftApi, recordCashMovementApi,
  formatMoney, todayISODate,
} from "../api-client.js";
import {
  clampLineQtyToStock, normalizeUgandaPhone,
} from "../logic.js";
import {
  esc, toast, trapModalFocus, confirmModal, choiceModal, promptModal,
  productThumbHtml, safeProductImageSrc,
  csvEscape, parseCsvLine,
} from "../ui-utils.js";
import {
  cart, cartCache, getPosCategoryFilter, setPosCategoryFilter,
  settings, persistCart, currency, taxRate,
  productCategories, getLastReportRange, getLastReportSales,
} from "../state.js";
import { isConnected as wsIsConnected } from "../ws-client.js";

// ── Cross-panel callbacks (set by init) ────────────────────────────────────────
let renderStock, renderCatalog, renderStatusBar;
let activeCashShift = null;
let cashDrawerBusy = false;

export function init(callbacks) {
  renderStock = callbacks.renderStock;
  renderCatalog = callbacks.renderCatalog;
  renderStatusBar = callbacks.renderStatusBar;
  document.getElementById("btn-cash-shift")?.addEventListener("click", openCashShift);
  document.getElementById("btn-cash-movement")?.addEventListener("click", recordCashMovement);
  document.getElementById("btn-cash-close")?.addEventListener("click", closeCashShift);
}

// ── Sidebar status bar ─────────────────────────────────────────────────────────
export async function renderStatusBarLocal() {
  const today = todayISODate();
  const todaySales = await getSales({ createdAtDate: today });
  // Revenue nets returns out naturally (a return row carries a negative total),
  // but a return is not a new transaction — count only actual completed sales,
  // same "completed" definition reports.js and the server's /reports/summary use.
  const revenue    = todaySales.filter(s => s.status !== "voided").reduce((a, s) => a + s.total, 0);
  const count      = todaySales.filter(s => s.status === "completed" || !s.status).length;
  const elS = document.getElementById("status-sales");
  const elR = document.getElementById("status-revenue");
  if (elS) elS.textContent = `${count} sale${count !== 1 ? "s" : ""}`;
  if (elR) elR.textContent = formatMoney(revenue, currency());
}

export async function renderCashDrawer() {
  const state = document.getElementById("cash-drawer-state");
  const detail = document.getElementById("cash-drawer-detail");
  const openButton = document.getElementById("btn-cash-shift");
  const movementButton = document.getElementById("btn-cash-movement");
  const closeButton = document.getElementById("btn-cash-close");
  if (!state || !detail) return;

  state.textContent = "Checking…";
  detail.textContent = "Checking register status";
  if (openButton) openButton.disabled = true;
  if (movementButton) movementButton.disabled = true;
  if (closeButton) closeButton.disabled = true;
  try {
    activeCashShift = await getActiveCashShift();
  } catch (err) {
    activeCashShift = null;
    state.textContent = "Unavailable";
    detail.textContent = err.message || "Could not load register status.";
    if (openButton) { openButton.hidden = true; openButton.disabled = true; }
    if (movementButton) movementButton.hidden = true;
    if (closeButton) closeButton.hidden = true;
    return;
  }

  if (activeCashShift) {
    state.textContent = `Open · ${formatMoney(activeCashShift.expectedCash, currency())} expected`;
    detail.textContent = `Opened by ${activeCashShift.openedBy}`;
    if (openButton) openButton.hidden = true;
    if (movementButton) {
      movementButton.hidden = !activeCashShift.canManage;
      movementButton.disabled = false;
    }
    if (closeButton) {
      closeButton.hidden = !activeCashShift.canManage;
      closeButton.disabled = false;
    }
    if (!activeCashShift.canManage) {
      detail.textContent += " · another user must close this shift";
    }
  } else {
    state.textContent = "Closed";
    detail.textContent = "Open a shift before recording cash sales";
    if (openButton) { openButton.hidden = false; openButton.disabled = false; }
    if (movementButton) movementButton.hidden = true;
    if (closeButton) closeButton.hidden = true;
  }
}

async function openCashShift() {
  const raw = await promptModal("Opening float in the cash drawer", { placeholder: "0" });
  if (raw === null) return;
  const openingFloat = Number(raw);
  if (!raw.trim() || !Number.isFinite(openingFloat) || openingFloat < 0) {
    toast("Enter a valid opening amount of zero or more.", "error");
    return;
  }
  await runCashDrawerAction(async () => {
    await openCashShiftApi(openingFloat);
    toast("Cash shift opened.", "success");
  });
}

async function recordCashMovement() {
  if (!activeCashShift?.canManage) return;
  const direction = await choiceModal("Choose a cash drawer movement.", [
    { value: "in", label: "Cash in", className: "btn-primary" },
    { value: "out", label: "Cash out", className: "btn-danger" },
  ]);
  if (!direction) return;
  const rawAmount = await promptModal("Amount", { placeholder: "0" });
  if (rawAmount === null) return;
  const amount = Number(rawAmount);
  if (!rawAmount.trim() || !Number.isFinite(amount) || amount <= 0) {
    toast("Enter an amount greater than zero.", "error");
    return;
  }
  const note = await promptModal("Reason for this cash movement", { maxlength: 200 });
  if (note === null) return;
  if (!note) {
    toast("Enter a reason for this cash movement.", "error");
    return;
  }
  await runCashDrawerAction(async () => {
    await recordCashMovementApi(activeCashShift.id, { direction, amount, note });
    toast("Cash movement recorded.", "success");
  });
}

async function closeCashShift() {
  if (!activeCashShift?.canManage) return;
  const raw = await promptModal("Count the cash currently in the drawer", { placeholder: "0" });
  if (raw === null) return;
  const countedCash = Number(raw);
  if (!raw.trim() || !Number.isFinite(countedCash) || countedCash < 0) {
    toast("Enter a valid counted amount of zero or more.", "error");
    return;
  }
  await runCashDrawerAction(async () => {
    const closed = await closeCashShiftApi(activeCashShift.id, countedCash);
    const variance = Number(closed.variance) || 0;
    toast(`Shift closed. Cash variance: ${formatMoney(variance, currency())}.`, "success");
  });
}

async function runCashDrawerAction(action) {
  if (cashDrawerBusy) return;
  cashDrawerBusy = true;
  try {
    await action();
  } catch (err) {
    toast(err.message || "Cash drawer action failed.", "error");
  } finally {
    cashDrawerBusy = false;
    await renderCashDrawer();
  }
}

// ── Cart totals with discount rules ────────────────────────────────────────────
async function cartTotalsWithRules() {
  const { computeCartTotals } = await import("../logic.js");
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
  const rules = await getDiscountRules({ active: 1 });
  return computeCartTotals(lines, manualDiscount, rules, taxRate());
}

// ── POS category tabs ──────────────────────────────────────────────────────────
export async function renderCatTabs() {
  const host = document.getElementById("cat-tabs");
  if (!host) return;
  const cats = productCategories();
  host.innerHTML = "";

  const makeTab = (label, value) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cat-tab" + (getPosCategoryFilter() === value ? " active" : "");
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", getPosCategoryFilter() === value ? "true" : "false");
    btn.textContent = label;
    btn.addEventListener("click", async () => {
      setPosCategoryFilter(value);
      renderCatTabs();
      await renderPosProductList(document.getElementById("pos-search")?.value || "");
    });
    host.appendChild(btn);
  };

  makeTab("All", "");
  for (const c of cats) makeTab(c, c);
}

// ── POS product list ───────────────────────────────────────────────────────────
export async function renderPosProductList(filter = "") {
  const host = document.getElementById("pos-product-list");
  if (!host) return;
  const q = filter.trim().toLowerCase();
  let products = await getProducts();

  if (getPosCategoryFilter()) {
    products = products.filter(p => (p.category || "") === getPosCategoryFilter());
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

// ── Cart operations ────────────────────────────────────────────────────────────
export async function addToCart(productId) {
  const p = await getProduct(productId).catch(() => null);
  if (!p || p.quantity <= 0) return;
  cartCache.set(productId, p);
  const existing = cart.get(productId);
  const nextQty  = (existing?.qty || 0) + 1;
  if (nextQty > p.quantity) { toast(`Only ${p.quantity} in stock for ${p.name}.`, "error"); return; }
  cart.set(productId, { productId, qty: nextQty, lineDiscount: existing?.lineDiscount || { type: "none", value: 0 } });
  await renderCart();
}

export async function setLineQty(productId, qty) {
  const p = cartCache.get(productId) || await getProduct(productId).catch(() => null);
  if (!p) return;
  cartCache.set(productId, p);
  const n = Math.max(0, Math.floor(Number(qty)) || 0);
  if (n === 0) { cart.delete(productId); cartCache.delete(productId); await renderCart(); return; }
  if (n > p.quantity) { toast(`Max available: ${p.quantity}`, "error"); await renderCart(); return; }
  const existing = cart.get(productId);
  cart.set(productId, { ...existing, productId, qty: n });
  await renderCart();
}

export async function renderCart() {
  const linesHost  = document.getElementById("cart-lines");
  const totalsHost = document.getElementById("cart-totals");
  const layout     = document.querySelector(".pos-layout");
  const countBadge = document.getElementById("cart-count");
  const checkoutEl = document.getElementById("checkout-total");
  if (!linesHost || !totalsHost) return;
  linesHost.innerHTML = "";

  for (const { productId } of cart.values()) {
    if (!cartCache.has(productId)) {
      const p = await getProduct(productId).catch(() => null);
      if (p) cartCache.set(productId, p);
      else cart.delete(productId);
    }
  }

  const itemCount = [...cart.values()].reduce((n, l) => n + l.qty, 0);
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

export function clearCart() { cart.clear(); cartCache.clear(); renderCart(); }

export async function refreshCartProduct(productId) {
  if (!cart.has(productId) && !cartCache.has(productId)) return;
  const p = await getProduct(productId).catch(() => null);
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

// ── Complete sale ──────────────────────────────────────────────────────────────
// The server is the sole authority on prices/discounts/tax/totals (recomputes
// everything itself from productId+qty+lineDiscount) — the client only sends
// what the cashier picked, never a computed amount, and displays whatever sale
// object the server hands back.
const MOBILE_MONEY_METHODS = { mtn_momo: { provider: "mtn", label: "MTN Mobile Money" },
                                airtel_money: { provider: "airtel", label: "Airtel Money" } };

let saleInProgress = false;

export async function completeSale() {
  if (saleInProgress) return; // a mobile-money request is already pending approval
  if (cart.size === 0) { toast("Cart is empty.", "error"); return; }
  if (!wsIsConnected()) { toast("Not connected to the server — cannot complete a sale.", "error"); return; }

  saleInProgress = true;
  try {
    const lines = [...cart.values()].map(({ productId, qty, lineDiscount }) => ({ productId, qty, lineDiscount }));
    const paymentMethod = document.getElementById("payment-method")?.value || "cash";
    const discountType  = document.getElementById("cart-discount-type")?.value || "none";
    const discountValue = Number(document.getElementById("cart-discount-value")?.value) || 0;
    const saleFields = { lines, paymentMethod, discountType, discountValue };

    if (paymentMethod === "credit") {
      const customerId = document.getElementById("checkout-customer")?.value || "";
      if (!customerId) { toast("Select a customer for a credit sale.", "error"); return; }
      saleFields.customerId = customerId;
    }
    const mm = MOBILE_MONEY_METHODS[paymentMethod];
    if (mm) {
      // Preview total only, for the mobile-money prompt — the server recomputes
      // the authoritative total when the sale is actually submitted below.
      const { total } = await cartTotalsWithRules();
      const reference = await mobileMoneyModal(mm, total);
      // null covers: never sent, declined/failed (provider confirmed), or explicitly
      // abandoned by the cashier — an abandoned-while-outstanding request has already
      // been warned about and logged for manual reconciliation inside the modal.
      if (!reference) return;
      await finalizeSale(saleFields, reference);
      return;
    }

    await finalizeSale(saleFields, null);
  } finally {
    saleInProgress = false;
  }
}

async function finalizeSale(saleFields, paymentReference) {
  let savedSale;
  try {
    savedSale = await completeSaleApi({ ...saleFields, paymentReference: paymentReference || undefined });
  } catch (err) {
    if (paymentReference) {
      // The mobile-money charge already succeeded before this failed — there's
      // no in-app ledger for pending refunds, so keep this visible in the
      // console for support/reconciliation even after the toast disappears.
      console.error(`Sale failed after payment succeeded — refund reference ${paymentReference} manually.`, err);
      toast(`${err.message || "Could not complete the sale."} Payment ${paymentReference} was already charged — refund it manually.`, "error");
    } else {
      toast(err.message || "Could not complete the sale.", "error");
    }
    await renderCart();
    return;
  }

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
// success, or null if nothing was ever confirmed charged — caller must treat
// null as "nothing happened," never partially completing the sale.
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
    let polling = false;       // a network call (send, or a status check) is in flight
    // A reference we've sent but haven't gotten SUCCESSFUL/FAILED back for. There's no
    // provider API to void it, so as long as this is set the customer could still approve
    // it later — we must not let a second request go out, and cancelling needs a warning.
    let outstandingRef = null;
    let pollTimer = null;
    const setStatus = (msg, isError) => { status.textContent = msg; status.style.color = isError ? "var(--danger)" : ""; };
    const setUiState = () => {
      input.disabled    = polling || !!outstandingRef;
      cancelBtn.disabled = polling;
      sendBtn.disabled   = polling;
      sendBtn.textContent = outstandingRef ? "Check again" : "Send request";
    };

    const cleanup = (result) => {
      if (done) return;
      done = true;
      if (pollTimer) clearTimeout(pollTimer);
      overlay.remove();
      document.body.classList.remove("modal-open");
      resolve(result);
    };
    // While a request is in flight we refuse to close (no way to void it mid-call).
    // Once it's outstanding-but-idle (timed out / status check failed), closing is
    // allowed but only after an explicit warning, since the customer may still
    // approve it later with nothing here left to reconcile it against.
    const cancelIfIdle = async () => {
      if (polling) return;
      if (outstandingRef) {
        const abandon = await confirmModal(
          "This payment request was sent but never confirmed. The customer may still approve it on their " +
          "phone later — if they do, it will be charged with no sale recorded here. Stop checking and cancel anyway?"
        );
        if (!abandon) return;
        console.error(`Mobile money request abandoned unresolved — reference ${outstandingRef} (${provider}) may still be charged; reconcile manually if the customer reports a deduction.`);
      }
      cleanup(null);
    };
    trapModalFocus(overlay, cancelIfIdle);
    cancelBtn.addEventListener("click", cancelIfIdle);
    overlay.addEventListener("click", e => { if (e.target === overlay) cancelIfIdle(); });

    const poll = async (referenceId, deadline) => {
      if (done) return;
      if (Date.now() > deadline) {
        setStatus("No response yet. You can check again, or cancel to stop waiting.", true);
        polling = false; setUiState();
        return;
      }
      const result = await checkPaymentStatusApi(provider, referenceId).catch(err => ({ ok: false, error: err.message }));
      if (done) return;
      if (!result?.ok) {
        setStatus(result?.error || "Could not check payment status.", true);
        polling = false; setUiState();
        return;
      }
      if (result.status === "SUCCESSFUL") { setStatus("Payment approved."); outstandingRef = null; cleanup(referenceId); return; }
      if (result.status === "FAILED") {
        setStatus("Payment was declined or failed. The customer can try again.", true);
        outstandingRef = null; polling = false; setUiState();
        return;
      }
      pollTimer = setTimeout(() => poll(referenceId, deadline), 3000);
    };

    const send = async () => {
      const phone = normalizeUgandaPhone(input.value);
      if (!phone) { setStatus("Enter a valid Uganda phone number (e.g. 07XXXXXXXX).", true); return; }
      polling = true; setUiState();
      setStatus("Sending payment request…");

      const externalId = crypto.randomUUID();
      const started = await requestToPayApi(provider, phone, total, externalId).catch(err => ({ ok: false, error: err.message }));
      if (done) return;
      if (!started?.ok) {
        setStatus(started?.error || "Could not start the payment request.", true);
        polling = false; setUiState();
        return;
      }
      outstandingRef = started.referenceId;
      setStatus("Waiting for the customer to approve on their phone…");
      pollTimer = setTimeout(() => poll(outstandingRef, Date.now() + 90_000), 3000);
    };

    // Resumes polling the SAME outstanding reference — never fires a second,
    // independent Request-to-Pay while the first hasn't resolved.
    const checkAgain = () => {
      setStatus("Checking…");
      polling = true; setUiState();
      pollTimer = setTimeout(() => poll(outstandingRef, Date.now() + 90_000), 0);
    };

    sendBtn.addEventListener("click", () => { outstandingRef ? checkAgain() : send(); });
    input.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); if (!outstandingRef) send(); }
      if (e.key === "Escape") cancelIfIdle();
    });
  });
}

// ── Receipt modal ──────────────────────────────────────────────────────────────
function buildReceiptHTML(sale) {
  const address = (settings.receiptAddress || "").trim();
  const footer  = (settings.receiptFooter  || "Thank you for your business.").trim();
  const slogan  = (settings.slogan || "").trim();
  const logo = safeProductImageSrc(settings.logo) || "";
  const rows = sale.lines.map(l =>
    `<tr><td>${esc(l.name)} × ${l.qty}</td><td class="r">${formatMoney(l.lineTotal, currency())}</td></tr>`
  ).join("");
  const ruleRows = (sale.appliedRules || []).map(r =>
    `<tr class="disc"><td><svg class="icon"><use href="#ic-tag"/></svg> ${esc(r.name)}</td><td class="r">−${formatMoney(r.amount, currency())}</td></tr>`
  ).join("");
  return `
    <div class="receipt-inner">
      ${logo ? `<img class="receipt-logo" src="${logo}" alt="" />` : ""}
      <h2>${esc(settings.shopName || "Swift POS")}</h2>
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

export function openReceipt(sale) {
  const modal   = document.getElementById("receipt-modal");
  const content = document.getElementById("receipt-content");
  const printRoot = document.getElementById("print-root");
  if (!modal || !content) return;

  const html = buildReceiptHTML(sale);
  content.innerHTML = html;
  if (printRoot) printRoot.innerHTML = html;

  modal.hidden = false;
  document.body.classList.add("modal-open");

  function closeModal() {
    modal.hidden = true;
    document.body.classList.remove("modal-open");
  }

  trapModalFocus(modal, closeModal);
  modal.onclick = e => { if (e.target === modal) closeModal(); };
  document.getElementById("receipt-btn-close").onclick = closeModal;
  document.getElementById("receipt-btn-print").onclick = async () => {
    if (window.electronAPI?.printReceipt) {
      modal.hidden = true;
      const result = await window.electronAPI.printReceipt({ silent: false });
      modal.hidden = false;
      if (!result?.success) toast("Print failed: " + (result?.errorType || "unknown"), "error");
    } else {
      window.print();
    }
  };
}

// ── CSV export / import ────────────────────────────────────────────────────────
export async function exportSalesCsv() {
  const { from, to } = getLastReportRange();
  const rows = [["Invoice", "DateTime", "Date", "Payment", "Subtotal", "Discount", "Tax", "Total", "Status", "Items"]];
  for (const s of getLastReportSales()) {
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
  const name = `swift-pos-sales-${from || "start"}_to_${to || todayISODate()}.csv`;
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

export async function importProductsCsv(text) {
  const csvLines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter(l => l.trim() !== "");
  if (csvLines.length < 2) throw new Error("The file has no data rows.");
  const header = parseCsvLine(csvLines[0]).map(h => h.toLowerCase());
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
  for (const raw of csvLines.slice(1)) {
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

    const existing = await getProductBySku(sku).catch(() => null);
    try {
      if (existing) {
        await updateProduct(existing.id, { name, category, unitPrice, costPrice, quantity, reorderLevel, barcode });
        touchedIds.push(existing.id);
        updated++;
      } else {
        const created = await createProduct({ sku, name, category, unitPrice, costPrice, quantity, reorderLevel, barcode });
        touchedIds.push(created.id);
        added++;
      }
    } catch {
      skipped++;
    }
  }
  for (const id of touchedIds) await refreshCartProduct(id);
  return { added, updated, skipped };
}
