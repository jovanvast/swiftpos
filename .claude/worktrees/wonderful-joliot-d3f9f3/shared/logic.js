// shared/logic.js — pure business logic (no DOM, no DB access).
// Imported unchanged by both the Electron client (via js/logic.js's re-export)
// and the server, so pricing/discount/tax/validation rules can never drift.
// Extracted so money-critical rules can be unit-tested (T-020) and so the
// same invariants are enforced everywhere they're needed.

// ── Pagination ────────────────────────────────────────────────────────────────

/**
 * Slice an array into a page view.
 * @param {Array} items
 * @param {number} page    1-indexed
 * @param {number} perPage items per page
 * @returns {{items:Array, page:number, perPage:number, total:number, totalPages:number, hasPrev:boolean, hasNext:boolean}}
 */
export function paginate(items, page = 1, perPage = 20) {
  const total      = items.length;
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const p          = Math.max(1, Math.min(page, totalPages));
  const start      = (p - 1) * perPage;
  return {
    items: items.slice(start, start + perPage),
    page: p, perPage, total, totalPages,
    hasPrev: p > 1,
    hasNext: p < totalPages,
  };
}

// ── Dates ─────────────────────────────────────────────────────────────────────

/** Local calendar date as YYYY-MM-DD (never UTC — see audit finding M1). */
export function localDateISO(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// ── Invoicing ────────────────────────────────────────────────────────────────

export function formatInvoiceNumber(n) {
  return `INV-${String(n).padStart(5, "0")}`;
}

// ── Money ────────────────────────────────────────────────────────────────────

export function lineTotalAfterDiscount(unitPrice, qty, lineDiscount) {
  let t = unitPrice * qty;
  if (lineDiscount?.type === "pct")   t -= t * ((lineDiscount.value || 0) / 100);
  if (lineDiscount?.type === "fixed") t -= (lineDiscount.value || 0);
  return Math.max(0, t);
}

/**
 * Reconcile a cart line quantity against live stock (H10/M17): clamps to what
 * is actually available. Returns 0 when the product is gone or out of stock.
 */
export function clampLineQtyToStock(qty, stock) {
  const s = Math.max(0, Math.floor(Number(stock) || 0));
  const q = Math.max(0, Math.floor(Number(qty) || 0));
  return Math.min(q, s);
}

/**
 * Weighted-average cost after receiving new stock at a new cost.
 */
export function weightedAverageCost(oldQty, oldCost, addQty, addCost) {
  const totalUnits = oldQty + addQty;
  if (totalUnits <= 0) return addCost || 0;
  return (((oldCost || 0) * oldQty) + ((addCost || 0) * addQty)) / totalUnits;
}

/**
 * Cart totals: subtotal, manual discount, auto discount rules, tax.
 * @param {Array<{productId:string, qty:number, unitPrice:number, lineDiscount?:{type:string,value:number}}>} lines
 * @param {{type:'none'|'pct'|'fixed', value:number}} manualDiscount
 * @param {Array<{name:string, type:'pct'|'fixed', value:number, scope:'cart'|'product', productId?:string|null, minQty?:number, minAmount?:number}>} rules  active rules only
 * @param {number} taxRateValue  0..1
 */
export function computeCartTotals(lines, manualDiscount, rules, taxRateValue) {
  const sub = (lines || []).reduce(
    (a, l) => a + lineTotalAfterDiscount(l.unitPrice, l.qty, l.lineDiscount), 0);

  const mType  = manualDiscount?.type || "none";
  const mValue = Number(manualDiscount?.value) || 0;
  const manualDisc =
    mType === "pct"   ? Math.min(sub, sub * (mValue / 100)) :
    mType === "fixed" ? Math.min(sub, mValue) : 0;

  const appliedRules = [];
  let autoDiscount = 0;
  for (const rule of rules || []) {
    if (rule.scope === "product") {
      for (const l of lines || []) {
        if (rule.productId && rule.productId !== l.productId) continue;
        if (rule.minQty && l.qty < rule.minQty) continue;
        const lineBase = l.unitPrice * l.qty;
        const amt = rule.type === "pct"
          ? lineBase * (rule.value / 100)
          : Math.min(rule.value, lineBase);
        if (amt <= 0) continue;
        autoDiscount += amt;
        appliedRules.push({ name: rule.name, amount: amt });
      }
    } else {
      if (rule.minAmount && sub < rule.minAmount) continue;
      const amt = rule.type === "pct"
        ? sub * (rule.value / 100)
        : Math.min(rule.value, sub);
      if (amt <= 0) continue;
      autoDiscount += amt;
      appliedRules.push({ name: rule.name, amount: amt });
    }
  }

  const totalDiscount = Math.min(sub, manualDisc + autoDiscount);
  const taxable       = sub - totalDiscount;
  const rate          = Number.isFinite(taxRateValue) && taxRateValue >= 0 ? taxRateValue : 0;
  const tax           = taxable * rate;
  const total         = taxable + tax;
  return { sub, manualDisc, autoDiscount, appliedRules, totalDiscount, taxable, tax, total };
}

/**
 * Effective tax rate of a historical sale: prefer the rate stored at sale time,
 * fall back to deriving it from captured amounts (legacy sales).
 */
export function saleTaxRate(sale) {
  if (sale && typeof sale.taxRate === "number") return sale.taxRate;
  const taxable = (sale?.subtotal || 0) - (sale?.discount || 0);
  if (taxable > 0) return Math.min(Math.max((sale?.tax || 0) / taxable, 0), 1);
  return 0;
}

/**
 * Refund for selected return quantities, taxed at the ORIGINAL sale's rate.
 * @param {Array<{qty:number, lineTotal:number}>} saleLines  original sale lines
 * @param {Array<{index:number, qty:number}>} selections     qty per line index (0..remaining)
 * @param {number} rate  original-sale tax rate (see saleTaxRate)
 * @returns {{refundSubtotal:number, refundTax:number, refundTotal:number}}
 */
export function computeReturnRefund(saleLines, selections, rate) {
  let refundSubtotal = 0;
  for (const sel of selections || []) {
    const l = saleLines?.[sel.index];
    if (!l || !(sel.qty > 0)) continue;
    const unit = l.qty > 0 ? l.lineTotal / l.qty : 0;
    refundSubtotal += unit * sel.qty;
  }
  const r = Number.isFinite(rate) && rate >= 0 ? rate : 0;
  const refundTax = refundSubtotal * r;
  return { refundSubtotal, refundTax, refundTotal: refundSubtotal + refundTax };
}

// ── Validation (backup import) ───────────────────────────────────────────────

function isString(v) { return typeof v === "string" && v.trim() !== ""; }
function isNum(v)    { return typeof v === "number" && Number.isFinite(v) && v >= 0; }

export function validateProduct(p) {
  return Boolean(p) && isString(p.id) && isString(p.sku) && isString(p.name) &&
         isNum(p.unitPrice) && isNum(p.quantity);
}
export function validateSale(s) {
  if (!s || !isString(s.id) || !isString(s.createdAt) || !Array.isArray(s.lines)) return false;
  const finiteTotal = typeof s.total === "number" && Number.isFinite(s.total);
  // Return records legitimately carry NEGATIVE totals (refunds) — they must
  // survive a backup round-trip, so only finiteness is required for them.
  // Every other sale must have a non-negative total.
  return s.status === "return" ? finiteTotal : finiteTotal && s.total >= 0;
}
export function validateSupplier(s) { return Boolean(s) && isString(s.id) && isString(s.name); }
export function validateCustomer(c) { return Boolean(c) && isString(c.id) && isString(c.name); }
export function validateCustomerPayment(p) {
  return Boolean(p) && isString(p.id) && isString(p.customerId) &&
         typeof p.amount === "number" && Number.isFinite(p.amount) && p.amount > 0 && isString(p.createdAt);
}
export function validateExpense(e)  { return Boolean(e) && isString(e.id) && isString(e.date) && isNum(e.amount); }
export function validateAdjustment(a) {
  return Boolean(a) && isString(a.id) && isString(a.productId) &&
         typeof a.delta === "number" && Number.isFinite(a.delta) && isString(a.createdAt);
}
export function validatePurchaseOrder(po) {
  return Boolean(po) && isString(po.id) && Array.isArray(po.lines) &&
         po.lines.every(l => l && isString(l.productId) &&
           typeof l.qty === "number" && Number.isFinite(l.qty) && l.qty > 0 &&
           typeof l.costPrice === "number" && Number.isFinite(l.costPrice) && l.costPrice >= 0);
}
export function validateDiscountRule(r) {
  return Boolean(r) && isString(r.id) && isString(r.name) &&
         (r.type === "pct" || r.type === "fixed") &&
         typeof r.value === "number" && Number.isFinite(r.value) && r.value >= 0 &&
         (r.scope === "cart" || r.scope === "product");
}

/** Keys that must never leave the device (backups) or enter it (imports). */
export const AUTH_SECRET_KEYS = ["authUsers", "authUsername", "authSalt", "authHash", "authIterations"];

/** Remove credential material from a settings object (mutates the copy only). */
export function stripAuthSecrets(settings) {
  if (!settings || typeof settings !== "object") return {};
  const out = { ...settings };
  for (const k of AUTH_SECRET_KEYS) delete out[k];
  return out;
}

// ── Payments: phone number normalization ────────────────────────────────────
// Accepts Uganda mobile numbers in local (07XXXXXXXX) or international
// (2567XXXXXXXX / +2567XXXXXXXX) form and normalizes to the 2567XXXXXXXX
// MSISDN shape MTN/Airtel's Collections APIs expect. Format check only —
// not a validation that the number is real or reachable.
export function normalizeUgandaPhone(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (/^0\d{9}$/.test(digits)) return `256${digits.slice(1)}`;
  if (/^256\d{9}$/.test(digits)) return digits;
  return null;
}
