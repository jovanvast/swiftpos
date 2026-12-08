import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestServer, api, setupAdmin } from "./helpers.mjs";

describe("settings + backup export/import", () => {
  let server, token;
  beforeAll(async () => { server = await startTestServer(); ({ token } = await setupAdmin(server.baseUrl)); });
  afterAll(async () => { await server.close(); });

  it("PUT/GET a setting round-trips", async () => {
    const put = await api(server.baseUrl, "PUT", "/api/settings/shopName", { token, body: { value: "Corner Store" } });
    expect(put.status).toBe(200);
    const all = await api(server.baseUrl, "GET", "/api/settings", { token });
    expect(all.body.shopName).toBe("Corner Store");
  });

  it("export never includes auth secrets, and import restores products", async () => {
    await api(server.baseUrl, "POST", "/api/products", { token, body: { sku: "BK-1", name: "Backup me", unitPrice: 9, quantity: 3 } });
    const exported = await api(server.baseUrl, "GET", "/api/settings/export", { token });
    expect(exported.status).toBe(200);
    expect(exported.body.settings.authUsers).toBeUndefined();
    expect(exported.body.products.some(p => p.sku === "BK-1")).toBe(true);

    // Delete the product, then merge-import the backup back in.
    const prod = exported.body.products.find(p => p.sku === "BK-1");
    await api(server.baseUrl, "DELETE", `/api/products/${prod.id}`, { token });
    const gone = await api(server.baseUrl, "GET", `/api/products/${prod.id}`, { token });
    expect(gone.status).toBe(404);

    const imported = await api(server.baseUrl, "POST", "/api/settings/import", { token, body: { mode: "merge", data: exported.body } });
    expect(imported.status).toBe(200);
    const restored = await api(server.baseUrl, "GET", `/api/products/${prod.id}`, { token });
    expect(restored.status).toBe(200);
    expect(restored.body.sku).toBe("BK-1");
  });

  it("a backup taken while a product was deleted keeps it deleted on import", async () => {
    const created = await api(server.baseUrl, "POST", "/api/products", { token, body: { sku: "DEL-1", name: "Stays deleted", unitPrice: 1, quantity: 1 } });
    await api(server.baseUrl, "DELETE", `/api/products/${created.body.id}`, { token });
    const exported = await api(server.baseUrl, "GET", "/api/settings/export", { token });
    const record = exported.body.products.find(p => p.id === created.body.id);
    expect(record.deleted).toBe(true);

    const imported = await api(server.baseUrl, "POST", "/api/settings/import", { token, body: { mode: "merge", data: exported.body } });
    expect(imported.status).toBe(200);
    const stillGone = await api(server.baseUrl, "GET", `/api/products/${created.body.id}`, { token });
    expect(stillGone.status).toBe(404);
  });
});
