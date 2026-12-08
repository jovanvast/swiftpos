// js/db.js — IndexedDB persistence via Dexie (replaces localStorage store)
import Dexie from "../node_modules/dexie/dist/dexie.mjs";
import {
  formatInvoiceNumber, localDateISO,
  validateProduct, validateSale, validateSupplier, validateExpense,
  validateAdjustment, validatePurchaseOrder, validateDiscountRule,
  stripAuthSecrets, AUTH_SECRET_KEYS,
} from "./logic.js";

export const db = new Dexie("VastPOS");

db.version(1).stores({
  products:       "id, sku, category, *supplierIds",
  sales:          "id, createdAt, invoiceNumber, createdAtDate",
  suppliers:      "id",
  expenses:       "id, date",
  adjustments:    "id, productId, createdAt",
  purchaseOrders: "id, supplierId, createdAt, status",
  settings:       "key",
});

// v2 adds discountRules table
// Rule schema: { id, name, type:'pct'|'fixed', value, scope:'cart'|'product',
//               productId?:string, minQty?:number, minAmount?:number, active:boolean }
db.version(2).stores({
  products:       "id, sku, category, *supplierIds",
  sales:          "id, createdAt, invoiceNumber, createdAtDate",
  suppliers:      "id",
  expenses:       "id, date",
  adjustments:    "id, productId, createdAt",
  purchaseOrders: "id, supplierId, createdAt, status",
  settings:       "key",
  discountRules:  "id, scope, active",
});

// v3 — adds originalSaleId index on sales so return lookups don't full-scan
db.version(3).stores({
  products:       "id, sku, category, *supplierIds",
  sales:          "id, createdAt, invoiceNumber, createdAtDate, originalSaleId",
  suppliers:      "id",
  expenses:       "id, date",
  adjustments:    "id, productId, createdAt",
  purchaseOrders: "id, supplierId, createdAt, status",
  settings:       "key",
  discountRules:  "id, scope, active",
});

// v4 — status index for returns list + voided filters
db.version(4).stores({
  products:       "id, sku, category, *supplierIds",
  sales:          "id, createdAt, invoiceNumber, createdAtDate, originalSaleId, status",
  suppliers:      "id",
  expenses:       "id, date",
  adjustments:    "id, productId, createdAt",
  purchaseOrders: "id, supplierId, createdAt, status",
  settings:       "key",
  discountRules:  "id, scope, active",
});

// v5 — barcode index so scanner lookups don't full-scan (audit M5)
db.version(5).stores({
  products:       "id, sku, category, barcode, *supplierIds",
  sales:          "id, createdAt, invoiceNumber, createdAtDate, originalSaleId, status",
  suppliers:      "id",
  expenses:       "id, date",
  adjustments:    "id, productId, createdAt",
  purchaseOrders: "id, supplierId, createdAt, status",
  settings:       "key",
  discountRules:  "id, scope, active",
});


// ── Settings helpers ──────────────────────────────────────────────────────────

export async function getSetting(key, fallback = null) {
  const row = await db.settings.get(key);
  return row ? row.value : fallback;
}

export async function setSetting(key, value) {
  await db.settings.put({ key, value });
}

export async function getAllSettings() {
  const rows = await db.settings.toArray();
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

// ── Default seed data ─────────────────────────────────────────────────────────

export const DEFAULT_CATEGORIES = [
  "Engine & drivetrain",
  "Brakes & suspension",
  "Electrical & batteries",
  "Filters & fluids",
  "Body & accessories",
  "Tools & consumables",
  "General",
];

export const DEFAULT_EXPENSE_CATEGORIES = [
  "Rent", "Utilities", "Transport", "Supplies", "Wages", "Other",
];

const DEFAULT_SETTINGS = {
  shopName: "Vast POS",
  slogan: "Spare parts · sales & stock",
  currency: "USD",
  taxRate: 0,
  lastInvoiceNumber: 0,
  categories: DEFAULT_CATEGORIES,
  expenseCategories: DEFAULT_EXPENSE_CATEGORIES,
};

export async function initDefaults() {
  const existing = await db.settings.get("shopName");
  if (!existing) {
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      await db.settings.put({ key, value });
    }
  } else {
    // Existing DBs may predate newer settings keys — backfill without overwriting
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      if (key === "shopName" || key === "lastInvoiceNumber") continue;
      const row = await db.settings.get(key);
      if (!row) await db.settings.put({ key, value });
    }
  }

  // M4: a fresh install starts with an EMPTY catalog.
  // Demo products are only loaded via the explicit "Load demo data" action
  // in Settings (seedDemoProducts below).
}

