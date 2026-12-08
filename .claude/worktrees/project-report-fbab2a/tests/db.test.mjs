// tests/db.test.mjs — T-020: invoice sequencing (C3) + importJson gates (M3/C1)
// Runs against Dexie on fake-indexeddb so no browser is needed.
import { describe, it, expect, beforeAll, afterEach } from "vitest";
import "fake-indexeddb/auto";

const { db, initDefaults, allocateInvoiceNumberTx, importJson } =
  await import("../js/db.js");

beforeAll(async () => {
  await db.open();
  await initDefaults();
});

afterEach(async () => {
  await Promise.all([
    db.products.clear(), db.sales.clear(), db.suppliers.clear(),
    db.expenses.clear(), db.adjustments.clear(), db.purchaseOrders.clear(),
    db.discountRules.clear(),
  ]);
  await db.settings.put({ key: "lastInvoiceNumber", value: 0 });
});

describe("allocateInvoiceNumberTx (C3)", () => {
  it("allocates sequential, gap-free numbers", async () => {
    const first = await db.transaction("rw", db.settings, allocateInvoiceNumberTx);
    expect(first).toBe("INV-00001");
    const second = await db.transaction("rw", db.settings, allocateInvoiceNumberTx);
    expect(second).toBe("INV-00002");
    // the counter row itself advanced
    const row = await db.settings.get("lastInvoiceNumber");
    expect(row.value).toBe(2);
  });

  it("continues from a pre-existing counter (fresh install of v1 data)", async () => {
    await db.settings.put({ key: "lastInvoiceNumber", value: 419 });
    const next = await db.transaction("rw", db.settings, allocateInvoiceNumberTx);
    expect(next).toBe("INV-00420");
  });
});

describe("importJson — rejection cases", () => {
  it("throws on malformed JSON", async () => {
    await expect(importJson("{ not json")).rejects.toThrow();
  });

  it("throws on non-object payloads", async () => {
    await expect(importJson(JSON.stringify([1, 2, 3]))).rejects.toThrow();
    await expect(importJson('"just a string"')).rejects.toThrow();
  });
});

describe("importJson — merge mode", () => {
  it("imports valid records, skips invalid ones, never imports auth secrets", async () => {
    const backup = {
      version: 2,
      products: [
        { id: "p1", sku: "S1", name: "Bearing", unitPrice: 5, quantity: 3 },
        { id: "", sku: "BAD", name: "No id", unitPrice: 1, quantity: 1 },   // invalid
        { id: "p3", sku: "S3", name: "Neg price", unitPrice: -2, quantity: 1 }, // invalid
      ],
      sales: [],
      settings: { currency: "UGX", authUsers: "[{stolen:true}]", lastInvoiceNumber: 50 },
    };
    const res = await importJson(JSON.stringify(backup), { mode: "merge" });

    expect(res.imported).toBe(1);
    expect(res.skipped).toBe(2);
    const p1 = await db.products.get("p1");
    expect(p1.name).toBe("Bearing");

    // C1: credentials must not land in settings
    expect(await db.settings.get("authUsers")).toBeUndefined();

    // M3: invoice counter must take max(live=0, incoming=50) → 50
    expect((await db.settings.get("lastInvoiceNumber")).value).toBe(50);

    // other live settings survive
    expect((await db.settings.get("currency")).value).toBe("UGX");
  });

  it("an older backup can never rewind the invoice counter (M3)", async () => {
    await db.settings.put({ key: "lastInvoiceNumber", value: 777 });
    const backup = { version: 2, products: [], sales: [], settings: { lastInvoiceNumber: 12 } };
    await importJson(JSON.stringify(backup), { mode: "merge" });
    expect((await db.settings.get("lastInvoiceNumber")).value).toBe(777);
  });

  it("re-importing a backup preserves return records (negative totals)", async () => {
    const backup = {
      version: 2,
      products: [],
      sales: [
        {
          id: "s1", invoiceNumber: "INV-00001", createdAt: "2026-08-24T10:00:00.000Z",
          createdAtDate: "2026-08-24", paymentMethod: "cash",
          subtotal: 10, discount: 0, tax: 0, total: 10, lines: [], status: "completed",
        },
        {
          id: "r1", invoiceNumber: "INV-00002", createdAt: "2026-08-24T11:00:00.000Z",
          createdAtDate: "2026-08-24", paymentMethod: "cash", originalSaleId: "s1",
          subtotal: -10, discount: 0, discountType: "none", discountValue: 0,
          tax: 0, taxRate: 0, total: -10,
          lines: [{ productId: "p1", sku: "S1", name: "Bearing", unitPrice: 10,
                    costPrice: 5, qty: -1, lineDiscount: { type: "none", value: 0 }, lineTotal: -10 }],
          status: "return", reason: "Customer return",
        },
      ],
      settings: {},
    };
    const res = await importJson(JSON.stringify(backup), { mode: "merge" });
    expect(res.imported).toBe(2);
    expect(res.skipped).toBe(0);
    const restored = await db.sales.get("r1");
    expect(restored?.status).toBe("return");
    expect(restored?.total).toBe(-10);
  });
});

describe("importJson — replace mode", () => {
  it("wipes business tables but preserves users and keeps counter monotonic", async () => {
    // Live state: one product, one sale, counter at 9
    await db.products.bulkPut([{ id: "old", sku: "OLD", name: "Old", unitPrice: 1, quantity: 1 }]);
    await db.sales.add({
      id: "sale-old", invoiceNumber: "INV-00009", createdAt: new Date().toISOString(),
      createdAtDate: "2026-08-24", paymentMethod: "cash",
      subtotal: 10, discount: 0, tax: 0, total: 10, lines: [], status: "completed",
    });
    await db.settings.put({ key: "authUsers", value: "[{admin:true}]" });   // pretend user exists
    await db.settings.put({ key: "lastInvoiceNumber", value: 9 });

    const backup = {
      version: 2,
      products: [{ id: "new", sku: "NEW", name: "New stock", unitPrice: 2, quantity: 8 }],
      sales: [],
      settings: { lastInvoiceNumber: 3 },   // stale backup from before the 9 sales
    };
    const res = await importJson(JSON.stringify(backup), { mode: "replace" });

    expect(res.mode).toBe("replace");
    const products = await db.products.toArray();
    expect(products.map(p => p.id)).toEqual(["new"]);
    expect(await db.sales.get("sale-old")).toBeUndefined();          // old sale wiped
    expect(await db.settings.get("authUsers")).toBeDefined();         // users preserved

    // Counter = max(9, 3) → 9; next allocation continues at INV-00010
    expect((await db.settings.get("lastInvoiceNumber")).value).toBe(9);
    const next = await db.transaction("rw", db.settings, allocateInvoiceNumberTx);
    expect(next).toBe("INV-00010");
  });
});
