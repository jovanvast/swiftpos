import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestServer, api, setupAdmin } from "./helpers.mjs";

describe("cash drawer shifts", () => {
  let server, token, productId, customerId;
  const registerId = "drawer-test-register";

  beforeAll(async () => {
    server = await startTestServer();
    ({ token } = await setupAdmin(server.baseUrl));
    const { body: product } = await api(server.baseUrl, "POST", "/api/products", {
      token, body: { sku: "DRAWER-1", name: "Drawer item", unitPrice: 10, costPrice: 4, quantity: 5, reorderLevel: 0 },
    });
    productId = product.id;
    const { body: customer } = await api(server.baseUrl, "POST", "/api/customers", {
      token, body: { name: "Drawer customer", creditLimit: 100 },
    });
    customerId = customer.id;
  });

  afterAll(async () => { await server.close(); });

  it("reconciles opening float, sales, returns, customer payments, movements, and counted cash", async () => {
    const noShiftSale = await api(server.baseUrl, "POST", "/api/sales", {
      token, body: { lines: [{ productId, qty: 1 }], paymentMethod: "cash", registerId, cashReceived: 20 },
    });
    expect(noShiftSale.status).toBe(409);

    const opened = await api(server.baseUrl, "POST", "/api/cash-shifts", {
      token, body: { registerId, openingFloat: 100 },
    });
    expect(opened.status).toBe(201);
    expect(opened.body.expectedCash).toBe(100);

    await api(server.baseUrl, "POST", "/api/auth/users", {
      token, body: { username: "other-cashier", password: "cashierpass1", role: "staff" },
    });
    const { body: otherLogin } = await api(server.baseUrl, "POST", "/api/auth/login", {
      body: { username: "other-cashier", password: "cashierpass1" },
    });
    const otherRegisterStatus = await api(server.baseUrl, "GET", `/api/cash-shifts/active?registerId=${registerId}`, { token: otherLogin.token });
    expect(otherRegisterStatus.body.canManage).toBe(false);
    const otherCashSale = await api(server.baseUrl, "POST", "/api/sales", {
      token: otherLogin.token,
      body: { lines: [{ productId, qty: 1 }], paymentMethod: "cash", registerId, cashReceived: 20 },
    });
    expect(otherCashSale.status).toBe(409);

    const duplicate = await api(server.baseUrl, "POST", "/api/cash-shifts", {
      token, body: { registerId, openingFloat: 0 },
    });
    expect(duplicate.status).toBe(409);

    const sale = await api(server.baseUrl, "POST", "/api/sales", {
      token, body: { lines: [{ productId, qty: 1 }], paymentMethod: "cash", registerId, cashReceived: 20 },
    });
    expect(sale.status).toBe(201);
    expect(sale.body.changeGiven).toBe(10);

    const movement = await api(server.baseUrl, "POST", `/api/cash-shifts/${opened.body.id}/movements`, {
      token, body: { direction: "out", amount: 5, note: "Shop supplies" },
    });
    expect(movement.status).toBe(201);
    expect(movement.body.expectedCash).toBe(105);

    const payment = await api(server.baseUrl, "POST", `/api/customers/${customerId}/payments`, {
      token, body: { amount: 15, method: "cash", registerId },
    });
    expect(payment.status).toBe(201);

    const returned = await api(server.baseUrl, "POST", `/api/sales/${sale.body.id}/returns`, {
      token, body: { selections: [{ index: 0, qty: 1 }], registerId },
    });
    expect(returned.status).toBe(201);

    const active = await api(server.baseUrl, "GET", `/api/cash-shifts/active?registerId=${registerId}`, { token });
    expect(active.body.expectedCash).toBe(110);

    const closed = await api(server.baseUrl, "POST", `/api/cash-shifts/${opened.body.id}/close`, {
      token, body: { countedCash: 108 },
    });
    expect(closed.status).toBe(200);
    expect(closed.body.expectedCash).toBe(110);
    expect(closed.body.variance).toBe(-2);

    const afterClose = await api(server.baseUrl, "GET", `/api/cash-shifts/active?registerId=${registerId}`, { token });
    expect(afterClose.body).toBeNull();
  });
});
