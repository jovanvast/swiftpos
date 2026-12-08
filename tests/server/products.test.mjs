import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestServer, api, setupAdmin } from "./helpers.mjs";

describe("products CRUD + validation", () => {
  let server, token;
  beforeAll(async () => { server = await startTestServer(); ({ token } = await setupAdmin(server.baseUrl)); });
  afterAll(async () => { await server.close(); });

  it("rejects a product missing required fields", async () => {
    const res = await api(server.baseUrl, "POST", "/api/products", { token, body: { name: "No SKU" } });
    expect(res.status).toBe(400);
  });

  it("creates, reads by id/sku, updates, and deletes a product", async () => {
    const created = await api(server.baseUrl, "POST", "/api/products", {
      token, body: { sku: "ABC-1", name: "Bolt", category: "Hardware", unitPrice: 2.5, costPrice: 1, quantity: 100, reorderLevel: 10 },
    });
    expect(created.status).toBe(201);
    const id = created.body.id;

    const bySku = await api(server.baseUrl, "GET", "/api/products/by-sku/ABC-1", { token });
    expect(bySku.body.id).toBe(id);

    const updated = await api(server.baseUrl, "PUT", `/api/products/${id}`, { token, body: { unitPrice: 3, quantity: 90 } });
    expect(updated.status).toBe(200);
    expect(updated.body.unitPrice).toBe(3);
    expect(updated.body.quantity).toBe(90);

    const deleted = await api(server.baseUrl, "DELETE", `/api/products/${id}`, { token });
    expect(deleted.status).toBe(200);
    const gone = await api(server.baseUrl, "GET", `/api/products/${id}`, { token });
    expect(gone.status).toBe(404);
  });

  it("soft-deletes a product referenced by an adjustment, instead of hitting a FOREIGN KEY error", async () => {
    const created = await api(server.baseUrl, "POST", "/api/products", {
      token, body: { sku: "REUSE-1", name: "Washer", unitPrice: 1, quantity: 20 },
    });
    const id = created.body.id;
    const adj = await api(server.baseUrl, "POST", "/api/adjustments", {
      token, body: { productId: id, delta: -5, reason: "damaged" },
    });
    expect(adj.status).toBe(201);

    const deleted = await api(server.baseUrl, "DELETE", `/api/products/${id}`, { token });
    expect(deleted.status).toBe(200);

    const gone = await api(server.baseUrl, "GET", `/api/products/${id}`, { token });
    expect(gone.status).toBe(404);
    const list = await api(server.baseUrl, "GET", "/api/products", { token });
    expect(list.body.some(p => p.id === id)).toBe(false);

    // The adjustment history survives untouched — no FK error, no orphaned row.
    const adjustments = await api(server.baseUrl, "GET", "/api/adjustments", { token });
    expect(adjustments.body.some(a => a.id === adj.body.id)).toBe(true);

    // The SKU column carries a hard UNIQUE constraint that doesn't know about
    // `deleted` (soft-deleted rows still occupy it) — reusing it must fail
    // cleanly with a 400, not crash with a raw SQLITE_CONSTRAINT error.
    const reused = await api(server.baseUrl, "POST", "/api/products", {
      token, body: { sku: "REUSE-1", name: "New Washer", unitPrice: 1.5, quantity: 10 },
    });
    expect(reused.status).toBe(400);
    expect(reused.body.error).toMatch(/SKU already exists/);
  });

  it("refuses a duplicate SKU", async () => {
    await api(server.baseUrl, "POST", "/api/products", { token, body: { sku: "DUP-1", name: "First", unitPrice: 1, quantity: 1 } });
    const dup = await api(server.baseUrl, "POST", "/api/products", { token, body: { sku: "DUP-1", name: "Second", unitPrice: 1, quantity: 1 } });
    expect(dup.status).toBe(400);
  });

  it("a staff user can read but not create products", async () => {
    await api(server.baseUrl, "POST", "/api/auth/users", { token, body: { username: "staffer", password: "staffpass1", role: "staff" } });
    const { body: staffLogin } = await api(server.baseUrl, "POST", "/api/auth/login", { body: { username: "staffer", password: "staffpass1" } });
    const read = await api(server.baseUrl, "GET", "/api/products", { token: staffLogin.token });
    expect(read.status).toBe(200);
    const write = await api(server.baseUrl, "POST", "/api/products", { token: staffLogin.token, body: { sku: "X", name: "X", unitPrice: 1, quantity: 1 } });
    expect(write.status).toBe(403);
  });
});

