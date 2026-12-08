import { describe, it, expect, beforeAll, afterAll } from "vitest";
import crypto from "node:crypto";
import { startTestServer, api, setupAdmin } from "./helpers.mjs";
import { hashPassword } from "../../server/lib/auth-pbkdf2.js";

// No signup endpoint mints a 'developer' account (see create-developer.js) —
// insert one directly the same way that script does.
function insertDeveloper(db, username, password) {
  const creds = hashPassword(password);
  const user = {
    id: crypto.randomUUID(), username, ...creds,
    role: "developer", must_change_password: 0, created_at: new Date().toISOString(),
  };
  db.prepare(
    "INSERT INTO users (id, username, salt, hash, iterations, role, must_change_password, created_at) VALUES (@id, @username, @salt, @hash, @iterations, @role, @must_change_password, @created_at)"
  ).run(user);
  return user;
}

describe("developer routes", () => {
  let server, adminToken, devToken, devUser, staffId;

  beforeAll(async () => {
    server = await startTestServer();
    const { token } = await setupAdmin(server.baseUrl);
    adminToken = token;

    devUser = insertDeveloper(server.db, "devuser", "devpassword1");
    const login = await api(server.baseUrl, "POST", "/api/auth/login", { body: { username: "devuser", password: "devpassword1" } });
    devToken = login.body.token;

    const staff = await api(server.baseUrl, "POST", "/api/auth/users", {
      token: adminToken, body: { username: "cashier1", password: "cashierpass1", role: "staff" },
    });
    staffId = staff.body.id;
  });
  afterAll(async () => { await server.close(); });

  it("a plain admin cannot reach developer-only routes", async () => {
    const diag = await api(server.baseUrl, "GET", "/api/developer/diagnostics", { token: adminToken });
    expect(diag.status).toBe(403);
    const logs = await api(server.baseUrl, "GET", "/api/developer/logs", { token: adminToken });
    expect(logs.status).toBe(403);
    const restart = await api(server.baseUrl, "POST", "/api/developer/restart", { token: adminToken });
    expect(restart.status).toBe(403);
  });

  it("a developer can reach diagnostics and logs", async () => {
    const diag = await api(server.baseUrl, "GET", "/api/developer/diagnostics", { token: devToken });
    expect(diag.status).toBe(200);
    expect(diag.body.counts.users).toBeGreaterThanOrEqual(3);
    expect(typeof diag.body.uptimeSeconds).toBe("number");

    const logs = await api(server.baseUrl, "GET", "/api/developer/logs", { token: devToken });
    expect(logs.status).toBe(200);
    expect(Array.isArray(logs.body)).toBe(true);
  });

  it("a developer inherits admin-gated routes (settings, reports)", async () => {
    const settingsRes = await api(server.baseUrl, "GET", "/api/settings", { token: devToken });
    expect(settingsRes.status).toBe(200);
    const today = new Date().toISOString().slice(0, 10);
    const reportsRes = await api(server.baseUrl, "GET", `/api/reports/summary?from=${today}&to=${today}`, { token: devToken });
    expect(reportsRes.status).toBe(200);
  });

  it("hides the developer account from a business admin's user list", async () => {
    const { body: users } = await api(server.baseUrl, "GET", "/api/auth/users", { token: adminToken });
    expect(users.some(u => u.role === "developer")).toBe(false);
  });

  it("a business admin cannot reset or delete the developer account, even by direct id", async () => {
    const reset = await api(server.baseUrl, "POST", `/api/auth/users/${devUser.id}/reset-password`, {
      token: adminToken, body: { newPassword: "hijackedpass1" },
    });
    expect(reset.status).toBe(404);

    const del = await api(server.baseUrl, "DELETE", `/api/auth/users/${devUser.id}`, { token: adminToken });
    expect(del.status).toBe(404);
  });

  it("a business admin cannot create another developer account via the API", async () => {
    const res = await api(server.baseUrl, "POST", "/api/auth/users", {
      token: adminToken, body: { username: "sneaky-dev", password: "somepassword1", role: "developer" },
    });
    expect(res.status).toBe(201);
    expect(res.body.role).not.toBe("developer"); // silently downgraded to staff
  });

  it("developer password reset forces a change on next login", async () => {
    const reset = await api(server.baseUrl, "POST", `/api/auth/users/${staffId}/reset-password`, {
      token: devToken, body: { newPassword: "newcashierpass1" },
    });
    expect(reset.status).toBe(200);

    const oldLogin = await api(server.baseUrl, "POST", "/api/auth/login", { body: { username: "cashier1", password: "cashierpass1" } });
    expect(oldLogin.status).toBe(401);

    const newLogin = await api(server.baseUrl, "POST", "/api/auth/login", { body: { username: "cashier1", password: "newcashierpass1" } });
    expect(newLogin.status).toBe(200);
    expect(newLogin.body.user.mustChangePassword).toBe(true);
  });
});
