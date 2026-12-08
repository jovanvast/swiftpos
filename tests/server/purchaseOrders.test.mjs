// tests/server/purchaseOrders.test.mjs — stock-in via purchase orders. This
// route had zero test coverage before, which is exactly how a bug (inserting
// purchase_order_lines before the parent purchase_orders row existed — a
// guaranteed FOREIGN KEY constraint failure on every single PO) shipped
// unnoticed. See IMPLEMENTATION_BACKLOG.md T-072.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestServer, api, setupAdmin } from "./helpers.mjs";

describe("purchase orders", () => {
  let server, token, productId, supplierId;

  beforeAll(async () => {
    server = await startTestServer();
    ({ token } = await setupAdmin(server.baseUrl));
    const { body: product } = await api(server.baseUrl, "POST", "/api/products", {
      token, body: { sku: "PO-1", name: "Oil Filter", unitPrice: 10, costPrice: 4, quantity: 10, reorderLevel: 0 },
    });
    productId = product.id;
    const { body: supplier } = await api(server.baseUrl, "POST", "/api/suppliers", { token, body: { name: "Parts Co" } });
    supplierId = supplier.id;
  });
  afterAll(async () => { await server.close(); });

  it("rejects a PO with no lines or no date", async () => {
    const noLines = await api(server.baseUrl, "POST", "/api/purchase-orders", {
      token, body: { supplierId, date: "2026-01-01", lines: [] },
    });
    expect(noLines.status).toBe(400);

    const noDate = await api(server.baseUrl, "POST", "/api/purchase-orders", {
      token, body: { supplierId, lines: [{ productId, qty: 5, costPrice: 4 }] },
    });
    expect(noDate.status).toBe(400);
  });

  it("receives stock, updates weighted-average cost, and records the PO with its lines", async () => {
    const res = await api(server.baseUrl, "POST", "/api/purchase-orders", {
      token, body: { supplierId, date: "2026-01-01", ref: "PO-0001", lines: [{ productId, qty: 10, costPrice: 6 }] },
    });
    expect(res.status).toBe(201);
    expect(res.body.supplierId).toBe(supplierId);
    expect(res.body.lines).toEqual([{ productId, qty: 10, costPrice: 6 }]);

    // weighted average: (10*4 + 10*6) / 20 = 5
    const { body: product } = await api(server.baseUrl, "GET", `/api/products/${productId}`, { token });
    expect(product.quantity).toBe(20);
    expect(product.costPrice).toBe(5);

    const list = await api(server.baseUrl, "GET", "/api/purchase-orders", { token });
    expect(list.body.some(po => po.id === res.body.id)).toBe(true);
  });

  it("a staff user cannot create a purchase order", async () => {
    await api(server.baseUrl, "POST", "/api/auth/users", { token, body: { username: "receiver", password: "receiverpass1", role: "staff" } });
    const { body: staffLogin } = await api(server.baseUrl, "POST", "/api/auth/login", { body: { username: "receiver", password: "receiverpass1" } });
    const res = await api(server.baseUrl, "POST", "/api/purchase-orders", {
      token: staffLogin.token, body: { supplierId, date: "2026-01-02", lines: [{ productId, qty: 1, costPrice: 1 }] },
    });
    expect(res.status).toBe(403);
  });
});
