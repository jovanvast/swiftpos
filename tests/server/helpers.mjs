// tests/server/helpers.mjs — spins up a real server/index.js instance on an
// OS-assigned port backed by an in-memory SQLite DB, for HTTP-level tests.
// Uses Node's built-in fetch instead of adding a devDependency like supertest.
import { createServer } from "../../server/index.js";

export async function startTestServer() {
  const { httpServer, db } = createServer({ dbPath: ":memory:" });
  await new Promise(resolve => httpServer.listen(0, "127.0.0.1", resolve));
  const { port } = httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    db,
    async close() {
      await new Promise(resolve => httpServer.close(resolve));
    },
  };
}

export async function api(baseUrl, method, path, { token, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* no body */ }
  return { status: res.status, body: json };
}

/** Creates the first admin account and returns its token + user. */
export async function setupAdmin(baseUrl, username = "admin", password = "adminpass1") {
  const { status, body } = await api(baseUrl, "POST", "/api/auth/setup", { body: { username, password } });
  if (status !== 200) throw new Error(`setup failed: ${JSON.stringify(body)}`);
  const shift = await api(baseUrl, "POST", "/api/cash-shifts", {
    token: body.token, body: { registerId: "test-register", openingFloat: 0 },
  });
  if (shift.status !== 201) throw new Error(`cash shift setup failed: ${JSON.stringify(shift.body)}`);
  return body;
}