describe("suppliers, expenses, discount rules", () => {
  let server, token;
  beforeAll(async () => { server = await startTestServer(); ({ token } = await setupAdmin(server.baseUrl)); });
  afterAll(async () => { await server.close(); });

  it("supplier CRUD", async () => {
    const created = await api(server.baseUrl, "POST", "/api/suppliers", { token, body: { name: "Acme", phone: "123" } });
    expect(created.status).toBe(201);
    const list = await api(server.baseUrl, "GET", "/api/suppliers", { token });
    expect(list.body.length).toBe(1);
    const del = await api(server.baseUrl, "DELETE", `/api/suppliers/${created.body.id}`, { token });
    expect(del.status).toBe(200);
  });

  it("refuses to delete a supplier linked to a product, but allows it once unlinked", async () => {
    const supplier = await api(server.baseUrl, "POST", "/api/suppliers", { token, body: { name: "Linked Supplier" } });
    const product = await api(server.baseUrl, "POST", "/api/products", {
      token, body: { sku: "SUP-LINK-1", name: "Gasket", unitPrice: 1, quantity: 5, supplierIds: [supplier.body.id] },
    });

    const blocked = await api(server.baseUrl, "DELETE", `/api/suppliers/${supplier.body.id}`, { token });
    expect(blocked.status).toBe(400);
    expect(blocked.body.error).toMatch(/linked to products/);

    await api(server.baseUrl, "PUT", `/api/products/${product.body.id}`, { token, body: { supplierIds: [] } });
    const allowed = await api(server.baseUrl, "DELETE", `/api/suppliers/${supplier.body.id}`, { token });
    expect(allowed.status).toBe(200);
  });

  it("refuses to delete a supplier with purchase order history", async () => {
    const supplier = await api(server.baseUrl, "POST", "/api/suppliers", { token, body: { name: "PO Supplier" } });
    const product = await api(server.baseUrl, "POST", "/api/products", {
      token, body: { sku: "SUP-PO-1", name: "Filter", unitPrice: 5, quantity: 0 },
    });
    const po = await api(server.baseUrl, "POST", "/api/purchase-orders", {
      token, body: { supplierId: supplier.body.id, date: "2026-01-01", lines: [{ productId: product.body.id, qty: 10, costPrice: 3 }] },
    });
    expect(po.status).toBe(201);

    const blocked = await api(server.baseUrl, "DELETE", `/api/suppliers/${supplier.body.id}`, { token });
    expect(blocked.status).toBe(400);
    expect(blocked.body.error).toMatch(/purchase order history/);
  });

  it("rejects an expense with a non-numeric amount", async () => {
    const res = await api(server.baseUrl, "POST", "/api/expenses", { token, body: { date: "2026-01-01", amount: "not-a-number" } });
    expect(res.status).toBe(400);
  });

  it("expense date-range filter", async () => {
    await api(server.baseUrl, "POST", "/api/expenses", { token, body: { date: "2026-01-05", amount: 50, category: "Rent" } });
    await api(server.baseUrl, "POST", "/api/expenses", { token, body: { date: "2026-02-05", amount: 20, category: "Rent" } });
    const inRange = await api(server.baseUrl, "GET", "/api/expenses?from=2026-01-01&to=2026-01-31", { token });
    expect(inRange.body.length).toBe(1);
    expect(inRange.body[0].amount).toBe(50);
  });

  it("discount rule active-only filter, used by checkout's live cart lookup", async () => {
    const rule = await api(server.baseUrl, "POST", "/api/discount-rules", {
      token, body: { name: "10% off", type: "pct", value: 10, scope: "cart" },
    });
    expect(rule.status).toBe(201);
    await api(server.baseUrl, "PUT", `/api/discount-rules/${rule.body.id}`, { token, body: { active: false } });
    const activeOnly = await api(server.baseUrl, "GET", "/api/discount-rules?active=1", { token });
    expect(activeOnly.body.length).toBe(0);
    const all = await api(server.baseUrl, "GET", "/api/discount-rules", { token });
    expect(all.body.length).toBe(1);
  });
});