// M4: sample catalog, seeded only on explicit user request (Settings → Demo data)
export async function seedDemoProducts() {
  const samples = [
    { id: crypto.randomUUID(), sku: "FIL-OIL-01", name: "Engine oil filter (universal)", category: "Filters & fluids",       unitPrice: 8.99,  costPrice: 4.50,  quantity: 48, reorderLevel: 12, supplierIds: [], barcode: "" },
    { id: crypto.randomUUID(), sku: "BRK-PAD-F",  name: "Front brake pads (set)",        category: "Brakes & suspension",    unitPrice: 42.5,  costPrice: 22.00, quantity: 10, reorderLevel: 4,  supplierIds: [], barcode: "" },
    { id: crypto.randomUUID(), sku: "DRV-BELT-A", name: "Alternator / serpentine belt",  category: "Engine & drivetrain",    unitPrice: 24.0,  costPrice: 11.00, quantity: 18, reorderLevel: 6,  supplierIds: [], barcode: "" },
    { id: crypto.randomUUID(), sku: "ELG-SPK-4",  name: "Spark plugs (set of 4)",        category: "Engine & drivetrain",    unitPrice: 28.75, costPrice: 14.00, quantity: 15, reorderLevel: 5,  supplierIds: [], barcode: "" },
    { id: crypto.randomUUID(), sku: "BAT-12V-60", name: "12V battery 60Ah",              category: "Electrical & batteries", unitPrice: 119.0, costPrice: 72.00, quantity: 4,  reorderLevel: 2,  supplierIds: [], barcode: "" },
  ];
  await db.products.bulkPut(samples);
  return samples.length;
}

// ── Next invoice number ───────────────────────────────────────────────────────

/**
 * Allocate the next sequential invoice number (C3).
 * MUST be called inside an active "rw" transaction that includes db.settings,
 * so the counter increments atomically with the sale/return write — no race,
 * and an aborted transaction burns no numbers.
 */
export async function allocateInvoiceNumberTx() {
  const row = await db.settings.get("lastInvoiceNumber");
  const next = (row ? row.value : 0) + 1;
  await db.settings.put({ key: "lastInvoiceNumber", value: next });
  return formatInvoiceNumber(next);
}

// ── Schema validation ─────────────────────────────────────────────────────────
// Validators live in logic.js (pure, unit-testable).

// ── Export / Import ───────────────────────────────────────────────────────────

export async function exportJson() {
  const [products, sales, suppliers, expenses, adjustments, purchaseOrders, discountRules, settingsRows] =
    await Promise.all([
      db.products.toArray(),
      db.sales.toArray(),
      db.suppliers.toArray(),
      db.expenses.toArray(),
      db.adjustments.toArray(),
      db.purchaseOrders.toArray(),
      db.discountRules.toArray(),
      db.settings.toArray(),
    ]);
  const settings = {};
  for (const r of settingsRows) settings[r.key] = r.value;
  // C1: credential hashes must never leave the device in a backup file.
  const safeSettings = stripAuthSecrets(settings);
  return JSON.stringify({ version: 2, products, sales, suppliers, expenses, adjustments, purchaseOrders, discountRules, settings: safeSettings }, null, 2);
}

/**
 * Import a backup file.
 * @param {string} text raw JSON
 * @param {{mode?: "merge"|"replace"}} opts  merge = upsert over existing data;
 *        replace = wipe business tables first, then import. Auth users are
 *        preserved and never imported in either mode (C1).
 */
