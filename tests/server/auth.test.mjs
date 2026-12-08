import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestServer, api, setupAdmin } from "./helpers.mjs";
import { hashPassword, verifyPassword, constantTimeEqual } from "../../server/lib/auth-pbkdf2.js";

describe("auth-pbkdf2", () => {
  it("hashes and verifies a password round-trip", () => {
    const creds = hashPassword("correcthorsebattery");
    expect(verifyPassword({ ...creds }, "correcthorsebattery")).toBe(true);
    expect(verifyPassword({ ...creds }, "wrongpassword")).toBe(false);
  });

  it("rejects passwords shorter than the minimum length", () => {
    expect(() => hashPassword("short")).toThrow(/at least 8 characters/);
  });

  it("constantTimeEqual only matches identical strings", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
  });
});

describe("auth routes", () => {
  let server;
  beforeAll(async () => { server = await startTestServer(); });
  afterAll(async () => { await server.close(); });

  it("config-status reflects whether an account exists yet", async () => {
    const before = await api(server.baseUrl, "GET", "/api/auth/config-status");
    expect(before.status).toBe(200);
    expect(before.body.configured).toBe(false);
  });

  it("first /setup creates the admin account and returns a session", async () => {
    const { status, body } = await api(server.baseUrl, "POST", "/api/auth/setup", {
      body: { username: "admin", password: "adminpass1" },
    });
    expect(status).toBe(200);
    expect(body.token).toBeTruthy();
    expect(body.user.role).toBe("admin");
  });

  it("a second /setup is refused once an account exists", async () => {
    const { status, body } = await api(server.baseUrl, "POST", "/api/auth/setup", {
      body: { username: "someone-else", password: "anotherpass1" },
    });
    expect(status).toBe(409);
    expect(body.error).toMatch(/already exists/i);
  });

  it("logs in with correct credentials and rejects incorrect ones", async () => {
    const ok = await api(server.baseUrl, "POST", "/api/auth/login", { body: { username: "admin", password: "adminpass1" } });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toBeTruthy();

    const bad = await api(server.baseUrl, "POST", "/api/auth/login", { body: { username: "admin", password: "wrong" } });
    expect(bad.status).toBe(401);

    const unknown = await api(server.baseUrl, "POST", "/api/auth/login", { body: { username: "nobody", password: "whatever1" } });
    expect(unknown.status).toBe(401);
  });

  it("requires a valid token for protected routes", async () => {
    const noAuth = await api(server.baseUrl, "GET", "/api/products");
    expect(noAuth.status).toBe(401);

    const { body: login } = await api(server.baseUrl, "POST", "/api/auth/login", { body: { username: "admin", password: "adminpass1" } });
    const authed = await api(server.baseUrl, "GET", "/api/products", { token: login.token });
    expect(authed.status).toBe(200);
  });

  it("only an admin can add users; a staff user cannot", async () => {
    const { body: login } = await api(server.baseUrl, "POST", "/api/auth/login", { body: { username: "admin", password: "adminpass1" } });
    const created = await api(server.baseUrl, "POST", "/api/auth/users", {
      token: login.token, body: { username: "cashier1", password: "cashierpass1", role: "staff" },
    });
    expect(created.status).toBe(201);

    const staffLogin = await api(server.baseUrl, "POST", "/api/auth/login", { body: { username: "cashier1", password: "cashierpass1" } });
    const forbidden = await api(server.baseUrl, "POST", "/api/auth/users", {
      token: staffLogin.body.token, body: { username: "cashier2", password: "cashierpass2", role: "staff" },
    });
    expect(forbidden.status).toBe(403);
  });

  it("refuses to remove the last remaining admin", async () => {
    const { body: login } = await api(server.baseUrl, "POST", "/api/auth/login", { body: { username: "admin", password: "adminpass1" } });
    const { body: users } = await api(server.baseUrl, "GET", "/api/auth/users", { token: login.token });
    const self = users.find(u => u.username === "admin");
    const res = await api(server.baseUrl, "DELETE", `/api/auth/users/${self.id}`, { token: login.token });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/own account|admin account must remain/i);
  });

  it("config-status is true once an account exists", async () => {
    const { status, body } = await api(server.baseUrl, "GET", "/api/auth/config-status");
    expect(status).toBe(200);
    expect(body.configured).toBe(true);
  });
});

describe("setupAdmin helper sanity", () => {
  it("creates a usable admin session on a fresh server", async () => {
    const server = await startTestServer();
    try {
      const { token, user } = await setupAdmin(server.baseUrl);
      expect(token).toBeTruthy();
      expect(user.role).toBe("admin");
    } finally {
      await server.close();
    }
  });
});
