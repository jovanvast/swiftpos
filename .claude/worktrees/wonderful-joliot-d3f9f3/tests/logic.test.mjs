// tests/logic.test.mjs — T-020: money-critical pure logic
import { describe, it, expect } from "vitest";
import {
  localDateISO, formatInvoiceNumber, lineTotalAfterDiscount,
  weightedAverageCost, computeCartTotals, saleTaxRate,
  computeReturnRefund, validateProduct, validateSale,
  validatePurchaseOrder, stripAuthSecrets, clampLineQtyToStock,
  paginate, normalizeUgandaPhone,
} from "../js/logic.js";

describe("localDateISO (M1)", () => {
  it("formats local calendar date with zero padding", () => {
    expect(localDateISO(new Date(2026, 7, 5))).toBe("2026-08-05");
    expect(localDateISO(new Date(2026, 0, 1))).toBe("2026-01-01");
  });
  it("defaults to today", () => {
    const d = new Date();
    expect(localDateISO()).toBe(
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
    );
  });
});

describe("formatInvoiceNumber (C3)", () => {
  it("pads to five digits", () => {
    expect(formatInvoiceNumber(1)).toBe("INV-00001");
    expect(formatInvoiceNumber(999)).toBe("INV-00999");
  });
  it("does not truncate numbers beyond five digits", () => {
    expect(formatInvoiceNumber(123456)).toBe("INV-123456");
  });
});

describe("lineTotalAfterDiscount", () => {
  it("no discount → price × qty", () => {
    expect(lineTotalAfterDiscount(10, 3, undefined)).toBe(30);
  });
  it("percentage discount", () => {
    expect(lineTotalAfterDiscount(10, 3, { type: "pct", value: 50 })).toBeCloseTo(15);
  });
  it("fixed discount never goes below zero", () => {
    expect(lineTotalAfterDiscount(10, 1, { type: "fixed", value: 99 })).toBe(0);
  });
});

describe("weightedAverageCost", () => {
  it("blends old and new cost by quantity", () => {
    // 10 @ 5 + 10 @ 8 → 6.5
    expect(weightedAverageCost(10, 5, 10, 8)).toBeCloseTo(6.5);
  });
  it("skewed quantities weight the larger batch", () => {
    expect(weightedAverageCost(1, 0, 9, 10)).toBeCloseTo(9);
  });
  it("no stock before or after receiving → new cost", () => {
    expect(weightedAverageCost(0, 5, 0, 0)).toBe(0);
    expect(weightedAverageCost(0, 5, 4, 2.5)).toBeCloseTo(2.5);
  });
});

describe("computeCartTotals (discount rules + tax)", () => {
  const lines = [
    { productId: "a", qty: 2, unitPrice: 10 },           // 20
    { productId: "b", qty: 1, unitPrice: 30 },           // 30   sub = 50
  ];

  it("happy path: manual pct + cart rule + tax", () => {
    const t = computeCartTotals(
      lines,
      { type: "pct", value: 10 },
      [{ name: "Bulk", type: "fixed", value: 5, scope: "cart" }],
      0.18
    );
    // manual 5 + auto 5 = 10 off; taxable 40; tax 7.2; total 47.2
    expect(t.sub).toBeCloseTo(50);
    expect(t.totalDiscount).toBeCloseTo(10);
    expect(t.tax).toBeCloseTo(7.2);
    expect(t.total).toBeCloseTo(47.2);
  });

  it("edge: total discount is clamped to the subtotal", () => {
    const t = computeCartTotals(
      lines,
      { type: "fixed", value: 1000 },
      [{ name: "Huge", type: "fixed", value: 1000, scope: "cart" }],
      0.1
    );
    // everything discounted away: taxable 0 → tax 0 → total 0
    expect(t.totalDiscount).toBeCloseTo(50);
    expect(t.total).toBe(0);
  });

  it("product-scope rule applies only to matching product and respects minQty", () => {
    const applied = (rules) =>
      computeCartTotals(lines, { type: "none", value: 0 }, rules, 0).appliedRules;
    // matches product a only: 10% of 20 = 2
    let out = applied([{ name: "A-deal", type: "pct", value: 10, scope: "product", productId: "a" }]);
    expect(out).toHaveLength(1);
    expect(out[0].amount).toBeCloseTo(2);
    // minQty not met on line a (qty 2 < 3) → nothing applied
    out = applied([{ name: "A-deal", type: "pct", value: 10, scope: "product", productId: "a", minQty: 3 }]);
    expect(out).toHaveLength(0);
  });

  it("cart rule below minAmount is skipped", () => {
    const t = computeCartTotals(
      lines, { type: "none", value: 0 },
      [{ name: "Over 100", type: "fixed", value: 5, scope: "cart", minAmount: 100 }],
      0
    );
    expect(t.autoDiscount).toBe(0);
  });

  it("negative tax rate input falls back to zero", () => {
    const t = computeCartTotals(lines, { type: "none", value: 0 }, [], -0.5);
    expect(t.tax).toBe(0);
  });
});