export async function importJson(text, { mode = "merge" } = {}) {
  const parsed = JSON.parse(text); // throws on bad JSON — caller handles
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid backup structure");
  }

  const results = { imported: 0, skipped: 0, mode };

  await db.transaction("rw", db.products, db.sales, db.suppliers, db.expenses, db.adjustments, db.purchaseOrders, db.discountRules, db.settings, async () => {
    // Snapshot the live invoice counter BEFORE any writes so an older backup
    // can never rewind it into number reuse (M3).
    const prevInvoiceRow = await db.settings.get("lastInvoiceNumber");
    const prevInvoice = prevInvoiceRow ? prevInvoiceRow.value : 0;

    if (mode === "replace") {
      await db.products.clear();
      await db.sales.clear();
      await db.suppliers.clear();
      await db.expenses.clear();
      await db.adjustments.clear();
      await db.purchaseOrders.clear();
      await db.discountRules.clear();
    }

    if (Array.isArray(parsed.products)) {
      const valid = parsed.products.filter(validateProduct);
      results.skipped += parsed.products.length - valid.length;
      if (valid.length || mode === "replace") await db.products.bulkPut(valid);
      results.imported += valid.length;
    }
    if (Array.isArray(parsed.sales)) {
      const valid = parsed.sales.filter(validateSale);
      results.skipped += parsed.sales.length - valid.length;
      if (valid.length || mode === "replace") await db.sales.bulkPut(valid);
      results.imported += valid.length;
    }
    if (Array.isArray(parsed.suppliers)) {
      const valid = parsed.suppliers.filter(validateSupplier);
      results.skipped += parsed.suppliers.length - valid.length;
      if (valid.length || mode === "replace") await db.suppliers.bulkPut(valid);
      results.imported += valid.length;
    }
    if (Array.isArray(parsed.expenses)) {
      const valid = parsed.expenses.filter(validateExpense);
      results.skipped += parsed.expenses.length - valid.length;
      if (valid.length || mode === "replace") await db.expenses.bulkPut(valid);
      results.imported += valid.length;
    }

    // H1: these three types used to be bulk-put with zero validation.
    if (Array.isArray(parsed.adjustments)) {
      const valid = parsed.adjustments.filter(validateAdjustment);
      results.skipped += parsed.adjustments.length - valid.length;
      if (valid.length || mode === "replace") await db.adjustments.bulkPut(valid);
      results.imported += valid.length;
    }
    if (Array.isArray(parsed.purchaseOrders)) {
      const valid = parsed.purchaseOrders.filter(validatePurchaseOrder);
      results.skipped += parsed.purchaseOrders.length - valid.length;
      if (valid.length || mode === "replace") await db.purchaseOrders.bulkPut(valid);
      results.imported += valid.length;
    }
    if (Array.isArray(parsed.discountRules)) {
      const valid = parsed.discountRules.filter(validateDiscountRule);
      results.skipped += parsed.discountRules.length - valid.length;
      if (valid.length || mode === "replace") await db.discountRules.bulkPut(valid);
      results.imported += valid.length;
    }

    // C1: drop any credential material arriving via a crafted backup before it
    // can silently replace the local admin account.
    const incomingSettings = stripAuthSecrets(
      parsed.settings && typeof parsed.settings === "object" ? parsed.settings : {}
    );

    if (mode === "replace" && parsed.settings && typeof parsed.settings === "object") {
      // Replace semantics: remove current settings rows absent from the backup
      // (auth keys are always preserved locally).
      const currentRows = await db.settings.toArray();
      for (const row of currentRows) {
        if (AUTH_SECRET_KEYS.includes(row.key)) continue;
        if (!(row.key in incomingSettings)) await db.settings.delete(row.key);
      }
    }
    for (const [key, value] of Object.entries(incomingSettings)) {
      await db.settings.put({ key, value });
    }

    // M3: invoice counter takes the max of previous-live and imported values.
    const importedInv = Number(incomingSettings.lastInvoiceNumber);
    const nextCounter = Math.max(prevInvoice, Number.isFinite(importedInv) ? importedInv : 0);
    await db.settings.put({ key: "lastInvoiceNumber", value: nextCounter });
  });

  return results;
}

// ── Utilities ─────────────────────────────────────────────────────────────────

export function formatMoney(amount, currency = "USD") {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency", currency,
      minimumFractionDigits: 2,
    }).format(Number(amount) || 0);
  } catch {
    return `${currency} ${(Number(amount) || 0).toFixed(2)}`;
  }
}

export function todayISODate() {
  return localDateISO(new Date());
}
