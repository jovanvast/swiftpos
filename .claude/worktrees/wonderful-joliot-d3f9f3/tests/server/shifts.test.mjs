// tests/server/shifts.test.mjs — cash-drawer shift open/close and the
// expected-vs-counted (X/Z) reconciliation computed on close.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestServer, api, setupAdmin } from "./helpers.mjs";

describe("shifts routes", () => {
  let server, token, productId;

  beforeAll(async () => {
    server = await startTestServer();
    ({ token } = await setupAdmin(server.baseUrl));
    const { body: product } = await api(server.baseUrl, "POST", "/api/products", {
      token, body: { sku: "SH-1", name: "Air Filter", unitPrice: 15, costPrice: 5, quantity: 20, reorderLevel: 0 },
    });
    productId = product.id;
  });
  afterAll(async () => { await server.close(); });

  it("has no open shift before one is started", async () => {
    const res = await api(server.baseUrl, "GET", "/api/shifts/current", { token });
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
  });

  let shiftId;

  it("opens a shift with a starting float", async () => {
    const res = await api(server.baseUrl, "POST", "/api/shifts", { token, body: { openingFloat: 100 } });
    expect(res.status).toBe(201);
    expect(res.body.openingFloat).toBe(100);
    expect(res.body.closedAt).toBeNull();
    shiftId = res.body.id;

    const current = await api(server.baseUrl, "GET", "/api/shifts/current", { token });
    expect(current.body.id).toBe(shiftId);
  });

  it("refuses to open a second shift while one is already open", async () => {
    const res = await api(server.baseUrl, "POST", "/api/shifts", { token, body: { openingFloat: 50 } });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/already have an open shift/);
  });

  it("computes expected cash from cash sales during the shift and reports the variance on close", async () => {
    // Cash sale: 2 units * 15 = 30. Non-cash sale should NOT count toward expected cash.
    await api(server.baseUrl, "POST", "/api/sales", {
      token, body: { lines: [{ productId, qty: 2 }], paymentMethod: "cash", discountType: "none", discountValue: 0 },
    });
    await api(server.baseUrl, "POST", "/api/sales", {
      token, body: { lines: [{ productId, qty: 1 }], paymentMethod: "card", discountType: "none", discountValue: 0 },
    });

    // Expected: 100 (float) + 30 (cash sale) = 130. Cashier counts 125 -> short by 5.
    const res = await api(server.baseUrl, "POST", `/api/shifts/${shiftId}/close`, { token, body: { closingCounted: 125 } });
    expect(res.status).toBe(200);
    expect(res.body.expectedCash).toBe(130);
    expect(res.body.variance).toBe(-5);
    expect(res.body.closedAt).not.toBeNull();
  });

  it("refuses to close an already-closed shift", async () => {
    const res = await api(server.baseUrl, "POST", `/api/shifts/${shiftId}/close`, { token, body: { closingCounted: 100 } });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/already closed/);
  });

  it("shows no open shift again after closing", async () => {
    const res = await api(server.baseUrl, "GET", "/api/shifts/current", { token });
    expect(res.body).toBeNull();
  });

  it("rejects a missing or negative closing amount", async () => {
    const opened = await api(server.baseUrl, "POST", "/api/shifts", { token, body: { openingFloat: 0 } });
    const badClose = await api(server.baseUrl, "POST", `/api/shifts/${opened.body.id}/close`, { token, body: {} });
    expect(badClose.status).toBe(400);
    const negClose = await api(server.baseUrl, "POST", `/api/shifts/${opened.body.id}/close`, { token, body: { closingCounted: -5 } });
    expect(negClose.status).toBe(400);
    // Clean up so later tests find no open shift for this admin user.
    const goodClose = await api(server.baseUrl, "POST", `/api/shifts/${opened.body.id}/close`, { token, body: { closingCounted: 0 } });
    expect(goodClose.status).toBe(200);
  });

  it("a staff user cannot view or close another user's shift", async () => {
    const opened = await api(server.baseUrl, "POST", "/api/shifts", { token, body: { openingFloat: 0 } });
    await api(server.baseUrl, "POST", "/api/auth/users", { token, body: { username: "cashier2", password: "cashierpass1", role: "staff" } });
    const { body: staffLogin } = await api(server.baseUrl, "POST", "/api/auth/login", { body: { username: "cashier2", password: "cashierpass1" } });

    const view = await api(server.baseUrl, "GET", `/api/shifts/${opened.body.id}`, { token: staffLogin.token });
    expect(view.status).toBe(403);

    const close = await api(server.baseUrl, "POST", `/api/shifts/${opened.body.id}/close`, { token: staffLogin.token, body: { closingCounted: 0 } });
    expect(close.status).toBe(403);
  });
});