describe("saleTaxRate", () => {
  it("prefers the rate stored at sale time", () => {
    expect(saleTaxRate({ taxRate: 0.18, subtotal: 100, discount: 0, tax: 5 })).toBe(0.18);
  });
  it("derives the rate for legacy sales from captured amounts", () => {
    expect(saleTaxRate({ subtotal: 100, discount: 10, tax: 9 })).toBeCloseTo(0.1);
  });
  it("falls back to zero when taxable base is zero/negative", () => {
    expect(saleTaxRate({ subtotal: 0, discount: 0, tax: 5 })).toBe(0);
    expect(saleTaxRate(undefined)).toBe(0);
  });
});

describe("computeReturnRefund (H4 partial returns)", () => {
  const saleLines = [
    { qty: 3, lineTotal: 30 },   // unit 10
    { qty: 1, lineTotal: 24 },   // unit 24
  ];

  it("prorates a partial return by unit price at the original tax rate", () => {
    const r = computeReturnRefund(saleLines, [{ index: 0, qty: 2 }], 0.18);
    expect(r.refundSubtotal).toBeCloseTo(20);
    expect(r.refundTax).toBeCloseTo(3.6);
    expect(r.refundTotal).toBeCloseTo(23.6);
  });

  it("ignores invalid selections (unknown line / non-positive qty)", () => {
    const r = computeReturnRefund(saleLines, [
      { index: 5, qty: 1 }, { index: 1, qty: 0 }, { index: 1, qty: 1 },
    ], 0.1);
    expect(r.refundSubtotal).toBeCloseTo(24);
  });

  it("empty selection refunds nothing", () => {
    expect(computeReturnRefund(saleLines, [], 0.18).refundTotal).toBe(0);
  });
});

describe("validators (importJson gate)", () => {
  const goodProduct = { id: "p1", sku: "S1", name: "Nut", unitPrice: 1.5, quantity: 4 };
  it("accepts a well-formed product and rejects broken ones", () => {
    expect(validateProduct(goodProduct)).toBe(true);
    expect(validateProduct({ ...goodProduct, sku: "" })).toBe(false);
    expect(validateProduct({ ...goodProduct, unitPrice: -1 })).toBe(false);
    expect(validateProduct(null)).toBe(false);
  });

  it("sale needs id, createdAt, lines array and a finite non-negative total", () => {
    const s = { id: "s1", createdAt: new Date().toISOString(), lines: [], total: 5 };
    expect(validateSale(s)).toBe(true);
    expect(validateSale({ ...s, lines: "x" })).toBe(false);
    expect(validateSale({ ...s, total: -5 })).toBe(false);
  });

  it("return records carry negative totals and must survive a backup round-trip", () => {
    const ret = {
      id: "r1", createdAt: new Date().toISOString(), lines: [],
      total: -23.6, status: "return", originalSaleId: "s1",
    };
    expect(validateSale(ret)).toBe(true);
    expect(validateSale({ ...ret, total: Number.NaN })).toBe(false);
    expect(validateSale({ ...ret, id: "" })).toBe(false);
  });

  it("purchase order lines must have positive qty and non-negative cost", () => {
    const po = { id: "o1", lines: [{ productId: "p1", qty: 2, costPrice: 3 }] };
    expect(validatePurchaseOrder(po)).toBe(true);
    expect(validatePurchaseOrder({ ...po, lines: [{ productId: "p1", qty: 0, costPrice: 3 }] })).toBe(false);
    expect(validatePurchaseOrder({ ...po, lines: [{ productId: "p1", qty: 2, costPrice: -1 }] })).toBe(false);
  });
});

