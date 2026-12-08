import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestServer, api, setupAdmin } from "./helpers.mjs";

describe("suppliers routes", () => {
  let server, token;
  beforeAll(async () => {
    server = await startTestServer();
    ({ token } = await setupAdmin(server.baseUrl));
  });
  afterAll(async () => { await server.close(); });

  it("creates, lists, updates, and deletes a supplier", async () => {
    const created = await api(server.baseUrl, "POST", "/api/suppliers", {
      token, body: { name: "Acme Parts", phone: "0700000000" },
    });
    expect(created.status).toBe(201);
    expect(created.body.name).toBe("Acme Parts");
    const id = created.body.id;

    const list = await api(server.baseUrl, "GET", "/api/suppliers", { token });
    expect(list.status).toBe(200);
    expect(list.body.some(s => s.id === id)).toBe(true);

    const updated = await api(server.baseUrl, "PUT", `/api/suppliers/${id}`, {
      token, body: { name: "Acme Parts Ltd", notes: "reliable" },
    });
    expect(updated.status).toBe(200);
    expect(updated.body.name).toBe("Acme Parts Ltd");
    expect(updated.body.phone).toBe("0700000000"); // untouched field preserved
    expect(updated.body.notes).toBe("reliable");

    const del = await api(server.baseUrl, "DELETE", `/api/suppliers/${id}`, { token });
    expect(del.status).toBe(200);
  });

  it("rejects updating a nonexistent supplier or clearing the name", async () => {
    const missing = await api(server.baseUrl, "PUT", "/api/suppliers/does-not-exist", {
      token, body: { name: "X" },
    });
    expect(missing.status).toBe(404);

    const created = await api(server.baseUrl, "POST", "/api/suppliers", { token, body: { name: "Temp" } });
    const blanked = await api(server.baseUrl, "PUT", `/api/suppliers/${created.body.id}`, {
      token, body: { name: "" },
    });
    expect(blanked.status).toBe(400);
  });
});
