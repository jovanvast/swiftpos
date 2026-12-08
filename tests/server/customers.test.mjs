// tests/server/customers.test.mjs — customer CRUD, credit sales, credit-limit
// enforcement, and balance derivation (sales - payments), including returns.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestServer, api, setupAdmin } from "./helpers.mjs";

describe("customers routes", () => {
  let server, token;
  beforeAll(async () => {
    server = await startTestServer();
    ({ token } = await setupAdmin(server.baseUrl));
  });
  afterAll(async () => { await server.close(); });

  it("creates, lists, updates, and deletes a customer", async () => {
    const created = await api(server.baseUrl, "POST", "/api/customers", {
      token, body: { name: "Jane Doe", phone: "0711000000", creditLimit: 100 },
    });
    expect(created.status).toBe(201);
    expect(created.body.name).toBe("Jane Doe");
    expect(created.body.balance).toBe(0);
    const id = created.body.id;

    const list = await api(server.baseUrl, "GET", "/api/customers", { token });
    expect(list.status).toBe(200);
    expect(list.body.some(c => c.id === id)).toBe(true);

    const updated = await api(server.baseUrl, "PUT", `/api/customers/${id}`, {
      token, body: { creditLimit: 200 },
    });
    expect(updated.status).toBe(200);
    expect(updated.body.creditLimit).toBe(200);
    expect(updated.body.name).toBe("Jane Doe"); // untouched field preserved

    const del = await api(server.baseUrl, "DELETE", `/api/customers/${id}`, { token });
    expect(del.status).toBe(200);
  });

  it("rejects updating a nonexistent customer or clearing the name", async () => {
    const missing = await api(server.baseUrl, "PUT", "/api/customers/does-not-exist", {
      token, body: { name: "X" },
    });
    expect(missing.status).toBe(404);

    const created = await api(server.baseUrl, "POST", "/api/customers", { token, body: { name: "Temp" } });
    const blanked = await api(server.baseUrl, "PUT", `/api/customers/${created.body.id}`, {
      token, body: { name: "" },
    });
    expect(blanked.status).toBe(400);
  });

  describe("credit sales", () => {
    let productId, customerId;

    beforeAll(async () => {
      const { body: product } = await api(server.baseUrl, "POST", "/api/products", {
        token, body: { sku: "CR-1", name: "Brake Pad", unitPrice: 20, costPrice: 10, quantity: 50, reorderLevel: 0 },
      });
      productId = product.id;
      const { body: customer } = await api(server.baseUrl, "POST", "/api/customers", {
        token, body: { name: "Credit Customer", creditLimit: 100 },
      });
      customerId = customer.id;
    });

    it("rejects a credit sale with no customer selected", async () => {
      const res = await api(server.baseUrl, "POST", "/api/sales", {
        token, body: { lines: [{ productId, qty: 1 }], paymentMethod: "credit", discountType: "none", discountValue: 0 },
      });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/customer must be selected/);
    });

    it("completes a credit sale and raises the customer's balance", async () => {
      const res = await api(server.baseUrl, "POST", "/api/sales", {
        token, body: { lines: [{ productId, qty: 2 }], paymentMethod: "credit", customerId, discountType: "none", discountValue: 0 },
      });
      expect(res.status).toBe(201);
      expect(res.body.customerId).toBe(customerId);
      expect(res.body.total).toBe(40);

      const { body: customer } = await api(server.baseUrl, "GET", `/api/customers/${customerId}`, { token });
      expect(customer.balance).toBe(40);
      expect(customer.sales.length).toBe(1);
    });

    it("blocks a credit sale that would exceed the credit limit", async () => {
      // balance is 40, limit is 100 -> a sale of 4 units (80) would put it at 120
      const res = await api(server.baseUrl, "POST", "/api/sales", {
        token, body: { lines: [{ productId, qty: 4 }], paymentMethod: "credit", customerId, discountType: "none", discountValue: 0 },
      });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/credit limit/);
    });

    it("records a payment and reduces the balance", async () => {
      const res = await api(server.baseUrl, "POST", `/api/customers/${customerId}/payments`, {
        token, body: { amount: 15, method: "cash", registerId: "test-register" },
      });
      expect(res.status).toBe(201);
      expect(res.body.balance).toBe(25);

      const { body: customer } = await api(server.baseUrl, "GET", `/api/customers/${customerId}`, { token });
      expect(customer.balance).toBe(25);
      expect(customer.payments.length).toBe(1);
    });

    it("rejects a non-positive payment amount", async () => {
      const res = await api(server.baseUrl, "POST", `/api/customers/${customerId}/payments`, {
        token, body: { amount: 0 },
      });
      expect(res.status).toBe(400);
    });

    it("a return on a credit sale reduces the balance back down", async () => {
      const { body: sales } = await api(server.baseUrl, "GET", "/api/sales", { token });
      const creditSale = sales.find(s => s.customerId === customerId && s.status === "completed");
      const ret = await api(server.baseUrl, "POST", `/api/sales/${creditSale.id}/returns`, {
        token, body: { selections: [{ index: 0, qty: 1 }] },
      });
      expect(ret.status).toBe(201);
      expect(ret.body.customerId).toBe(customerId);

      // balance was 25 (40 sale - 15 paid); a 1-unit return refunds 20 -> balance drops to 5
      const { body: customer } = await api(server.baseUrl, "GET", `/api/customers/${customerId}`, { token });
      expect(customer.balance).toBe(5);
    });

    it("refuses to delete a customer with sales history", async () => {
      const res = await api(server.baseUrl, "DELETE", `/api/customers/${customerId}`, { token });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/sales history/);
    });
  });
});