describe("stripAuthSecrets (C1)", () => {
  it("removes every credential key from the copy", () => {
    const dirty = {
      shopName: "Vast POS",
      authUsers: "[{...}]", authUsername: "admin", authSalt: "s",
      authHash: "h", authIterations: 600000, currency: "USD",
    };
    const clean = stripAuthSecrets(dirty);
    expect(Object.keys(clean).sort()).toEqual(["currency", "shopName"]);
    expect(dirty.authUsers).toBeDefined(); // original untouched
  });
});

describe("clampLineQtyToStock (H10/M17)", () => {
  it("keeps the quantity when stock covers it", () => {
    expect(clampLineQtyToStock(3, 10)).toBe(3);
    expect(clampLineQtyToStock(5, 5)).toBe(5);
  });
  it("clamps down when stock shrank (product edit / oversold window)", () => {
    expect(clampLineQtyToStock(7, 4)).toBe(4);
  });
  it("returns 0 when out of stock or product missing", () => {
    expect(clampLineQtyToStock(2, 0)).toBe(0);
    expect(clampLineQtyToStock(2, undefined)).toBe(0);
  });
  it("floors fractional quantities and repairs garbage input", () => {
    expect(clampLineQtyToStock(2.9, 10)).toBe(2);
    expect(clampLineQtyToStock(NaN, 5)).toBe(0);
    expect(clampLineQtyToStock(-3, 5)).toBe(0);
  });
});

describe("paginate (L9)", () => {
  const items = Array.from({ length: 50 }, (_, i) => i + 1);

  it("returns the first page with correct size", () => {
    const r = paginate(items, 1, 20);
    expect(r.items).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    expect(r.page).toBe(1);
    expect(r.totalPages).toBe(3);
    expect(r.total).toBe(50);
    expect(r.hasPrev).toBe(false);
    expect(r.hasNext).toBe(true);
  });

  it("returns the last (partial) page", () => {
    const r = paginate(items, 3, 20);
    expect(r.items).toEqual([41, 42, 43, 44, 45, 46, 47, 48, 49, 50]);
    expect(r.page).toBe(3);
    expect(r.totalPages).toBe(3);
    expect(r.hasPrev).toBe(true);
    expect(r.hasNext).toBe(false);
  });

  it("clamps page to valid range when too high", () => {
    const r = paginate(items, 999, 20);
    expect(r.page).toBe(3);
    expect(r.items).toEqual([41, 42, 43, 44, 45, 46, 47, 48, 49, 50]);
  });

  it("clamps page to 1 when zero or negative", () => {
    expect(paginate(items, 0, 20).page).toBe(1);
    expect(paginate(items, -5, 20).page).toBe(1);
  });

  it("handles empty arrays", () => {
    const r = paginate([], 1, 20);
    expect(r.items).toEqual([]);
    expect(r.totalPages).toBe(1);
    expect(r.hasPrev).toBe(false);
    expect(r.hasNext).toBe(false);
  });

  it("defaults to page 1 and perPage 20", () => {
    const r = paginate(items);
    expect(r.page).toBe(1);
    expect(r.perPage).toBe(20);
    expect(r.items.length).toBe(20);
  });

  it("handles perPage larger than total", () => {
    const r = paginate([1, 2, 3], 1, 100);
    expect(r.items).toEqual([1, 2, 3]);
    expect(r.totalPages).toBe(1);
    expect(r.hasNext).toBe(false);
  });
});

describe("normalizeUgandaPhone", () => {
  it("normalizes local 07... form to 256...", () => {
    expect(normalizeUgandaPhone("0771234567")).toBe("256771234567");
  });
  it("accepts international 256... form as-is", () => {
    expect(normalizeUgandaPhone("256771234567")).toBe("256771234567");
  });
  it("strips a leading + and spacing/dashes", () => {
    expect(normalizeUgandaPhone("+256 771 234 567")).toBe("256771234567");
    expect(normalizeUgandaPhone("0771-234-567")).toBe("256771234567");
  });
  it("rejects numbers with the wrong length", () => {
    expect(normalizeUgandaPhone("077123456")).toBeNull();
    expect(normalizeUgandaPhone("07712345678")).toBeNull();
  });
  it("rejects non-numeric or empty input", () => {
    expect(normalizeUgandaPhone("not-a-phone")).toBeNull();
    expect(normalizeUgandaPhone("")).toBeNull();
    expect(normalizeUgandaPhone(undefined)).toBeNull();
  });
});
