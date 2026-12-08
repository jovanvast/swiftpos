// tests/server/invoiceConcurrency.test.mjs — the test that matters most: proves
// the atomic invoice-number-with-sale-write contract holds under concurrent
// requests from multiple terminals hitting the same server.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestServer, api, setupAdmin } from "./helpers.mjs";

describe("concurrent sale creation", () => {
  let server, token, productId;
  const CONCURRENCY = 20;

  beforeAll(async () => {
    server = await startTestServer();
    ({ token } = await setupAdmin(server.baseUrl));
    const { body: product } = await api(server.baseUrl, "POST", "/api/products", {
      token, body: { sku: "SKU-1", name: "Widget", unitPrice: 10, costPrice: 5, quantity: CONCURRENCY, reorderLevel: 0 },
    });
    productId = product.id;
  });
  afterAll(async () => { await server.close(); });

  it(`assigns ${CONCURRENCY} unique, gapless invoice numbers and decrements stock correctly under concurrency`, async () => {
    const requests = Array.from({ length: CONCURRENCY }, () =>
      api(server.baseUrl, "POST", "/api/sales", {
        token,
        body: { lines: [{ productId, qty: 1 }], paymentMethod: "cash", registerId: "test-register", discountType: "none", discountValue: 0 },
      })
    );
    const results = await Promise.all(requests);

    for (const r of results) expect(r.status).toBe(201);

    const invoiceNumbers = results.map(r => r.body.invoiceNumber);
    expect(new Set(invoiceNumbers).size).toBe(CONCURRENCY); // all unique

    const numbers = invoiceNumbers.map(n => Number(n.replace("INV-", ""))).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: CONCURRENCY }, (_, i) => i + 1)); // gapless 1..N

    const { body: product } = await api(server.baseUrl, "GET", `/api/products/${productId}`, { token });
    expect(product.quantity).toBe(0); // initial CONCURRENCY - CONCURRENCY sales of qty 1
  });

  it("refuses a sale that would oversell", async () => {
    const res = await api(server.baseUrl, "POST", "/api/sales", {
      token, body: { lines: [{ productId, qty: 1 }], paymentMethod: "cash", registerId: "test-register", discountType: "none", discountValue: 0 },
    });
    expect(res.status).toBe(409);
  });
});
