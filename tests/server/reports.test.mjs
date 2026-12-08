// tests/server/reports.test.mjs — reports are business-financial data the UI
// hides from staff (STAFF_HIDDEN_PANELS in js/app.js), but that's a client
// hint, not a permission check. This locks it down server-side too and
// covers it — this router had zero test coverage before, exactly the kind of
// gap that let it go unenforced. See IMPLEMENTATION_BACKLOG.md T-072/T-090 area.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestServer, api, setupAdmin } from "./helpers.mjs";

describe("reports routes (admin-only)", () => {
  let server, token, staffToken, productId;

  beforeAll(async () => {
    server = await startTestServer();
    ({ token } = await setupAdmin(server.baseUrl));
    const { body: product } = await api(server.baseUrl, "POST", "/api/products", {
      token, body: { sku: "REP-1", name: "Wiper Blade", unitPrice: 15, costPrice: 6, quantity: 20, reorderLevel: 0 },
    });
    productId = product.id;
    await api(server.baseUrl, "POST", "/api/sales", {
      token, body: { lines: [{ productId, qty: 2 }], paymentMethod: "cash", registerId: "test-register", discountType: "none", discountValue: 0 },
    });
    await api(server.baseUrl, "POST", "/api/auth/users", { token, body: { username: "reportstaff", password: "staffpass1", role: "staff" } });
    const { body: staffLogin } = await api(server.baseUrl, "POST", "/api/auth/login", { body: { username: "reportstaff", password: "staffpass1" } });
    staffToken = staffLogin.token;
  });
  afterAll(async () => { await server.close(); });

  const today = new Date().toISOString().slice(0, 10);

  it("admin gets a revenue/profit summary for a date range", async () => {
    const res = await api(server.baseUrl, "GET", `/api/reports/summary?from=${today}&to=${today}`, { token });
    expect(res.status).toBe(200);
    expect(res.body.salesCount).toBe(1);
    expect(res.body.revenue).toBe(30);
    expect(res.body.cogs).toBe(12);
    expect(res.body.grossProfit).toBe(18);
  });

  it("admin gets a sales-by-cashier breakdown", async () => {
    const res = await api(server.baseUrl, "GET", `/api/reports/by-cashier?from=${today}&to=${today}`, { token });
    expect(res.status).toBe(200);
    const row = res.body.find(r => r.username === "admin");
    expect(row.salesCount).toBe(1);
    expect(row.revenue).toBe(30);
  });

  it("requires from/to on both endpoints", async () => {
    const noRange1 = await api(server.baseUrl, "GET", "/api/reports/summary", { token });
    expect(noRange1.status).toBe(400);
    const noRange2 = await api(server.baseUrl, "GET", "/api/reports/by-cashier", { token });
    expect(noRange2.status).toBe(400);
  });

  it("a staff account is refused on both endpoints", async () => {
    const summary = await api(server.baseUrl, "GET", `/api/reports/summary?from=${today}&to=${today}`, { token: staffToken });
    expect(summary.status).toBe(403);
    const byCashier = await api(server.baseUrl, "GET", `/api/reports/by-cashier?from=${today}&to=${today}`, { token: staffToken });
    expect(byCashier.status).toBe(403);
  });
});
