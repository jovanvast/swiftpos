// tests/server/sales.test.mjs — full sale -> return -> void lifecycle,
// mirroring the exact rules ported from checkout.js/returns.js/reports.js.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestServer, api, setupAdmin } from "./helpers.mjs";

describe("sale / return / void lifecycle", () => {
  let server, token, productId;

  beforeAll(async () => {
    server = await startTestServer();
    ({ token } = await setupAdmin(server.baseUrl));
    const { body: product } = await api(server.baseUrl, "POST", "/api/products", {
      token, body: { sku: "SKU-1", name: "Widget", unitPrice: 10, costPrice: 4, quantity: 10, reorderLevel: 0 },
    });
    productId = product.id;
  });
  afterAll(async () => { await server.close(); });

  let saleId;

  it("completes a sale, decrements stock, and computes the total", async () => {
    const res = await api(server.baseUrl, "POST", "/api/sales", {
      token, body: { lines: [{ productId, qty: 3 }], paymentMethod: "cash", registerId: "test-register", cashReceived: 35, discountType: "none", discountValue: 0 },
    });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe("completed");
    expect(res.body.total).toBe(30);
    expect(res.body.cashReceived).toBe(35);
    expect(res.body.changeGiven).toBe(5);
    saleId = res.body.id;
    expect(res.body.createdByUsername).toBe("admin");

    const { body: product } = await api(server.baseUrl, "GET", `/api/products/${productId}`, { token });
    expect(product.quantity).toBe(7);
  });

  it("rejects insufficient cash without changing stock", async () => {
    const res = await api(server.baseUrl, "POST", "/api/sales", {
      token, body: { lines: [{ productId, qty: 1 }], paymentMethod: "cash", registerId: "test-register", cashReceived: 5, discountType: "none", discountValue: 0 },
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/at least the sale total/);
    const { body: product } = await api(server.baseUrl, "GET", `/api/products/${productId}`, { token });
    expect(product.quantity).toBe(7);
  });

  it("surfaces who made the sale and when, on both the list and detail reads", async () => {
    const { body: detail } = await api(server.baseUrl, "GET", `/api/sales/${saleId}`, { token });
    expect(detail.createdByUsername).toBe("admin");
    expect(detail.createdAt).toBeTruthy();

    const { body: list } = await api(server.baseUrl, "GET", "/api/sales/recent", { token });
    const found = list.find(s => s.id === saleId);
    expect(found.createdByUsername).toBe("admin");
  });

  it("processes a partial return, restocks, and negates the refund total", async () => {
    const res = await api(server.baseUrl, "POST", `/api/sales/${saleId}/returns`, {
      token, body: { selections: [{ index: 0, qty: 1 }], registerId: "test-register" },
    });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe("return");
    expect(res.body.total).toBe(-10);
    expect(res.body.originalSaleId).toBe(saleId);
    expect(res.body.lines[0].qty).toBe(-1);

    const { body: product } = await api(server.baseUrl, "GET", `/api/products/${productId}`, { token });
    expect(product.quantity).toBe(8);

    const { body: original } = await api(server.baseUrl, "GET", `/api/sales/${saleId}`, { token });
    expect(original.lines[0].returnedQty).toBe(1);
  });

  it("finds a return by its original sale id (used to net the sale-detail total)", async () => {
    const res = await api(server.baseUrl, "GET", `/api/sales?originalSaleId=${saleId}`, { token });
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].status).toBe("return");
    expect(res.body[0].total).toBe(-10);
  });

  it("refuses to return more than what remains returnable", async () => {
    const res = await api(server.baseUrl, "POST", `/api/sales/${saleId}/returns`, {
      token, body: { selections: [{ index: 0, qty: 5 }], registerId: "test-register" }, // only 2 remain returnable (3 - 1 already returned)
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/remain returnable/);
  });

  it("refuses to void a sale that has returned items", async () => {
    const res = await api(server.baseUrl, "POST", `/api/sales/${saleId}/void`, { token, body: { reason: "test" } });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/returned items/);
  });

  it("voids a fresh completed sale and restores stock", async () => {
    const created = await api(server.baseUrl, "POST", "/api/sales", {
      token, body: { lines: [{ productId, qty: 2 }], paymentMethod: "cash", registerId: "test-register", discountType: "none", discountValue: 0 },
    });
    const freshSaleId = created.body.id;
    const { body: beforeVoid } = await api(server.baseUrl, "GET", `/api/products/${productId}`, { token });

    const voided = await api(server.baseUrl, "POST", `/api/sales/${freshSaleId}/void`, { token, body: { reason: "cashier error" } });
    expect(voided.status).toBe(200);
    expect(voided.body.status).toBe("voided");
    expect(voided.body.voidReason).toBe("cashier error");

    const { body: afterVoid } = await api(server.baseUrl, "GET", `/api/products/${productId}`, { token });
    expect(afterVoid.quantity).toBe(beforeVoid.quantity + 2);

    const reVoid = await api(server.baseUrl, "POST", `/api/sales/${freshSaleId}/void`, { token, body: { reason: "again" } });
    expect(reVoid.status).toBe(400);
    expect(reVoid.body.error).toMatch(/completed sales/);
  });

  it("a staff (non-admin) user cannot void a sale", async () => {
    await api(server.baseUrl, "POST", "/api/auth/users", { token, body: { username: "cashier", password: "cashierpass1", role: "staff" } });
    const { body: staffLogin } = await api(server.baseUrl, "POST", "/api/auth/login", { body: { username: "cashier", password: "cashierpass1" } });
    const created = await api(server.baseUrl, "POST", "/api/sales", {
      token, body: { lines: [{ productId, qty: 1 }], paymentMethod: "cash", registerId: "test-register", discountType: "none", discountValue: 0 },
    });
    const res = await api(server.baseUrl, "POST", `/api/sales/${created.body.id}/void`, { token: staffLogin.token, body: { reason: "x" } });
    expect(res.status).toBe(403);
  });
});
