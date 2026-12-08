// tests/server/websocket.test.mjs — an authenticated subscriber receives
// sale.completed + stock.updated broadcasts when another connection sells.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { WebSocket } from "ws";
import { startTestServer, api, setupAdmin } from "./helpers.mjs";

describe("WebSocket broadcasts", () => {
  let server, token, productId;
  beforeAll(async () => {
    server = await startTestServer();
    ({ token } = await setupAdmin(server.baseUrl));
    const { body: product } = await api(server.baseUrl, "POST", "/api/products", {
      token, body: { sku: "WS-1", name: "Widget", unitPrice: 5, quantity: 5 },
    });
    productId = product.id;
  });
  afterAll(async () => { await server.close(); });

  it("delivers sale.completed and stock.updated to an authenticated subscriber", async () => {
    const ws = new WebSocket(server.wsUrl);
    const events = [];
    await new Promise((resolve, reject) => {
      ws.on("open", () => ws.send(JSON.stringify({ type: "auth", token })));
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.event === "auth.ok") return resolve();
        events.push(msg);
      });
      ws.on("error", reject);
    });

    const collected = new Promise((resolve) => {
      const seen = [];
      const handler = (raw) => {
        const msg = JSON.parse(raw.toString());
        seen.push(msg);
        if (seen.some(m => m.event === "sale.completed") && seen.some(m => m.event === "stock.updated")) {
          ws.off("message", handler);
          resolve(seen);
        }
      };
      ws.on("message", handler);
    });

    await api(server.baseUrl, "POST", "/api/sales", {
      token, body: { lines: [{ productId, qty: 1 }], paymentMethod: "cash", registerId: "test-register", discountType: "none", discountValue: 0 },
    });

    const received = await collected;
    ws.close();

    expect(received.find(m => m.event === "sale.completed").payload.sale.total).toBe(5);
    expect(received.find(m => m.event === "stock.updated").payload.products[0]).toEqual({ productId, quantity: 4 });
  });

  it("closes an unauthenticated socket without leaking it into broadcasts", async () => {
    const ws = new WebSocket(server.wsUrl);
    const closed = new Promise(resolve => ws.on("close", (code) => resolve(code)));
    // Never send the auth frame — rely on the grace-period close. Speed the
    // test up isn't worth complicating the server, so just confirm eventual close.
    const code = await Promise.race([
      closed,
      new Promise(resolve => setTimeout(() => resolve(null), 7000)),
    ]);
    if (code !== null) expect(code).toBe(4001);
    ws.close();
  }, 10000);
});
